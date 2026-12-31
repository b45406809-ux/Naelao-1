// 11.G7 the public API (/v1/public/*) that a Space API key can call. The key is checked and metered by the auth
// worker; every downstream call is rebuilt here (no caller header is forwarded) and signed as the Space owner who
// made the key. Isolation: the Space comes from the key, a bot key sees one bot, and only chats and runs this key
// opened are readable.
import { traceparentFor, withTrace } from "@naelao/tracing";
import { Hono, type Context } from "hono";
import { signInternalRequest } from "@naelao/http";
import { isTenantActive } from "../tenant-status";
import { readBoundedRequestBytes } from "./bounded-request-body";

export interface PublicApiEnv {
  PLATFORM_SECRET: string;
  PLATFORM_DB: D1Database;
  AUTH_WORKER: Fetcher;
  SPACES_WORKER: Fetcher;
  AGENTS_WORKER: Fetcher;
  RATE_LIMIT_DO?: DurableObjectNamespace;
}

interface KeyContext { keyId: string; tenantId: string; spaceId: string; botId: string | null; userId: string }
type Ctx = Context<{ Bindings: PublicApiEnv }>;

const MAX_BODY_BYTES = 32 * 1024;
const ID = /^[A-Za-z0-9._:-]{1,160}$/;

class PublicApiError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502, readonly code: string) { super(code); }
}

export const publicApi = new Hono<{ Bindings: PublicApiEnv }>();
publicApi.onError((err, c) => err instanceof PublicApiError ? c.json({ error_code: err.code }, err.status) : c.json({ error_code: "internal_error" }, 500));

