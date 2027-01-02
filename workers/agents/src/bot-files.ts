// Part 35: the files a person writes for a bot. Instructions are theirs alone (the bot has no operation that writes
// them). Notes are the editable sections of the project journal, which the bot also writes: a save never touches the
// log, the archive or the reviewed decisions. Every earlier text is kept so it can be brought back.

import { emptyJournal, journalKey, parseJournal, renderJournal, type ProjectJournal } from "./script-engine/project-journal.js";
import { putTextCas, R2CasConflictError, readTextWithHash, sha256Text } from "./script-engine/r2-cas.js";

/** Space roles that can have extra instructions. Guest is anyone who is not a member. */
export const INSTRUCTION_ROLES = ["owner", "admin", "member", "viewer", "guest"] as const;
export type InstructionRole = (typeof INSTRUCTION_ROLES)[number];
export type BotFile = "instructions" | `instructions-${InstructionRole}` | "notes";
export const BOT_FILES: readonly BotFile[] = ["instructions", ...INSTRUCTION_ROLES.map((role) => `instructions-${role}` as const), "notes"];
export const isBotFile = (value: string): value is BotFile => (BOT_FILES as readonly string[]).includes(value);
export const botFileMax = (file: BotFile) => file === "notes" ? 8_000 : 12_000;
export const BOT_FILE_VERSIONS = 20;

export const instructionsKey = (spaceId: string, projectId: string, role?: InstructionRole) =>
  `spaces/${spaceId}/projects/${projectId}/INSTRUCTIONS${role ? `.${role}` : ""}.md`;
const fileKey = (spaceId: string, projectId: string, file: BotFile) => file === "notes" ? journalKey(spaceId, projectId)
  : instructionsKey(spaceId, projectId, file === "instructions" ? undefined : file.slice("instructions-".length) as InstructionRole);

/** The scripts bucket for a run a guest started: the Space's skills are not there to read, and nothing is written to
 *  them. Everything else passes through. */
export function guestSafeBucket(bucket: R2Bucket, spaceId: string): R2Bucket {
  const closed = `spaces/${spaceId}/scripts/`;
  const hidden = (key: unknown) => typeof key === "string" && key.startsWith(closed);
  return new Proxy(bucket, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== "function") return value;
      const call = value.bind(target) as (...args: unknown[]) => unknown;
      if (property === "get" || property === "head") return async (key: string, ...rest: unknown[]) => hidden(key) ? null : call(key, ...rest);
      if (property === "put") return async (key: string, ...rest: unknown[]) => hidden(key) ? null : call(key, ...rest);
      if (property === "delete") return async (keys: string | string[]) => call([keys].flat().filter((key) => !hidden(key)));
      // A listing of the whole Space (or of the skills) leaves them out.
      if (property === "list") return async (options?: R2ListOptions) => {
        const page = await call(options) as R2Objects;
        return { ...page, objects: page.objects.filter((object) => !hidden(object.key)), delimitedPrefixes: page.delimitedPrefixes?.filter((prefix) => !hidden(prefix)) ?? [] };
      };
      return call;
    },
  });
}

/** Who a run is answering. `guest`: someone outside the Space, or anything they started. `shared`: a chat several
 *  people read, where only what every member may see is used. Otherwise the signed-in account's Space role. */
export async function instructionsFor(bucket: R2Bucket, spaceId: string, projectId: string, audience: { guest: boolean; shared?: boolean; role?: string | null | undefined }): Promise<string | undefined> {
  const read = async (role?: InstructionRole) => (await (await bucket.get(instructionsKey(spaceId, projectId, role)))?.text())?.trim() ?? "";
  // A guest never gets the main text, even when there is no guest text.
  if (audience.guest) return await read("guest") || undefined;
  const role = audience.shared ? undefined : INSTRUCTION_ROLES.find((one) => one !== "guest" && one === (audience.role === "editor" ? "member" : audience.role));
  const [main, extra] = await Promise.all([read(), role ? read(role) : ""]);
  return [main, extra].filter(Boolean).join("\n\n") || undefined;
}
const historyKey = (spaceId: string, projectId: string, file: BotFile) => `spaces/${spaceId}/projects/${projectId}/file-history/${file}.json`;

export interface BotFileVersion { id: string; replaced_at: string; replaced_by: string; text: string }

const section = (value: string) => value.trim();
const filled = (value: string) => value.trim().replace(/^_(Not set yet|None|Not started)\._$/, "");

