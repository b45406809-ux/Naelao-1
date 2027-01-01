// The official ChatGPT and Claude.ai exports, read in the browser. Everything in them is untrusted: only words people
// and assistants said are kept, and every field is checked before use.
import { t as st } from "@/lib/i18n/screens/words";
import { unzip, type ExportFile } from "./zip";

export type ImportSource = "chatgpt" | "claude";
export interface ImportedMessage { id: string; role: "user" | "assistant"; content: string; created_at: string }
export interface ImportedChat { source: ImportSource; external_id: string; title: string; created_at: string; updated_at: string; messages: ImportedMessage[] }
export interface ImportedMemory { source: ImportSource; label: string; content: string }
export interface ParsedExport { conversations: ImportedChat[]; memories: ImportedMemory[] }

const MAX_EXPORT_BYTES = 400 * 1024 * 1024;
const MAX_MESSAGES = 2_000;
const MAX_CONTENT = 100_000;
const WANTED = /(^|\/)(conversations(-\d+)?|memories|projects)\.json$|(^|\/)projects\/[^/]+\.json$/i;

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown) => (typeof value === "string" ? value : "");
/** Seconds since 1970 (ChatGPT) or an ISO string (Claude). */
function iso(value: unknown, fallback = ""): string {
  const ms = typeof value === "number" ? value * 1000 : Date.parse(str(value));
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function chatgptText(content: Json): string {
  if (content.content_type !== "text" && content.content_type !== "multimodal_text") return "";
  return list(content.parts).map((part) => (typeof part === "string" ? part : record(part).content_type === "image_asset_pointer" ? "[Image]" : str(record(part).text)))
    .filter(Boolean).join("\n");
}

function chatgptChat(chat: Json): ImportedChat | null {
  const mapping = record(chat.mapping);
  let at = str(chat.current_node);
  if (!record(mapping[at]).id && !record(mapping[at]).message) {
    // No marker of the shown branch: take the newest node nothing follows.
    const parents = new Set(Object.values(mapping).map((node) => str(record(node).parent)));
    const time = (id: string) => Number(record(record(mapping[id]).message).create_time) || 0;
    at = Object.keys(mapping).filter((id) => !parents.has(id)).sort((a, b) => time(b) - time(a))[0] ?? Object.keys(mapping).at(-1) ?? "";
  }
  const created = iso(chat.create_time, new Date(0).toISOString());
  const path: ImportedMessage[] = [], walked = new Set<string>();
  while (at && Object.hasOwn(mapping, at) && !walked.has(at)) {
    walked.add(at);
    const node = record(mapping[at]), message = record(node.message), role = record(message.author).role;
    const content = chatgptText(record(message.content)).slice(0, MAX_CONTENT);
    if ((role === "user" || role === "assistant") && content.trim() && (!message.recipient || message.recipient === "all")
      && !record(message.metadata).is_visually_hidden_from_conversation)
      path.push({ id: at, role, content, created_at: iso(message.create_time, created) });
    at = str(node.parent);
  }
  return toChat("chatgpt", str(chat.conversation_id) || str(chat.id), str(chat.title), created, iso(chat.update_time, created), path.reverse());
}

function claudeChat(chat: Json): ImportedChat | null {
  const created = iso(chat.created_at, new Date(0).toISOString());
  const messages = list(chat.chat_messages).flatMap((raw, index): ImportedMessage[] => {
    const message = record(raw);
    const role = message.sender === "human" ? "user" : message.sender === "assistant" ? "assistant" : null;
    // `content` holds typed blocks; thinking and tool blocks are not things anyone said.
    const blocks = list(message.content).map(record).filter((block) => block.type === "text").map((block) => str(block.text)).filter(Boolean);
    const attached = [...list(message.attachments), ...list(message.files)].map((file) => str(record(file).file_name)).filter(Boolean);
    const content = [blocks.length ? blocks.join("\n") : str(message.text), ...attached.map((name) => `[Attached file: ${name}]`)].filter(Boolean).join("\n").slice(0, MAX_CONTENT);
    return role && content.trim() ? [{ id: str(message.uuid) || `n${index}`, role, content, created_at: iso(message.created_at, created) }] : [];
  });
  return toChat("claude", str(chat.uuid), str(chat.name), created, iso(chat.updated_at, created), messages);
}

function toChat(source: ImportSource, id: string, title: string, created_at: string, updated_at: string, messages: ImportedMessage[]): ImportedChat | null {
  const external_id = id.slice(0, 200);
  return external_id && messages.length
    ? { source, external_id, title: title.slice(0, 200), created_at, updated_at, messages: messages.slice(-MAX_MESSAGES).map((m) => ({ ...m, id: m.id.slice(0, 200) })) }
    : null;
}

/** One reviewable item per bullet or paragraph; a heading labels what follows it. */
export function splitMemory(text: string, label: string, source: ImportSource = "claude"): ImportedMemory[] {
  const out: ImportedMemory[] = [];
  let heading = label;
  for (const raw of text.split("\n")) {
    const lineText = raw.trim();
    const title = lineText.match(/^(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*:?)$/);
    if (title) { heading = (title[1] ?? title[2] ?? "").trim().slice(0, 80); continue; }
    let rest = lineText.replace(/^[-*•]\s+/, "");
    while (rest) {
      const space = rest.length > 2_000 ? rest.lastIndexOf(" ", 2_000) : -1;
      const size = space > 0 ? space : 2_000;
      out.push({ source, label: heading, content: rest.slice(0, size).trim() });
      rest = rest.slice(size).trim();
    }
  }
  return out;
}

export function parseExportFiles(files: ExportFile[]): ParsedExport {
  const conversations: ImportedChat[] = [], memoryFiles: Json[] = [], projects = new Map<string, string>();
  for (const file of files) {
    let data: unknown;
    try { data = JSON.parse(file.text); } catch { throw new Error(st("words.imp.unreadable", { file: file.name.split("/").pop()! })); }
    for (const raw of Array.isArray(data) ? data : [data]) {
      const item = record(raw);
      if (item.mapping) { const chat = chatgptChat(item); if (chat) conversations.push(chat); }
      else if (Array.isArray(item.chat_messages)) { const chat = claudeChat(item); if (chat) conversations.push(chat); }
      else if (typeof item.conversations_memory === "string" || item.project_memories) memoryFiles.push(item);
      else if (str(item.uuid) && str(item.name)) projects.set(str(item.uuid), str(item.name).slice(0, 80));
    }
  }
  const memories = memoryFiles.flatMap((file) => [
    ...splitMemory(str(file.conversations_memory), "About you"),
    ...Object.entries(record(file.project_memories)).flatMap(([id, text]) => splitMemory(str(text), projects.get(id) ?? "Project")),
  ]);
  return { conversations, memories };
}

/** The export zip, or one of its JSON files. */
export async function readExport(file: Blob, name: string, maxBytes = MAX_EXPORT_BYTES): Promise<ParsedExport> {
  let files: ExportFile[];
  if (/\.json$/i.test(name)) {
    if (file.size > maxBytes) throw new Error(st("words.imp.tooLarge"));
    files = [{ name, text: await file.text() }];
  } else files = await unzip(file, (entry) => WANTED.test(entry), maxBytes);
  const parsed = parseExportFiles(files);
  if (!parsed.conversations.length && !parsed.memories.length) throw new Error(st("words.imp.empty"));
  return parsed;
}
