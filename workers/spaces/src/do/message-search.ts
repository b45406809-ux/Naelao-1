import { queryAll, queryOne } from "@naelao/db";

/** D05.M4.5-6: the messages a run may search. The current conversation always; from a person's own chat with a
 *  bot, their other own chats with it; from a customer conversation, that customer's other conversations with it.
 *  A group or an unknown chat reaches nothing else. */
type Sql = Parameters<typeof queryOne>[0];
/** Words that only ask. They are left out of a search unless nothing else is in it. */
const ASKING = new Set(("a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its me my of on or our "
  + "she should so tell than that the their them they this to us was we were what when where which who whom whose why will with would you your").split(" "));
/** How much a match counts for the message before and after it (docs/quality/memory-bench.md, NMB-1). */
const BESIDE = 0.5;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const EXCERPT = 1_000;
/** The words of a question that are worth looking for. */
export function askedWords(query: string): string[] {
  const all = [...new Set(query.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => [...word].length > 1))].slice(0, 24);
  const asked = all.filter((word) => !ASKING.has(word));
  return asked.length ? asked : all;
}
/** The part of a long message that holds the most of the words asked for, not just its beginning. */
export function excerptFor(content: string, words: string[]): string {
  if (content.length <= EXCERPT) return content;
  const lower = content.toLowerCase();
  // A word's first letters, so "invoices" also marks "invoice".
  const hits = words.flatMap((word) => {
    const stem = word.length > 5 ? word.slice(0, -2) : word, at: Array<{ at: number; word: string }> = [];
    for (let i = lower.indexOf(stem); i >= 0 && at.length < 50; i = lower.indexOf(stem, i + stem.length)) at.push({ at: i, word });
    return at;
  }).sort((a, b) => a.at - b.at);
  let start = 0, best = 0;
  for (const hit of hits) {
    const from = Math.max(0, hit.at - EXCERPT / 4);
    const inside = new Set(hits.filter((other) => other.at >= from && other.at < from + EXCERPT).map((other) => other.word)).size;
    if (inside > best) { best = inside; start = from; }
  }
  return `${start ? "…" : ""}${content.slice(start, start + EXCERPT)}${start + EXCERPT < content.length ? "…" : ""}`;
}

/** The conversations a search from this one may reach. Word search and meaning search share this rule. */
export function reachableSessions(sql: Sql, sessionId: string, userId: string): string[] {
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
  return [...sessions];
}

export function searchMessages(sql: Sql, sessionId: string, userId: string, query: string, limit: number) {
  const words = askedWords(query);
  if (!words.length) return [];
  const ids = JSON.stringify(reachableSessions(sql, sessionId, userId));
  const columns = "m.id AS message_id, m.session_id, m.role, m.created_at, substr(m.content, 1, 20000) AS content";
  const inScope = "m.session_id IN (SELECT value FROM json_each(?)) AND m.role IN ('user','assistant')";
  // ponytail: the word index keeps runs of Chinese or Japanese as one token, so those are matched as text.
  const cut = (rows: Record<string, unknown>[]) => rows.map((row) => ({ ...row, content: excerptFor(String(row["content"] ?? ""), CJK.test(query) ? [query.trim().toLowerCase()] : words) }));
  if (CJK.test(query)) return cut(queryAll<Record<string, unknown>>(sql, `SELECT ${columns} FROM messages m WHERE ${inScope} AND instr(m.content, ?) > 0 ORDER BY m.created_at DESC LIMIT ?`,
      ids, query.trim(), limit));
  const hits = queryAll<{ rowid: number; score: number }>(sql, `SELECT m.rowid AS rowid, -bm25(message_words) AS score
    FROM message_words f JOIN messages m ON m.rowid = f.rowid WHERE message_words MATCH ? AND ${inScope} ORDER BY bm25(message_words), m.created_at DESC LIMIT 100`,
    words.map((word) => `"${word}"`).join(" OR "), ids);
  if (!hits.length) return [];
  // An answer often shares no word with the question it follows, so each match also counts, in part, for the messages beside it.
  return cut(queryAll<Record<string, unknown>>(sql, `WITH hit AS (SELECT json_extract(value,'$.rowid') AS id, json_extract(value,'$.score') AS score FROM json_each(?)),
      ranked AS (SELECT m.rowid AS id, m.session_id FROM messages m WHERE m.session_id IN (SELECT DISTINCT session_id FROM messages WHERE rowid IN (SELECT id FROM hit)) AND m.role IN ('user','assistant')),
      placed AS (SELECT id, LAG(id) OVER w AS before, LEAD(id) OVER w AS after FROM ranked WINDOW w AS (PARTITION BY session_id ORDER BY id)),
      scored AS (SELECT p.id, COALESCE(h.score,0) + ${BESIDE} * (COALESCE(b.score,0) + COALESCE(a.score,0)) AS score
        FROM placed p LEFT JOIN hit h ON h.id = p.id LEFT JOIN hit b ON b.id = p.before LEFT JOIN hit a ON a.id = p.after)
    SELECT ${columns} FROM scored s JOIN messages m ON m.rowid = s.id WHERE s.score > 0 ORDER BY s.score DESC, m.created_at DESC LIMIT ?`,
    JSON.stringify(hits), limit));
}
