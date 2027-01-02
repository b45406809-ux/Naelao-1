// D05.M8.10: a person's own nightly learning for one bot (on or off, what it learned, undo), and the hourly sweep.
import { errorLabel, signInternalRequest } from "@naelao/http";
import { getDOName } from "@naelao/crypto";
import { traced } from "@naelao/tracing";
import type { Context, Hono } from "hono";
import * as store from "./script-engine/night-learning/store.js";

interface NightEnv {
  PLATFORM_SECRET: string;
  PLATFORM_DB?: D1Database;
  NIGHT_LEARNING_ENABLED?: string;
  NAELAO_AGENT_DO: { idFromName(name: string): unknown; get(id: never): { fetch(request: Request): Promise<Response> } };
}
const ID = /^[A-Za-z0-9._:-]{0,160}$/;

export function registerNightLearningRoutes<E extends NightEnv>(app: Hono<{ Bindings: E }>, who: (c: Context<{ Bindings: E }>, spaceId: string) => Promise<{ tenantId: string; userId: string; role: string }>): void {
  const person = async (c: Context<{ Bindings: E }>, botId: unknown) => {
    const spaceId = c.req.param("spaceId")!;
    const caller = await who(c, spaceId);
    const bot = typeof botId === "string" && ID.test(botId) ? botId : "";
    return { caller, key: { tenantId: caller.tenantId, spaceId, botId: bot, userId: caller.userId } };
  };
  const view = async (db: D1Database, key: store.Person) => {
    const settings = await store.readSettings(db, key);
    const tips = (await store.listTips(db, key)).map(({ id, tip, status, note, created_at }) => ({ id, tip, status, note, created_at }));
    return { available: true, enabled: settings?.enabled ?? false, last_note: settings?.lastNote ?? null, tips };
  };

  app.get("/spaces/:spaceId/assistant/night-learning", async (c) => {
    const { key } = await person(c, c.req.query("project_id"));
    const db = c.env.PLATFORM_DB;
    if (c.env.NIGHT_LEARNING_ENABLED !== "true" || !db) return c.json({ available: false, enabled: false, last_note: null, tips: [] });
    return c.json(await view(db, key), 200, { "cache-control": "private, no-store" });
  });

  app.post("/spaces/:spaceId/assistant/night-learning", async (c) => {
    const body = await c.req.json<{ project_id?: unknown; enabled?: unknown; timezone?: unknown; tip_id?: unknown; on?: unknown }>().catch(() => null);
    if (!body) return c.json({ error_code: "invalid_request" }, 400);
    const { caller, key } = await person(c, body.project_id);
    const db = c.env.PLATFORM_DB;
    if (c.env.NIGHT_LEARNING_ENABLED !== "true" || !db) return c.json({ error_code: "night_learning_unavailable" }, 404);
    if (typeof body.tip_id === "string" && typeof body.on === "boolean") {
      if (!await store.setTip(db, key, body.tip_id, body.on)) return c.json({ error_code: "tip_not_found" }, 404);
    } else if (typeof body.enabled === "boolean") {
      const timezone = typeof body.timezone === "string" && body.timezone.length <= 64 ? body.timezone : "UTC";
      try { store.localNight(Date.now(), timezone); } catch { return c.json({ error_code: "invalid_timezone" }, 400); }
      await store.setEnabled(db, key, { enabled: body.enabled, callerRole: caller.role, timezone });
    } else return c.json({ error_code: "invalid_request" }, 400);
    return c.json(await view(db, key), 200, { "cache-control": "private, no-store" });
  });
}

/** Hourly: starts tonight's run for everyone whose quiet hours are now and who has something to learn from. */
export async function sweepNightLearning(env: NightEnv, now: number): Promise<number> {
  const db = env.PLATFORM_DB;
  if (env.NIGHT_LEARNING_ENABLED !== "true" || !db) return 0;
  let started = 0;
  for (const due of await store.dueTonight(db, now)) {
    if (!await store.claimNight(db, due, due.date)) continue;
    try {
      const name = await getDOName("agent", `night:${due.spaceId}:${due.botId}:${due.userId}`, due.tenantId, env.PLATFORM_SECRET);
      const stub = env.NAELAO_AGENT_DO.get(env.NAELAO_AGENT_DO.idFromName(name) as never);
      const response = await traced(stub).fetch(await signInternalRequest(new Request("http://agent-do/internal/night-learning/run", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": due.tenantId },
        body: JSON.stringify({ tenantId: due.tenantId, spaceId: due.spaceId, botId: due.botId, userId: due.userId, callerRole: due.callerRole, date: due.date }),
      }), env.PLATFORM_SECRET));
      if (response.ok) started++;
      else console.warn("night_learning_failed", { status: response.status });
    } catch (error) {
      console.warn("night_learning_failed", errorLabel(error));
    }
  }
  return started;
}