// Guessing keys is bounded per caller address before the key reaches the auth worker.
publicApi.use("*", async (c, next) => {
  if (c.env.RATE_LIMIT_DO) {
    const key = `public-api:${c.req.header("cf-connecting-ip") ?? "anonymous"}`;
    const stub = c.env.RATE_LIMIT_DO.get(c.env.RATE_LIMIT_DO.idFromName(key));
    const result = await stub.fetch("http://do/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, limit: 300 }) })
      .then(r => r.json<{ allowed: boolean }>()).catch(() => ({ allowed: true }));
    if (!result.allowed) return c.json({ error_code: "rate_limited" }, 429);
  }
  return next();
});

async function authorize(c: Ctx, scope: string): Promise<KeyContext> {
  const header = c.req.header("authorization") ?? "";
  if (!/^Bearer nak_pak_\S+$/.test(header)) throw new PublicApiError(401, "invalid_api_key");
  const res = await withTrace(c.env.AUTH_WORKER, traceparentFor(c.req.raw.headers)).fetch(new Request("http://auth/api-keys/authorize", {
    method: "POST", headers: { "content-type": "application/json", authorization: header }, body: JSON.stringify({ scope }),
  }));
  const result = await res.json<{ ok?: boolean; reason?: string; key_id?: string; tenantId?: string; space_id?: string | null; bot_id?: string | null; created_by?: string }>()
    .catch(() => ({} as Record<string, never>));
  if (res.status === 429) throw new PublicApiError(429, `rate_limited_${result.reason === "minute_limit" ? "minute" : "day"}`);
  if (res.status === 403) throw new PublicApiError(403, "scope_denied");
  if (!res.ok || !result.ok || !result.key_id || !result.tenantId) throw new PublicApiError(401, "invalid_api_key");
  if (!result.space_id || !result.created_by) throw new PublicApiError(403, "key_not_bound_to_a_space");
  if (!(await isTenantActive(c.env.PLATFORM_DB, result.tenantId))) throw new PublicApiError(403, "tenant_suspended");
  return { keyId: result.key_id, tenantId: result.tenantId, spaceId: result.space_id, botId: result.bot_id ?? null, userId: result.created_by };
}

/** One call to a worker as the key's creator, limited to the key's Space by construction of the path. */
async function downstream(c: Ctx, key: KeyContext, worker: Fetcher, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  const headers = new Headers({
    "x-naelao-tenant-id": key.tenantId, "x-naelao-user-id": key.userId, "x-naelao-end-user-id": key.userId,
    "x-naelao-role": "product_end_user", "x-naelao-scopes": "",
  });
  if (body !== undefined) headers.set("content-type", "application/json");
  const request = new Request(`http://internal/spaces/${encodeURIComponent(key.spaceId)}${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return worker.fetch(await signInternalRequest(request, c.env.PLATFORM_SECRET, "x-naelao-internal-token"));
}

async function json<T>(response: Response): Promise<T> {
  if (response.ok) return response.json<T>();
  const error = await response.json<{ error_code?: string }>().catch(() => ({} as { error_code?: string }));
  const status = ([400, 403, 404, 409, 413, 429] as const).find(s => s === response.status) ?? (response.status === 402 ? 403 : 502);
  throw new PublicApiError(status, error.error_code ?? "upstream_error");
}

/** The bot in the path, only if the key may use it and it lives in the key's Space. */
async function requireBot(c: Ctx, key: KeyContext): Promise<string> {
  const botId = c.req.param("botId") ?? "";
  if (!ID.test(botId) || (key.botId && key.botId !== botId)) throw new PublicApiError(404, "bot_not_found");
  const res = await downstream(c, key, c.env.SPACES_WORKER, "GET", `/projects/${encodeURIComponent(botId)}`);
  if (!res.ok) throw new PublicApiError(404, "bot_not_found");
  return botId;
}

/** A chat this very key opened with this bot. Anything else does not exist. */
async function requireChat(c: Ctx, key: KeyContext, botId: string, chatId: string): Promise<string> {
  const row = await c.env.PLATFORM_DB.prepare(`SELECT session_id FROM public_api_chats
      WHERE session_id = ?1 AND key_id = ?2 AND tenant_id = ?3 AND space_id = ?4 AND bot_id = ?5`)
    .bind(chatId, key.keyId, key.tenantId, key.spaceId, botId).first();
  if (!row) throw new PublicApiError(404, "chat_not_found");
  return chatId;
}

publicApi.get("/bots", async c => {
  const key = await authorize(c, "bots:read");
  const list = await json<{ data?: Array<{ id: string; name?: string; entity_type?: string }> }>(await downstream(c, key, c.env.SPACES_WORKER, "GET", "/projects"));
  const bots = (list.data ?? []).filter(b => b.entity_type !== "shared_project" && (!key.botId || b.id === key.botId));
  return c.json({ bots: bots.map(b => ({ id: b.id, name: b.name ?? "" })) });
});

publicApi.post("/bots/:botId/messages", async c => {
  const key = await authorize(c, "messages:send");
  const bytes = await readBoundedRequestBytes(c.req.raw, MAX_BODY_BYTES).catch(() => null);
  if (!bytes) throw new PublicApiError(413, "message_too_large");
  let body: { message?: unknown; chat_id?: unknown } | null = null;
  try { body = JSON.parse(new TextDecoder().decode(bytes)) as { message?: unknown; chat_id?: unknown }; } catch { /* below */ }
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) throw new PublicApiError(400, "message_required");
  const botId = await requireBot(c, key);
  const spaces = c.env.SPACES_WORKER;

  let chatId: string;
  if (body?.chat_id !== undefined) {
    if (typeof body.chat_id !== "string") throw new PublicApiError(400, "chat_id_invalid");
    chatId = await requireChat(c, key, botId, body.chat_id);
  } else {
    const thread = await json<{ id: string }>(await downstream(c, key, spaces, "POST", "/threads", { project_id: botId, title: "API chat" }));
    const session = await json<{ id: string }>(await downstream(c, key, spaces, "POST", "/sessions", { thread_id: thread.id, metadata: { title: "API chat" } }));
    chatId = session.id;
    await c.env.PLATFORM_DB.prepare("INSERT INTO public_api_chats (session_id, key_id, tenant_id, space_id, bot_id) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(chatId, key.keyId, key.tenantId, key.spaceId, botId).run();
  }
  const path = `/sessions/${encodeURIComponent(chatId)}`;
  await json(await downstream(c, key, spaces, "POST", `${path}/messages`, { role: "user", content: message, client_message_id: crypto.randomUUID() }));
  const run = await json<{ run_id?: string; id?: string; status?: string }>(
    await downstream(c, key, c.env.AGENTS_WORKER, "POST", `${path}/agent/run`, { session_id: chatId, goal: message }));
  const runId = run.run_id ?? run.id;
  if (!runId) throw new PublicApiError(502, "upstream_error");
  await c.env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO public_api_runs (run_id, session_id, tenant_id) VALUES (?1, ?2, ?3)").bind(runId, chatId, key.tenantId).run();
  return c.json({ chat_id: chatId, run_id: runId, status: run.status ?? "running" }, 202);
});

publicApi.get("/bots/:botId/chats/:chatId/runs/:runId", async c => {
  const key = await authorize(c, "messages:read");
  const botId = await requireBot(c, key);
  const chatId = await requireChat(c, key, botId, c.req.param("chatId"));
  const runId = c.req.param("runId");
  // The run lookup downstream falls back to a Space-wide task read, so only runs started here are asked for.
  const owned = await c.env.PLATFORM_DB.prepare("SELECT run_id FROM public_api_runs WHERE session_id = ?1 AND run_id = ?2 AND tenant_id = ?3").bind(chatId, runId, key.tenantId).first();
  if (!owned) throw new PublicApiError(404, "run_not_found");
  const run = await json<{ status?: string; final_answer?: string; error_code?: string }>(
    await downstream(c, key, c.env.AGENTS_WORKER, "GET", `/sessions/${encodeURIComponent(chatId)}/agent/runs/${encodeURIComponent(runId)}`));
  return c.json({ run_id: runId, status: run.status ?? "running", ...(run.final_answer !== undefined ? { reply: run.final_answer } : {}), ...(run.error_code ? { error_code: run.error_code } : {}) });
});

publicApi.get("/bots/:botId/chats/:chatId/messages", async c => {
  const key = await authorize(c, "messages:read");
  const botId = await requireBot(c, key);
  const chatId = await requireChat(c, key, botId, c.req.param("chatId"));
  type Message = { id: string; role: string; content: string; created_at?: string };
  const res = await json<{ data?: Message[]; messages?: Message[] } | Message[]>(
    await downstream(c, key, c.env.SPACES_WORKER, "GET", `/sessions/${encodeURIComponent(chatId)}/messages?limit=100&end_user_id=${encodeURIComponent(key.userId)}`));
  const messages = Array.isArray(res) ? res : res.data ?? res.messages ?? [];
  return c.json({ messages: messages.filter(m => m.role === "user" || m.role === "assistant")
    .map(m => ({ id: m.id, role: m.role, content: m.content, ...(m.created_at ? { created_at: m.created_at } : {}) })) });
});

publicApi.get("/usage", async c => {
  const key = await authorize(c, "usage:read");
  const days = await c.env.PLATFORM_DB.prepare("SELECT usage_date, request_count FROM public_api_key_usage WHERE key_id = ?1 AND tenant_id = ?2 ORDER BY usage_date DESC LIMIT 30")
    .bind(key.keyId, key.tenantId).all<{ usage_date: string; request_count: number }>();
  return c.json({ key_id: key.keyId, days: (days.results ?? []).map(d => ({ date: d.usage_date, requests: d.request_count })) });
});
