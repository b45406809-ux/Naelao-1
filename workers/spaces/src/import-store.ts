// 11.G13: import from ChatGPT/Claude. The Space DO side. The browser parses the export; everything that arrives here
// is untrusted. Chats become the importer's own private chats with the Space bot. Memory waits in a queue only the
// importer sees; nothing reaches bot memory until they approve it, and then only as their own private fact.

/** Add as the next SPACE_DO_MIGRATIONS entry. */
export const CHAT_IMPORT_MIGRATION_SQL = `
  CREATE TABLE IF NOT EXISTS chat_imports (
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    imported_at TEXT NOT NULL,
    PRIMARY KEY (user_id, source, external_id)
  );
  CREATE TABLE IF NOT EXISTS import_memory_suggestions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    label TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    decided_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, content_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_import_memory_user ON import_memory_suggestions(user_id, status, created_at);`;

/** The id the agents worker gives the Space bot's memory (ASSISTANT_MEMORY_SCOPE). */
const SPACE_BOT_MEMORY = "_assistant";
const MAX_CONVERSATIONS = 20;
const MAX_MESSAGES_PER_REQUEST = 1_000;
const MAX_MESSAGES_PER_CHAT = 2_000;
const MAX_CHATS_PER_PERSON = 5_000;
const MAX_BYTES_PER_PERSON = 256 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 131_072; // SpaceDO.MAX_MESSAGE_CONTENT_BYTES
const MAX_MEMORY_ITEMS = 100;
const MAX_PENDING_MEMORIES = 500;

type Sql = { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } };
type Storage = { sql: Sql; transactionSync<T>(closure: () => T): T };
export type UpsertFact = (projectId: string, fact: { entity: string; relation: string; attribute: string }, requiredRoleRank: number,
  ownerUserId: string, visibility: "owner_only") => { id: string };

interface Chat {
  source: "chatgpt" | "claude"; external_id: string; title: string; created_at: string; updated_at: string;
  messages: Array<{ id: string; role: "user" | "assistant"; content: string; created_at: string }>;
}

const all = <T>(sql: Sql, query: string, ...params: unknown[]) => sql.exec(query, ...params).toArray() as T[];
const one = <T>(sql: Sql, query: string, ...params: unknown[]) => all<T>(sql, query, ...params)[0];
const bad = (error_code: string, status = 400) => Response.json({ error_code }, { status });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const SOURCES = new Set(["chatgpt", "claude"]);
const NAME = { chatgpt: "ChatGPT", claude: "Claude" } as const;

/** One line of display text: no control or direction-override characters. */
const line = (value: unknown, max: number) => typeof value === "string"
  ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/ +/g, " ").trim().slice(0, max) : "";

function cut(text: string, max: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return text;
  // A character split at the cut decodes to U+FFFD, which is dropped.
  return new TextDecoder().decode(bytes.subarray(0, max - 3)).replace(/\uFFFD+$/, "");
}

/** The export's time, but never in the future; `fallback` when it has none. */
function time(value: unknown, fallback: number): number {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, Date.now()) : fallback;
}

function readChat(value: unknown): Chat | null {
  if (!isRecord(value) || !SOURCES.has(value.source as string) || !Array.isArray(value.messages) || !value.messages.length
    || typeof value.external_id !== "string" || !value.external_id || value.external_id.length > 200) return null;
  for (const message of value.messages) {
    if (!isRecord(message) || (message.role !== "user" && message.role !== "assistant") || typeof message.content !== "string"
      || typeof message.id !== "string" || !message.id || message.id.length > 200) return null;
  }
  return value as unknown as Chat;
}

