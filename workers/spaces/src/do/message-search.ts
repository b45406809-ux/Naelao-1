import { queryAll, queryOne } from "@naelao/db";

/** D05.M4.5-6: the messages a run may search. The current conversation always; from a person's own chat with a
 *  bot, their other own chats with it; from a customer conversation, that customer's other conversations with it.
 *  A group or an unknown chat reaches nothing else. */
type Sql = Parameters<typeof queryOne>[0];
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function searchMessages(sql: Sql, sessionId: string, userId: string, query: string, limit: number) {
  const words = [...new Set(query.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => [...word].length > 1))].slice(0, 24);
  if (!words.length) return [];
  const thread = queryOne<{ project_id: string | null; chat_kind: string | null; created_by: string | null }>(sql,
    "SELECT project_id, chat_kind, created_by FROM threads WHERE session_id = ? LIMIT 1", sessionId);
  const sessions = new Set([sessionId]);
  if (thread?.project_id && thread.chat_kind === "owner" && userId && thread.created_by === userId) {
    for (const row of queryAll<{ session_id: string }>(sql,
      "SELECT session_id FROM threads WHERE project_id = ? AND chat_kind = 'owner' AND created_by = ? AND client_encrypted = 0 AND session_id IS NOT NULL ORDER BY updated_at DESC LIMIT 500",
      thread.project_id, userId)) sessions.add(row.session_id);
  } else if (thread?.project_id && thread.chat_kind === "customer") {
    for (const row of queryAll<{ session_id: string }>(sql,
      `SELECT t.session_id FROM threads t JOIN sessions s ON s.id = t.session_id
        WHERE t.project_id = ? AND t.chat_kind = 'customer' AND s.end_user_id IS NOT NULL AND s.end_user_id NOT LIKE 'agentmail:%'
          AND s.end_user_id = (SELECT end_user_id FROM sessions WHERE id = ?) LIMIT 500`,
      thread.project_id, sessionId)) sessions.add(row.session_id);
  }
  const ids = JSON.stringify([...sessions]);
  const columns = "m.id AS message_id, m.session_id, m.role, m.created_at, substr(m.content, 1, 600) AS content";
  const inScope = "m.session_id IN (SELECT value FROM json_each(?)) AND m.role IN ('user','assistant')";
  // ponytail: the word index keeps runs of Chinese or Japanese as one token, so those are matched as text.
  return CJK.test(query)
    ? queryAll<Record<string, unknown>>(sql, `SELECT ${columns} FROM messages m WHERE ${inScope} AND instr(m.content, ?) > 0 ORDER BY m.created_at DESC LIMIT ?`,
      ids, query.trim(), limit)
    : queryAll<Record<string, unknown>>(sql, `SELECT ${columns} FROM message_words f JOIN messages m ON m.rowid = f.rowid
        WHERE message_words MATCH ? AND ${inScope} ORDER BY bm25(message_words), m.created_at DESC LIMIT ?`,
      words.map((word) => `"${word}"`).join(" OR "), ids, limit);
}
