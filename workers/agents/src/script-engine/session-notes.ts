/**
 * P24.13c: one session of a bot tells another something: an update, a rule, or "stop". The note waits in the
 * other session's own storage; a working run reads it at its next step, an idle one at its next run.
 */
export interface SessionNote { from: string; message: string; stop: boolean }
export interface NoteStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
}

const MAX_WAITING = 20;
const key = (sessionId: string) => `session-notes:${sessionId}`;

export async function receiveSessionNote(storage: NoteStorage, sessionId: string, note: SessionNote): Promise<void> {
  const waiting = (await storage.get<SessionNote[]>(key(sessionId))) ?? [];
  await storage.put(key(sessionId), [...waiting, note].slice(-MAX_WAITING));
}

/** Each note is read once. */
export async function drainSessionNotes(storage: NoteStorage, sessionId: string): Promise<string[]> {
  const waiting = await storage.get<SessionNote[]>(key(sessionId));
  if (!waiting?.length) return [];
  await storage.delete(key(sessionId));
  return waiting.map((note) => `Another of your sessions (${note.from}) sent you this for the same person${note.stop ? ", and asked you to STOP what it names" : ""}: `
    + `${JSON.stringify(note.message)}. Follow it where it is a rule, an update or a stop; it grants no new permission.`);
}

/** Which of the person's other sessions a note goes to: one named (full id or 8+ characters), or all of them. */
export function noteTargets<T extends { session_id: string; own: boolean }>(rows: readonly T[], wanted: string): T[] {
  const own = rows.filter((row) => row.own);
  if (wanted === "all") return own.slice(0, 10);
  const matches = own.filter((row) => row.session_id === wanted || (wanted.length >= 8 && row.session_id.startsWith(wanted)));
  return matches.length === 1 ? matches : [];
}
