// 11.G14: messages on their way out. An entry is written before anything is sent and removed once the
// server has it (and, for a bot, has started on it). Its id is the message's idempotency key, so
// sending the same entry again never saves the message twice. Starting a run has no such key on the
// server, so an entry whose run start went unanswered is checked before it is sent again.
import { ApiError } from "./request";
import { readStored, writeStored } from "./local-store";
import type { RunModelOptions } from "./api/chats";

export interface OutboxEntry {
  id: string;
  /** Person and Space. */
  owner: string;
  /** The chat's stable key; `sessionId` finds it again when that key changes. */
  chat: string;
  sessionId?: string | undefined;
  text: string;
  uploadNames?: string[] | undefined;
  inspected?: { tag: string; selector: string; text: string } | undefined;
  options?: RunModelOptions | undefined;
  /** The saved message's id, once the server has it. */
  messageId?: string | undefined;
  /** The run start was asked for and no answer is known. */
  runDispatched?: boolean | undefined;
  error?: string | undefined;
  /** The server said no: only the person sends it again. */
  refused?: boolean | undefined;
  createdAt: number;
}

/** Older than this, a message waits for the person instead of going out by itself. */
export const AUTO_RESEND_MS = 24 * 60 * 60 * 1000;

const storeKey = (owner: string) => `naelao_outbox:${owner}`;

function read(owner: string): OutboxEntry[] {
  try {
    const list = JSON.parse(readStored(storeKey(owner)) ?? "[]") as unknown;
    return Array.isArray(list) ? (list as OutboxEntry[]) : [];
  } catch {
    return [];
  }
}
const write = (owner: string, list: OutboxEntry[]) => writeStored(storeKey(owner), list.length ? JSON.stringify(list) : null);

export const getEntry = (owner: string, id: string) => read(owner).find((entry) => entry.id === id);
export function addEntry(entry: OutboxEntry): void {
  write(entry.owner, [...read(entry.owner).filter((other) => other.id !== entry.id), entry]);
}
export function updateEntry(owner: string, id: string, patch: Partial<OutboxEntry>): void {
  write(owner, read(owner).map((entry) => entry.id === id ? { ...entry, ...patch } : entry));
}
export function removeEntry(owner: string, id: string): void {
  write(owner, read(owner).filter((entry) => entry.id !== id));
}
export function entriesFor(owner: string, chat: string, sessionId: string | null | undefined): OutboxEntry[] {
  return read(owner)
    // A message that has a session belongs to that session only. Without one here, the chat's key finds
    // it, except on the new-chat page, whose key is shared by every chat started there.
    .filter((entry) => !entry.sessionId ? entry.chat === chat : sessionId ? entry.sessionId === sessionId : entry.chat === chat && !chat.endsWith(":new"))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** What a failed send changes on its entry. A dropped connection or a server fault leaves the outcome open. */
export function afterFailure(error: unknown): Pick<OutboxEntry, "refused" | "runDispatched"> {
  const refused = error instanceof ApiError && error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status);
  return refused ? { refused: true, runDispatched: false } : { refused: false };
}

export const autoResends = (entry: OutboxEntry, now = Date.now()): boolean => !entry.refused && now - entry.createdAt <= AUTO_RESEND_MS;

/** A reply after the saved message means its run happened. */
export function wasAnswered(messages: ReadonlyArray<{ id: string; role: string }>, messageId: string | undefined): boolean {
  const at = messageId ? messages.findIndex((message) => message.id === messageId) : -1;
  return at >= 0 && messages.slice(at + 1).some((message) => message.role === "assistant");
}

/** What to do with an entry being sent again, given what the server says about it. */
export function resumeStep(entry: OutboxEntry, found: { answered: boolean; running: boolean; manual: boolean }): "drop" | "wait" | "ask" | "send" {
  if (entry.runDispatched && (found.answered || found.running)) return "drop";
  if (found.running) return "wait";
  return entry.runDispatched && !found.manual ? "ask" : "send";
}

const held = new Set<string>();
export const isHeld = (id: string) => held.has(id);
/** Holds one entry while it is sent, across tabs where the browser can. Null when another sender has it. */
export async function claim(id: string): Promise<(() => void) | null> {
  if (held.has(id)) return null;
  held.add(id);
  const locks = typeof navigator === "undefined" ? undefined : (navigator as Navigator).locks;
  if (!locks) return () => { held.delete(id); };
  return new Promise((resolve) => {
    void locks.request(`naelao-outbox:${id}`, { ifAvailable: true }, (lock) => {
      if (!lock) { held.delete(id); resolve(null); return undefined; }
      return new Promise<void>((done) => resolve(() => { held.delete(id); done(); }));
    }).catch(() => { held.delete(id); resolve(null); });
  });
}
