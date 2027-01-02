/** Search by meaning beside the word search (D05.M4.5): the two rankings are merged by rank. Embeddings are made when a
 *  search first needs them, kept beside the message, and dropped with it. Any failure leaves the word search as it was. */
import { queryAll } from "@naelao/db";
import { errorLabel } from "@naelao/http";
import { askedWords, excerptFor, reachableSessions, searchMessages } from "./message-search.js";

type Sql = Parameters<typeof queryAll>[0];

export const MESSAGE_VECTORS_MIGRATION_SQL = `
  CREATE TABLE IF NOT EXISTS message_vectors (message_rowid INTEGER PRIMARY KEY, vector BLOB NOT NULL);
  CREATE TRIGGER IF NOT EXISTS message_vectors_delete AFTER DELETE ON messages BEGIN
    DELETE FROM message_vectors WHERE message_rowid = OLD.rowid;
  END;
  CREATE TRIGGER IF NOT EXISTS message_vectors_update AFTER UPDATE OF content ON messages BEGIN
    DELETE FROM message_vectors WHERE message_rowid = OLD.rowid;
  END;
`;

export const MEANING_MODEL = "baai/bge-m3";
/** Chat text is private: only hosts that keep nothing and train on nothing. */
export const MEANING_PROVIDER = { zdr: true, data_collection: "deny" } as const;
/** Newest messages of the reachable chats that are compared. */
const CANDIDATES = 5_000;
/** New embeddings made in one search; older messages are picked up by later searches. */
const EMBED_PER_SEARCH = 512;
const BATCH = 64;
const TEXT = 4_000;
/** Rank fusion constant, tuned on half of LoCoMo and LongMemEval (docs/quality/memory-bench.md). */
const K = 20;
const TIMEOUT_MS = 8_000;

/** A unit vector as signed bytes: 1 KB a message. */
export function packVector(values: number[]): Uint8Array {
  const norm = Math.hypot(...values) || 1;
  return new Uint8Array(Int8Array.from(values, (v) => Math.round((v / norm) * 127)).buffer);
}
const unpack = (blob: ArrayBuffer | Uint8Array) => blob instanceof Uint8Array ? new Int8Array(blob.buffer, blob.byteOffset, blob.byteLength) : new Int8Array(blob);

/** What one search paid the embedding host, so the caller can count it toward the person's usage. */
export interface Spent { tokens: number; usd: number }

async function embed(key: string, input: string[], doFetch: typeof fetch, spent: Spent): Promise<number[][]> {
  const response = await doFetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: MEANING_MODEL, input, provider: MEANING_PROVIDER, usage: { include: true } }),
  });
  if (!response.ok) throw new Error(`embeddings ${response.status}`);
  const body = await response.json() as { data?: Array<{ index: number; embedding: number[] }>; usage?: { total_tokens?: number; cost?: number } };
  spent.tokens += body.usage?.total_tokens ?? 0;
  spent.usd += body.usage?.cost ?? 0;
  if (body.data?.length !== input.length) throw new Error("embeddings_incomplete");
  return [...body.data].sort((a, b) => a.index - b.index).map((row) => row.embedding);
}

export async function searchByMeaning(sql: Sql, key: string, sessionId: string, userId: string, query: string, limit: number, doFetch: typeof fetch = fetch, spent: Spent = { tokens: 0, usd: 0 }) {
  const words = () => searchMessages(sql, sessionId, userId, query, limit);
  const asked = askedWords(query);
  if (!asked.length) return words();
  // A browser-encrypted chat holds only ciphertext: nothing to embed, and nothing to send.
  const reachable = () => queryAll<{ id: string }>(sql,
    `SELECT value AS id FROM json_each(?) WHERE value NOT IN (SELECT session_id FROM threads WHERE client_encrypted != 0 AND session_id IS NOT NULL)`,
    JSON.stringify(reachableSessions(sql, sessionId, userId))).map((row) => row.id);
  const inScope = "m.session_id IN (SELECT value FROM json_each(?)) AND m.role IN ('user','assistant') AND trim(m.content) != ''";

  let question: Int8Array;
  try {
    const missing = queryAll<{ rowid: number; content: string }>(sql,
      `SELECT rowid, substr(content, 1, ${TEXT}) AS content FROM (SELECT m.rowid AS rowid, m.content AS content FROM messages m WHERE ${inScope} ORDER BY m.created_at DESC LIMIT ${CANDIDATES})
        WHERE rowid NOT IN (SELECT message_rowid FROM message_vectors) LIMIT ${EMBED_PER_SEARCH}`, JSON.stringify(reachable()));
    const batches = Array.from({ length: Math.ceil(missing.length / BATCH) }, (_, i) => missing.slice(i * BATCH, (i + 1) * BATCH));
    const save = async (batch: typeof missing) => {
      const vectors = await embed(key, batch.map((row) => row.content), doFetch, spent);
      // The message may have been deleted or rewritten while we waited: save only what still reads the same.
      batch.forEach((row, i) => sql.exec(`INSERT OR REPLACE INTO message_vectors (message_rowid, vector)
        SELECT rowid, ? FROM messages WHERE rowid = ? AND substr(content, 1, ${TEXT}) = ?`, packVector(vectors[i]!), row.rowid, row.content));
    };
    // Wait for every request even when one fails, so that all that was paid for is counted.
    const [asQuestion] = await Promise.allSettled([embed(key, [query], doFetch, spent), ...batches.map((batch) => save(batch).catch((error) => {
      console.warn("message_embedding_failed", errorLabel(error));
    }))]);
    if (asQuestion.status === "rejected") throw asQuestion.reason;
    question = unpack(packVector((asQuestion.value as number[][])[0]!));
  } catch (error) {
    console.warn("meaning_search_unavailable", errorLabel(error));
    return words();
  }

  // Read the access rule again: a chat may have been removed or closed while we waited.
  const ids = JSON.stringify(reachable());
  const meaning = queryAll<{ id: string; vector: ArrayBuffer }>(sql,
    `SELECT m.id AS id, v.vector AS vector FROM messages m JOIN message_vectors v ON v.message_rowid = m.rowid WHERE ${inScope} ORDER BY m.created_at DESC LIMIT ${CANDIDATES}`, ids)
    .map((row) => {
      const vector = unpack(row.vector);
      let score = 0;
      for (let i = 0; i < question.length; i++) score += question[i]! * (vector[i] ?? 0);
      return { id: row.id, score };
    }).sort((a, b) => b.score - a.score).slice(0, 100);
  const byWords = searchMessages(sql, sessionId, userId, query, 100) as Record<string, unknown>[];
  const scores = new Map<string, number>();
  for (const list of [byWords.map((row) => String(row["message_id"])), meaning.map((row) => row.id)]) {
    list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (K + rank + 1)));
  }
  const top = [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
  const rows = new Map(queryAll<Record<string, unknown>>(sql,
    `SELECT m.id AS message_id, m.session_id, m.role, m.created_at, substr(m.content, 1, 20000) AS content FROM messages m
      WHERE ${inScope} AND m.id IN (SELECT value FROM json_each(?))`, ids, JSON.stringify(top))
    .map((row) => [String(row["message_id"]), { ...row, content: excerptFor(String(row["content"]), asked) }]));
  return top.flatMap((id) => rows.get(id) ?? []);
}