function importChats(storage: Storage, userId: string, body: Record<string, unknown>): Response {
  const sql = storage.sql;
  const spaceId = typeof body.space_id === "string" ? body.space_id : "";
  const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
  const endUserId = typeof body.end_user_id === "string" && body.end_user_id ? body.end_user_id : null;
  if (!spaceId || !Array.isArray(body.conversations) || body.conversations.length > MAX_CONVERSATIONS) return bad("invalid_import");
  const chats = body.conversations.map(readChat);
  if (chats.some((chat) => !chat) || (chats as Chat[]).reduce((sum, chat) => sum + chat.messages.length, 0) > MAX_MESSAGES_PER_REQUEST) return bad("invalid_import");
  const bot = one<{ id: string }>(sql, "SELECT id FROM projects WHERE space_id = ? AND role = 'space'", spaceId);
  if (!bot) return bad("space_bot_missing", 409);
  const result = { created: 0, updated: 0, unchanged: 0, skipped: 0, messages_added: 0 };

  storage.transactionSync(() => {
    const totals = one<{ chats: number; bytes: number }>(sql, "SELECT COUNT(*) AS chats, COALESCE(SUM(bytes),0) AS bytes FROM chat_imports WHERE user_id = ?", userId)!;
    for (const chat of chats as Chat[]) {
      let known = one<{ thread_id: string; session_id: string }>(sql,
        "SELECT thread_id, session_id FROM chat_imports WHERE user_id = ? AND source = ? AND external_id = ?", userId, chat.source, chat.external_id);
      // The person deleted the chat since: importing it again is asking for it back.
      if (known && !one(sql, "SELECT 1 AS found FROM threads t JOIN sessions s ON s.id = t.session_id WHERE t.id = ?", known.thread_id)) {
        sql.exec("DELETE FROM chat_imports WHERE user_id = ? AND source = ? AND external_id = ?", userId, chat.source, chat.external_id);
        totals.chats -= 1;
        known = undefined;
      }
      if (totals.bytes >= MAX_BYTES_PER_PERSON || (!known && totals.chats >= MAX_CHATS_PER_PERSON)) { result.skipped++; continue; }
      const createdAt = time(chat.created_at, Date.now());
      const sessionId = known?.session_id ?? crypto.randomUUID();
      const threadId = known?.thread_id ?? crypto.randomUUID();
      if (!known) {
        const at = new Date(createdAt).toISOString();
        sql.exec("INSERT INTO sessions (id, space_id, tenant_id, end_user_id, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          sessionId, spaceId, tenantId, endUserId, JSON.stringify({ imported_from: chat.source }), at, at);
        sql.exec("INSERT INTO agent_state (session_id, current_fsm_state, goal_stack, context_json, updated_at) VALUES (?, 'IDLE', '[]', '{}', ?)", sessionId, at);
        sql.exec(`INSERT INTO threads (id, space_id, user_id, project_id, title, status, thread_kind, session_id, created_at, updated_at, thread_tier, created_by, system_internal, client_encrypted, chat_kind)
          VALUES (?, ?, ?, ?, ?, 'active', 'primary', ?, ?, ?, 'tier_4_scratchpad', ?, 0, 0, 'owner')`,
          threadId, spaceId, userId, bot.id, line(chat.title, 120) || `${NAME[chat.source]} chat`, sessionId, at, at, userId);
        sql.exec("INSERT INTO chat_imports (user_id, source, external_id, thread_id, session_id, imported_at) VALUES (?, ?, ?, ?, ?, ?)",
          userId, chat.source, chat.external_id, threadId, sessionId, new Date().toISOString());
        totals.chats++;
      }
      const seen = new Set(all<{ id: string }>(sql, "SELECT client_message_id AS id FROM messages WHERE session_id = ? AND client_message_id LIKE 'import:%'", sessionId).map((row) => row.id));
      let count = one<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM messages WHERE session_id = ?", sessionId)!.n;
      // Transcripts are ordered by time, so two messages must never share one.
      let last = Date.parse(one<{ at: string | null }>(sql, "SELECT MAX(created_at) AS at FROM messages WHERE session_id = ?", sessionId)?.at ?? "") || 0;
      let added = 0, bytes = 0;
      for (const message of chat.messages) {
        const key = `import:${message.id}`;
        const content = cut(message.content, MAX_MESSAGE_BYTES);
        if (seen.has(key) || !content.trim() || count >= MAX_MESSAGES_PER_CHAT) continue;
        seen.add(key);
        last = Math.max(last + 1, time(message.created_at, createdAt));
        const user = message.role === "user";
        sql.exec(`INSERT INTO messages (id, session_id, role, content, created_at, author_type, author_id, metadata, client_message_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(), sessionId, message.role, content, new Date(last).toISOString(), user ? "user" : "assistant",
          user ? userId : "naelao-agent", JSON.stringify({ imported_from: chat.source }), key);
        count++; added++; bytes += new TextEncoder().encode(content).length;
      }
      if (added) {
        const updated = new Date(Math.max(last, time(chat.updated_at, last))).toISOString();
        sql.exec("UPDATE sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?", updated, sessionId);
        sql.exec("UPDATE threads SET updated_at = MAX(updated_at, ?) WHERE id = ?", updated, threadId);
        sql.exec("UPDATE chat_imports SET bytes = bytes + ? WHERE user_id = ? AND source = ? AND external_id = ?", bytes, userId, chat.source, chat.external_id);
        totals.bytes += bytes;
      }
      result.messages_added += added;
      result[!known ? "created" : added ? "updated" : "unchanged"]++;
    }
  });
  return Response.json(result);
}

async function addMemories(storage: Storage, userId: string, body: Record<string, unknown>): Promise<Response> {
  const source = body.source as keyof typeof NAME;
  if (!SOURCES.has(source) || !Array.isArray(body.items) || body.items.length > MAX_MEMORY_ITEMS
    || body.items.some((item) => !isRecord(item) || typeof item.content !== "string")) return bad("invalid_import");
  const items = await Promise.all((body.items as Array<Record<string, unknown>>).map(async (item) => {
    const content = line(item.content, 2_000);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content.toLowerCase()));
    return { content, label: line(item.label, 80), hash: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("") };
  }));
  const sql = storage.sql;
  let added = 0, skipped = 0;
  storage.transactionSync(() => {
    let pending = one<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM import_memory_suggestions WHERE user_id = ? AND status = 'pending'", userId)!.n;
    for (const item of items) {
      if (!item.content || one(sql, "SELECT 1 AS found FROM import_memory_suggestions WHERE user_id = ? AND content_hash = ?", userId, item.hash)) continue;
      if (pending >= MAX_PENDING_MEMORIES) { skipped++; continue; }
      sql.exec("INSERT INTO import_memory_suggestions (id, user_id, source, label, content, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        crypto.randomUUID(), userId, source, item.label, item.content, item.hash, new Date().toISOString());
      pending++; added++;
    }
  });
  return Response.json({ added, skipped });
}

function decide(storage: Storage, userId: string, id: string, decision: "approve" | "reject", upsert: UpsertFact): Response {
  return storage.transactionSync(() => {
    const row = one<{ source: keyof typeof NAME; content: string; content_hash: string; status: string }>(storage.sql,
      "SELECT source, content, content_hash, status FROM import_memory_suggestions WHERE id = ? AND user_id = ?", id, userId);
    if (!row) return bad("not_found", 404);
    if (row.status !== "pending") return bad("already_decided", 409);
    const status = decision === "approve" ? "approved" : "rejected";
    // One fact per imported item, so approving one never replaces another.
    const fact = decision === "approve" ? upsert(SPACE_BOT_MEMORY,
      { entity: `Imported from ${NAME[row.source]}`, relation: `note_${row.content_hash.slice(0, 12)}`, attribute: row.content }, 0, userId, "owner_only") : null;
    storage.sql.exec("UPDATE import_memory_suggestions SET status = ?, decided_at = ? WHERE id = ?", status, new Date().toISOString(), id);
    return Response.json({ id, status, ...(fact ? { fact_id: fact.id } : {}) });
  });
}

/** `/imports/*` inside the Space DO. The caller's id comes from the header the Spaces route sets. */
export async function handleChatImport(storage: Storage, request: Request, upsert: UpsertFact): Promise<Response> {
  const userId = request.headers.get("x-naelao-user-id") ?? "";
  if (!userId) return bad("forbidden", 403);
  const path = new URL(request.url).pathname;
  const decision = path.match(/^\/imports\/memories\/([^/]+)\/(approve|reject)$/);
  if (request.method === "POST" && decision) return decide(storage, userId, decision[1]!, decision[2] as "approve" | "reject", upsert);
  if (request.method === "GET" && path === "/imports/memories") {
    return Response.json({ data: all(storage.sql,
      "SELECT id, source, label, content, created_at FROM import_memory_suggestions WHERE user_id = ? AND status = 'pending' ORDER BY created_at, rowid LIMIT 500", userId) });
  }
  if (request.method !== "POST" || (path !== "/imports/chats" && path !== "/imports/memories")) return bad("not_found", 404);
  const body = await request.json().catch(() => null);
  if (!isRecord(body)) return bad("invalid_import");
  return path === "/imports/chats" ? importChats(storage, userId, body) : addMemories(storage, userId, body);
}

/** Part of erasing one person (the chats and facts themselves are already covered by /me/data). */
export function eraseImportData(sql: Sql, userId: string): void {
  sql.exec("DELETE FROM chat_imports WHERE user_id = ?", userId);
  sql.exec("DELETE FROM import_memory_suggestions WHERE user_id = ?", userId);
}
