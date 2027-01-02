// D05.M2.5 / 11.G2: what agent session DOs remember about one person (Memory OS notes, facts, summaries, wiki and
// their vectors), and their chat transcripts and run history, for data export and account erasure. `POST /internal/session-memory` finds the DOs; each DO
// answers on the same path through `handleSessionMemory`. Both are signed, internal calls only.
import { errorLabel } from "@naelao/http";
import { getDOName } from "@naelao/crypto";
import { actorAddress } from "@naelao/agent-sdk";
import { mintInternalToken, signInternalRequest, verifyInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import type { Hono } from "hono";
import { nightLearningData } from "./script-engine/night-learning/store.js";
import { goalJournals, transcripts, type Kv } from "./session-memory-transcripts.js";

const PATH = "/internal/session-memory";
const LIMIT = 5000;
const TABLES = { facts: "structured_facts", episodic: "episodic_log", summaries: "fabric_store", wiki: "wiki_store" } as const;

interface Sql { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } }
interface StoreEnv { PLATFORM_SECRET?: string; MEMORY_VECTORIZE?: { deleteByIds(ids: string[]): Promise<unknown> } }

async function signedBody(request: Request, secret: string | undefined): Promise<Record<string, unknown> | null> {
  const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
  if (!tenantId || !secret || !await verifyInternalRequest(request.clone() as Request, tenantId, secret)) return null;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  return body && body.tenantId === tenantId && typeof body.userId === "string" && body.userId
    && (body.action === "export" || body.action === "erase") ? body : null;
}

/** Inside one agent DO. `own`: the DO holds only this person's work, so rows with no user are theirs too. */
export async function handleSessionMemory(sql: Sql, env: StoreEnv, request: Request, kv?: Kv): Promise<Response> {
  const body = await signedBody(request, env.PLATFORM_SECRET);
  if (!body) return Response.json({ error_code: "forbidden" }, { status: 403 });
  const where = body.own === true ? "user_id IN (?, '')" : "user_id = ?";
  // A DO that never ran has no tables; nothing is created here.
  const present = new Set((sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray() as Array<{ name: string }>).map((row) => row.name));
  const tables = Object.entries(TABLES).filter(([, table]) => present.has(table));
  // The old key/value store has no user column.
  const legacy = body.own === true && present.has("agent_memory");
  // Background goals are the key/value entries that name their person; each goal's id is also its run id.
  const goals = [...await kv?.list?.({ prefix: "background-goal:" }) ?? []]
    .filter(([, value]) => body.runs === true || (value as { userId?: unknown } | undefined)?.userId === body.userId);
  const goalRuns = goals.map(([key]) => key.slice("background-goal:".length));

  if (body.action === "export") {
    const out: Record<string, unknown[]> = transcripts(sql, present, "export", body.userId as string, body.runs === true, LIMIT, goalRuns);
    if (goals.length) out.background_goals = goals.slice(0, LIMIT).map(([, value]) => value);
    Object.assign(out, await goalJournals(sql, present, kv, "export", body.userId as string, body.runs === true, LIMIT));
    for (const [key, table] of tables) {
      const rows = sql.exec(`SELECT * FROM ${table} WHERE ${where} LIMIT ${LIMIT}`, body.userId).toArray();
      if (rows.length) out[key] = rows;
    }
    const notes = legacy ? sql.exec(`SELECT * FROM agent_memory LIMIT ${LIMIT}`).toArray() : [];
    if (notes.length) out.notes = notes;
    return Response.json(out);
  }

  // Vectors first: if this fails the rows stay, and the retry still knows their ids.
  if (present.has(TABLES.episodic) && env.MEMORY_VECTORIZE) {
    const ids = (sql.exec(`SELECT id FROM episodic_log WHERE ${where}`, body.userId).toArray() as Array<{ id: string }>).map((row) => row.id);
    for (let at = 0; at < ids.length; at += 100) await env.MEMORY_VECTORIZE.deleteByIds(ids.slice(at, at + 100));
  }
  for (const [, table] of tables) sql.exec(`DELETE FROM ${table} WHERE ${where}`, body.userId);
  if (legacy) sql.exec("DELETE FROM agent_memory");
  transcripts(sql, present, "erase", body.userId as string, body.runs === true, LIMIT, goalRuns);
  await goalJournals(sql, present, kv, "erase", body.userId as string, body.runs === true, LIMIT);
  // Last: a retry after a failure above still finds the goals' runs.
  for (const [key] of goals) await kv!.delete(key);
  return Response.json({});
}

