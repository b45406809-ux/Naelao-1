import { execute, queryAll } from "@naelao/db";

/** D05.M1 / R-B3: notes a bot wrote in one chat, readable from its other chats. Who may read a note is the
 *  "audience" it was written for, worked out by the Space from the conversation, never taken from the caller. */
type Sql = Parameters<typeof queryAll>[0];
const KEPT = 2_000;

export function addNote(sql: Sql, projectId: string, audience: string, text: string, now: string): { id: string } {
  const id = crypto.randomUUID();
  execute(sql, "INSERT INTO project_notes(id, project_id, audience, text, created_at) VALUES(?,?,?,?,?)", id, projectId, audience, text, now);
  execute(sql, `DELETE FROM project_notes WHERE project_id = ? AND audience = ? AND rowid NOT IN
    (SELECT rowid FROM project_notes WHERE project_id = ? AND audience = ? ORDER BY rowid DESC LIMIT ${KEPT})`, projectId, audience, projectId, audience);
  return { id };
}

export function findNotes(sql: Sql, projectId: string, audiences: string[], query: string, limit: number) {
  const words = [...new Set(query.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => [...word].length > 1))].slice(0, 24);
  if (!words.length || !audiences.length) return [];
  return queryAll<{ id: string; text: string; created_at: string }>(sql,
    `SELECT n.id, n.text, n.created_at FROM project_note_words f JOIN project_notes n ON n.rowid = f.rowid
      WHERE project_note_words MATCH ? AND n.project_id = ? AND n.audience IN (SELECT value FROM json_each(?))
      ORDER BY bm25(project_note_words), n.rowid DESC LIMIT ?`,
    words.map((word) => `"${word}"`).join(" OR "), projectId, JSON.stringify(audiences), limit);
}

export const removeNote = (sql: Sql, projectId: string, audiences: string[], id: string) => execute(sql,
  "DELETE FROM project_notes WHERE id = ? AND project_id = ? AND audience IN (SELECT value FROM json_each(?))", id, projectId, JSON.stringify(audiences));