/** The parts of the journal a person may edit. Empty sections stay as bare headings, so there is somewhere to type. */
export function editableNotes(j: ProjectJournal): string {
  const todos = j.todos.map((todo) => `- [${todo.done ? "x" : " "}] ${todo.text}${todo.at ? ` (${todo.done ? "done" : "added"} ${todo.at})` : ""}`).join("\n");
  return ([["Goal", filled(j.goal)], ["Instructions", filled(j.instructions)], ["Rules", j.rules.map((rule) => `- ${rule}`).join("\n")], ["Status", filled(j.status)], ["Todos", todos]] as const)
    .map(([title, body]) => section(`## ${title}\n\n${body}`)).join("\n\n") + "\n";
}

/** The journal with the person's sections in place of its own. */
export function withEditedNotes(current: ProjectJournal, text: string): ProjectJournal {
  const edited = parseJournal(text);
  return { ...current, goal: filled(edited.goal), instructions: filled(edited.instructions), rules: edited.rules, status: filled(edited.status), todos: edited.todos };
}

/** What will really be saved. Text the notes have no place for is dropped, so the person is shown this first. */
export const savedNotes = (text: string) => editableNotes(withEditedNotes(emptyJournal(), text));

export function activityLog(j: ProjectJournal): string {
  const lines = j.activity.map((entry) => `- ${entry.at} ${entry.summary}`).join("\n");
  return [j.archive, lines].filter(Boolean).join("\n\n");
}

export async function readBotFile(bucket: R2Bucket, spaceId: string, projectId: string, file: BotFile): Promise<{ text: string; hash: string }> {
  const stored = await readTextWithHash(bucket, fileKey(spaceId, projectId, file));
  // Notes are versioned by what the person sees: the bot adding to its log must not refuse their save.
  const text = file === "notes" ? editableNotes(parseJournal(stored?.text ?? "")) : stored?.text ?? "";
  return { text, hash: await sha256Text(text) };
}

export async function botFileHistory(bucket: R2Bucket, spaceId: string, projectId: string, file: BotFile): Promise<BotFileVersion[]> {
  const stored = await readTextWithHash(bucket, historyKey(spaceId, projectId, file));
  return stored ? JSON.parse(stored.text) as BotFileVersion[] : [];
}

export type SaveResult = { ok: true; text: string; hash: string } | { ok: false; reason: "file_changed"; current: { text: string; hash: string } } | { ok: false; reason: "text_too_long" | "text_invalid" };

export async function saveBotFile(bucket: R2Bucket, input: { spaceId: string; projectId: string; file: BotFile; text: string; baseHash: string; by: string }): Promise<SaveResult> {
  const { spaceId, projectId, file, baseHash, by } = input;
  let text = input.text.replace(/\r\n/g, "\n");
  if (text.includes("\u0000")) return { ok: false, reason: "text_invalid" };
  if (text.length > botFileMax(file)) return { ok: false, reason: "text_too_long" };
  const key = fileKey(spaceId, projectId, file);
  // A second pass covers the bot appending to its log between our read and write.
  for (let attempt = 0; ; attempt++) {
    const stored = await readTextWithHash(bucket, key);
    const journal = file === "notes" ? parseJournal(stored?.text ?? "") : null;
    const before = journal ? editableNotes(journal) : stored?.text ?? "";
    const beforeHash = await sha256Text(before);
    if (beforeHash !== baseHash) return { ok: false, reason: "file_changed", current: { text: before, hash: beforeHash } };
    const next = journal ? withEditedNotes(journal, text) : null;
    const saved = next ? editableNotes(next) : text;
    if (saved === before) return { ok: true, text: saved, hash: beforeHash };
    try {
      await putTextCas(bucket, key, next ? renderJournal(next) : text, stored?.hash ?? null);
    } catch (error) {
      if (error instanceof R2CasConflictError && attempt < 3) continue;
      throw error;
    }
    await keepVersion(bucket, historyKey(spaceId, projectId, file), { id: crypto.randomUUID(), replaced_at: new Date().toISOString(), replaced_by: by, text: before });
    return { ok: true, text: saved, hash: await sha256Text(saved) };
  }
}

async function keepVersion(bucket: R2Bucket, key: string, version: BotFileVersion): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const stored = await readTextWithHash(bucket, key);
    const versions = stored ? JSON.parse(stored.text) as BotFileVersion[] : [];
    try {
      await putTextCas(bucket, key, JSON.stringify([version, ...versions].slice(0, BOT_FILE_VERSIONS)), stored?.hash ?? null);
      return;
    } catch (error) {
      if (!(error instanceof R2CasConflictError)) throw error;
    }
  }
}