interface RouteEnv {
  PLATFORM_SECRET: string;
  NAELAO_AGENT_DO: { idFromName(name: string): unknown; get(id: never): { fetch(request: Request): Promise<Response> } };
  SCRIPTS_R2?: R2Bucket;
  PLATFORM_DB?: D1Database;
}
/** `runs`: every transcript in the DO is the person's (default: `own` for chats and their private space). */
interface Target { source: string; name: string; own: boolean; runs?: boolean }

const list = (value: unknown) => Array.isArray(value) ? value : [];
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;

/** The DO names that can hold memory written for these chats, bots and projects (see index.ts getAgentDO*). */
async function targets(env: RouteEnv, body: Record<string, unknown>): Promise<Target[]> {
  const tenantId = body.tenantId as string, spaceId = body.spaceId as string, userId = body.userId as string;
  const agents = list(body.agentIds).filter(text);
  const agent = (resource: string) => getDOName("agent", resource, tenantId, env.PLATFORM_SECRET);
  const out: Target[] = [];
  for (const session of list(body.sessions) as Array<{ id?: unknown; own?: unknown }>) {
    if (!text(session?.id)) continue;
    for (const key of [session.id, `${session.id}:voice-control`, ...agents.map((id) => `${session.id}:${id}`)])
      out.push({ source: `chat:${key}`, name: await agent(key), own: session.own === true });
  }
  if (body.base !== true) return out;
  for (const id of ["naelao-agent", ...agents]) out.push({ source: `bot:${id}`, name: await agent(`${spaceId}:${id}`), own: false });
  out.push({ source: "space", name: actorAddress({ scope: "SPACE_WIDE", spaceId }), own: false });
  for (const project of list(body.projects) as Array<{ id?: unknown; own?: unknown }>) {
    if (text(project?.id)) out.push({ source: `project:${project.id}`, name: actorAddress({ scope: "PROJECT_BOUND", spaceId, projectId: project.id }), own: project.own === true,
      // Others may have run in an owned bot that has members; only erasure is told the bot is theirs alone.
      runs: project.own === true && body.action === "erase" });
  }
  out.push({ source: "personal", name: actorAddress({ scope: "USER_PRIVATE", spaceId, userId }), own: true });
  return out;
}

export function registerSessionMemoryRoutes<E extends RouteEnv>(app: Hono<{ Bindings: E }>): void {
  app.post(PATH, async (c) => {
    const env = c.env;
    const body = await signedBody(c.req.raw, env.PLATFORM_SECRET);
    if (!body || !text(body.spaceId)) return c.json({ error_code: "forbidden" }, 403);
    const tenantId = body.tenantId as string;
    const token = await mintInternalToken(env.PLATFORM_SECRET, tenantId);
    const ask = async (target: Target) => {
      const stub = env.NAELAO_AGENT_DO.get(env.NAELAO_AGENT_DO.idFromName(target.name) as never);
      const response = await traced(stub).fetch(await signInternalRequest(new Request(`http://agent-do${PATH}`, {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": token },
        body: JSON.stringify({ tenantId, userId: body.userId, action: body.action, own: target.own, runs: target.runs ?? target.own }),
      }), env.PLATFORM_SECRET));
      if (!response.ok) throw new Error(`session_memory_${response.status}`);
      const found = await response.json() as Record<string, unknown>;
      return Object.keys(found).length ? { source: target.source, ...found } : null;
    };
    const all = await targets(env, body), data: unknown[] = [];
    try {
      for (let at = 0; at < all.length; at += 10) data.push(...(await Promise.all(all.slice(at, at + 10).map(ask))).filter(Boolean));
      // D05.M8.10: what was collected and learned overnight.
      if (body.base === true && env.PLATFORM_DB) {
        const learned = await nightLearningData(env.PLATFORM_DB, { tenantId, spaceId: body.spaceId, userId: body.userId as string }, body.action as "export" | "erase");
        if (Object.keys(learned).length) data.push({ source: "night-learning", ...learned });
      }
      // Wiki mirrors in R2 are filed by person.
      if (body.action === "erase" && body.base === true && env.SCRIPTS_R2 && /^[A-Za-z0-9._:-]{1,160}$/.test(body.userId as string)) {
        for (let more = true; more;) {
          const page = await env.SCRIPTS_R2.list({ prefix: `spaces/${body.spaceId}/memory/wiki/${body.userId}/`, limit: 1000 });
          if (page.objects.length) await env.SCRIPTS_R2.delete(page.objects.map((object) => object.key));
          more = page.truncated;
        }
      }
    } catch (error) {
      console.error("session_memory_failed", errorLabel(error));
      return c.json({ error_code: "session_memory_unavailable" }, 502);
    }
    return c.json({ data });
  });
}
