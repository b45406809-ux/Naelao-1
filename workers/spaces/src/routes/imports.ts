// 11.G13 import from ChatGPT/Claude. Public paths under /spaces/:spaceId/imports. The signed-in caller imports into
// their own chats and reviews their own memory only: their id comes from the router-verified headers, never the body.
import { readBoundedRequestText, requireInternalHmac, RequestBodyTooLargeError } from "@naelao/http";
import type { Context, Hono } from "hono";
import { requireSpaceMembership } from "../space-auth.js";
import { traced } from "@naelao/tracing";

const MAX_IMPORT_BYTES = 1024 * 1024;

/** Records who decided, never what the memory says. */
async function writeImportAuditEvent(db: D1Database, event: { tenantId: string; userId: string; spaceId: string; suggestionId: string; decision: string }): Promise<void> {
  try {
    await db.prepare(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
      VALUES (?,?,?,'user',?,'imported_memory',?,?,?)`)
      .bind(crypto.randomUUID(), event.tenantId, event.userId, `imported_memory_${event.decision}`, event.suggestionId, JSON.stringify({ space_id: event.spaceId }), new Date().toISOString()).run();
  } catch (error) { console.error("[imports] audit write failed", error instanceof Error ? error.name : "unknown"); }
}
type Stub = { fetch(request: Request): Promise<Response> };

export function registerImportRoutes<E extends { PLATFORM_SECRET: string; PLATFORM_DB: D1Database }>(
  app: Hono<{ Bindings: E }>,
  spaceStub: (env: E, spaceId: string, tenantId: string) => Promise<Stub>,
): void {
  const all = "/spaces/:spaceId/imports/*";
  app.use(all, requireInternalHmac((c) => (c as unknown as { env: E }).env.PLATFORM_SECRET));
  app.use(all, requireSpaceMembership({ GET: "member", POST: "member" }));

  const forward = async (c: Context<{ Bindings: E }>, method: "GET" | "POST", path: string, extra?: "chats" | "memories") => {
    const spaceId = c.req.param("spaceId") ?? "";
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const userId = c.req.header("x-naelao-user-id") ?? "";
    if (!spaceId || !tenantId || !userId) return c.json({ error_code: "unauthorized", message: "Sign in to import" }, 401);
    let body: Record<string, unknown> | undefined;
    if (extra) {
      try {
        const parsed = JSON.parse(await readBoundedRequestText(c.req.raw, MAX_IMPORT_BYTES)) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return c.json({ error_code: "invalid_import" }, 400);
        body = { ...(parsed as Record<string, unknown>), space_id: spaceId, tenant_id: tenantId,
          end_user_id: c.req.header("x-naelao-role") === "product_end_user" ? userId : null };
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
        return c.json({ error_code: "invalid_import" }, 400);
      }
    }
    const stub = await spaceStub(c.env, spaceId, tenantId);
    const send = (target: string, verb: string, payload?: unknown) => traced(stub).fetch(new Request(`http://space-do${target}`, {
      method: verb, headers: { "content-type": "application/json", "x-naelao-user-id": userId },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    }));
    if (extra === "chats") {
      const bot = await send("/projects/space-bot", "POST", { space_id: spaceId, tenant_id: tenantId });
      if (!bot.ok) return c.json({ error_code: "space_bot_unavailable" }, 503);
    }
    const res = await send(path, method, body);
    return new Response(res.body, { status: res.status, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });
  };

  app.post("/spaces/:spaceId/imports/chats", (c) => forward(c, "POST", "/imports/chats", "chats"));
  app.post("/spaces/:spaceId/imports/memories", (c) => forward(c, "POST", "/imports/memories", "memories"));
  app.get("/spaces/:spaceId/imports/memories", (c) => forward(c, "GET", "/imports/memories"));
  app.post("/spaces/:spaceId/imports/memories/:id/:decision{approve|reject}", async (c) => {
    const id = c.req.param("id") ?? "", decision = c.req.param("decision");
    const res = await forward(c, "POST", `/imports/memories/${encodeURIComponent(id)}/${decision}`);
    if (res.ok) await writeImportAuditEvent(c.env.PLATFORM_DB, { tenantId: c.req.header("x-naelao-tenant-id") ?? "", userId: c.req.header("x-naelao-user-id") ?? "",
      spaceId: c.req.param("spaceId") ?? "", suggestionId: id, decision });
    return res;
  });
}
