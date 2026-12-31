import type { ImportedChat, ImportedMemory, ImportSource, ParsedExport } from "../import/parse";
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

// Import from ChatGPT/Claude: the parsed export goes up in small batches. Sending the same export again is safe.

const MAX_CHATS = 20, MAX_MESSAGES = 1_000, MAX_BYTES = 700 * 1024;
const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** A long chat is split over batches; the server appends the later parts to the same chat. */
export function batchChats(chats: ImportedChat[]): ImportedChat[][] {
  const batches: ImportedChat[][] = [];
  let batch: ImportedChat[] = [], messages = 0, bytes = 0;
  const flush = () => { if (batch.length) batches.push(batch); batch = []; messages = 0; bytes = 0; };
  for (const chat of chats) {
    let part: ImportedChat | null = null;
    for (const message of chat.messages) {
      const size = bytesOf(message) + 1;
      if (messages >= MAX_MESSAGES || (messages && bytes + size > MAX_BYTES) || (!part && batch.length >= MAX_CHATS)) { flush(); part = null; }
      if (!part) { part = { ...chat, messages: [] }; batch.push(part); bytes += bytesOf(part); }
      part.messages.push(message); messages++; bytes += size;
    }
  }
  flush();
  return batches;
}

export function batchMemories(items: ImportedMemory[]): Array<{ source: ImportSource; items: Array<{ label: string; content: string }> }> {
  const batches: ReturnType<typeof batchMemories> = [];
  for (const source of ["chatgpt", "claude"] as const) {
    const mine = items.filter((item) => item.source === source);
    for (let at = 0; at < mine.length; at += 100) batches.push({ source, items: mine.slice(at, at + 100).map(({ label, content }) => ({ label, content })) });
  }
  return batches;
}

export interface ImportOutcome { created: number; messages_added: number; skipped: number; memories: number }

export async function sendImport(spaceId: string, session: SessionCredentials, parsed: ParsedExport, progress: (done: number, total: number) => void = () => {}): Promise<ImportOutcome> {
  const base = `/v1/spaces/${encodeURIComponent(spaceId)}/imports`;
  const chats = batchChats(parsed.conversations), memories = batchMemories(parsed.memories);
  const total = chats.length + memories.length, outcome: ImportOutcome = { created: 0, messages_added: 0, skipped: 0, memories: 0 };
  let done = 0;
  for (const conversations of chats) {
    const result = await apiFetch<{ created: number; messages_added: number; skipped: number }>(`${base}/chats`, { method: "POST", body: JSON.stringify({ conversations }), session });
    outcome.created += result.created; outcome.messages_added += result.messages_added; outcome.skipped += result.skipped;
    progress(++done, total);
  }
  for (const batch of memories) {
    const result = await apiFetch<{ added: number }>(`${base}/memories`, { method: "POST", body: JSON.stringify(batch), session });
    outcome.memories += result.added;
    progress(++done, total);
  }
  return outcome;
}

export interface ImportedMemorySuggestion { id: string; source: ImportSource; label: string; content: string; created_at: string }

export async function listImportedMemories(spaceId: string, session: SessionCredentials): Promise<ImportedMemorySuggestion[]> {
  return (await apiFetch<{ data: ImportedMemorySuggestion[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/imports/memories`, { session, cache: "no-store" })).data ?? [];
}

export function decideImportedMemory(spaceId: string, id: string, decision: "approve" | "reject", session: SessionCredentials): Promise<{ id: string; status: string }> {
  const memory = `/v1/spaces/${encodeURIComponent(spaceId)}/imports/memories/${encodeURIComponent(id)}`;
  return decision === "approve" ? apiFetch(`${memory}/approve`, { method: "POST", session }) : apiFetch(`${memory}/reject`, { method: "POST", session });
}
