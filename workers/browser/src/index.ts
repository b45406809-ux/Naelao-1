/** Internal task-scoped browser protocol. Provider CDP sessions stay inside the DO. */
import { Hono } from "hono";
import { errorResponse, readBoundedRequestText, requestId, verifyInternalRequest } from "@naelao/http";
import { validateBrowserScope } from "@naelao/agent-sdk";
import type { BrowserEnv, BrowserRequest } from "./BrowserSessionDO.js";
import { browserSessionId } from "./browser-session-state.js";
export { WebsiteProfileDO } from "./WebsiteProfileDO.js";
export { BrowserSessionDO } from "./BrowserSessionDO.js";
export { BrowserAdmissionDO } from "./BrowserAdmissionDO.js";
export { BrowserLiveIndexDO } from "./BrowserLiveIndexDO.js";
import { liveIndexName, type LiveSessionEntry } from "./browser-live.js";
import { traced, traceHandlers } from "../../../packages/tracing/src/index.js";

const app = new Hono<{ Bindings: BrowserEnv }>();
app.use("*", requestId);
app.use("/v1/*", async (c, next) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!c.env.PLATFORM_SECRET || !tenantId || !await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET)) {
    return c.json({ error_code: "unauthorized", message: "Browser authorization required" }, 401);
  }
  await next();
  return;
});
app.post("/v1/website-profile/revoke", async c => {
  const scope = await c.req.json<import("@naelao/agent-sdk").BrowserRuntimeScope>();
  validateBrowserScope(scope);
  if (scope.tenantId !== c.req.header("x-naelao-tenant-id") || !scope.connectionId || !c.env.WEBSITE_PROFILE_DO) return c.json({ error_code: "forbidden" }, 403);
  const { websiteProfileId } = await import("./website-profile.js");
  const digest = await websiteProfileId(scope);
  const revoked = await traced(c.env.WEBSITE_PROFILE_DO.get(c.env.WEBSITE_PROFILE_DO.idFromName(digest))).fetch(new Request("http://profile/revoke", { method: "POST", body: JSON.stringify({ scope }) }));
  if (!revoked.ok) return revoked;
  const { activeScope } = await revoked.json<{activeScope?: import("@naelao/agent-sdk").BrowserRuntimeScope}>();
  if (activeScope && c.env.BROWSER_SESSION_DO) {
    const owner = [activeScope.tenantId, activeScope.spaceId, activeScope.projectId ?? "", activeScope.actorId, activeScope.agentId, activeScope.runId, activeScope.sessionId];
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(owner))))].map(x => x.toString(16).padStart(2,"0")).join("");
    // Cancellation erases the live page; the revoked profile rejects any late save.
    const canceled = await traced(c.env.BROWSER_SESSION_DO.get(c.env.BROWSER_SESSION_DO.idFromName("browser:"+hash))).fetch(new Request("http://browser-session/cancel",{method:"POST",body:JSON.stringify({scope:{...activeScope,expiresAt:Date.now()+60000}})}));
    if (!canceled.ok && canceled.status !== 404) return c.json({ error_code: "browser_session_cancel_retry_required" }, 503);
  }
  return c.json({ok:true});
});
app.post("/v1/workspace-erasure/browser-session", async c => {
  let scope: import("@naelao/agent-sdk").BrowserRuntimeScope;
  try { scope = await c.req.json<import("@naelao/agent-sdk").BrowserRuntimeScope>(); validateBrowserScope(scope); }
  catch { return c.json({ error_code: "browser_scope_invalid" }, 400); }
  if (scope.tenantId !== c.req.header("x-naelao-tenant-id") || !scope.projectId || !c.env.BROWSER_SESSION_DO || !c.env.BROWSER_ARTIFACTS)
    return c.json({ error_code: "forbidden" }, 403);
  const sessionHash = await browserSessionId(scope);
  const session = c.env.BROWSER_SESSION_DO.get(c.env.BROWSER_SESSION_DO.idFromName("browser:" + sessionHash));
  const closed = await traced(session).fetch(new Request("http://browser-session/cancel", { method: "POST", body: JSON.stringify({ scope }) }));
  if (!closed.ok && closed.status !== 404) return closed;

  // Browser screenshots use a session-specific prefix rather than project path. Delete and
  // verify this exact registered session prefix; retries restart the listing safely.
  const prefix = ".perception/" + [scope.tenantId, scope.spaceId, scope.runId, scope.sessionId].map(encodeURIComponent).join("/") + "/";
  try {
    const page = await c.env.BROWSER_ARTIFACTS.list({ prefix, limit: 1000 });
    if (page.objects.some(object => !object.key.startsWith(prefix)) || page.truncated) return c.json({ error_code: "browser_artifact_erasure_page_invalid" }, 503);
    if (page.objects.length) await c.env.BROWSER_ARTIFACTS.delete(page.objects.map(object => object.key));
    const remaining = await c.env.BROWSER_ARTIFACTS.list({ prefix, limit: 1 });
    if (remaining.objects.length || remaining.truncated) return c.json({ error_code: "browser_artifact_erasure_pending" }, 503);
  } catch { return c.json({ error_code: "browser_artifact_erasure_retry_required" }, 503); }
  return c.json({ ok: true, sessionClosed: true });
});
app.post("/v1/browser/:operation", async c => {
  const operation = c.req.param("operation");
  if (!["navigate", "observe", "snapshot", "act", "see", "close", "cancel"].includes(operation)) return c.json({ error_code: "not_found" }, 404);
  // Bounded bodies prevent raw images/provider sessions from entering the control surface.
  let text: string;
  try { text = await readBoundedRequestText(c.req.raw, 32_768); }
  catch { return c.json({ error_code: "browser_request_limit" }, 413); }
  let body: BrowserRequest;
  try { body = JSON.parse(text) as BrowserRequest; validateBrowserScope(body.scope); }
  catch { return c.json({ error_code: "browser_scope_invalid", message: "A scoped browser session is required" }, 400); }
  if (body.scope.tenantId !== c.req.header("x-naelao-tenant-id")) return c.json({ error_code: "forbidden" }, 403);
  if (!c.env.BROWSER_SESSION_DO) return c.json({ error_code: "browser_session_runtime_unavailable", message: "Browser sessions are not configured" }, 503);
  const digest = await browserSessionId(body.scope);
  const stub = c.env.BROWSER_SESSION_DO.get(c.env.BROWSER_SESSION_DO.idFromName("browser:" + digest));
  return traced(stub).fetch(new Request("http://browser-session/" + operation, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
});
// D08b.M3.i: live view and take control. The agents worker calls these for the signed-in person
// (actor) only; a model's browser calls use /v1/browser and can never reach them. The stored scope
// stays here: the caller names a session by its id from /v1/live/sessions.
const liveIdentity = async (c: { req: { json<T>(): Promise<T>; header(name: string): string | undefined } }) => {
  const body = await c.req.json<{ space_id?: unknown; actor_id?: unknown; id?: unknown; action?: unknown }>().catch(() => ({} as Record<string, unknown>));
  const ok = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9:_.-]{1,200}$/.test(value);
  if (!ok(body.space_id) || !ok(body.actor_id)) return undefined;
  return { tenantId: c.req.header("x-naelao-tenant-id") ?? "", spaceId: body.space_id, actorId: body.actor_id,
    ...(ok(body.id) ? { id: body.id } : {}), ...(typeof body.action === "string" ? { action: body.action } : {}) };
};
app.post("/v1/live/sessions", async c => {
  const who = await liveIdentity(c);
  if (!who) return c.json({ error_code: "bad_request" }, 400);
  if (!c.env.BROWSER_LIVE_INDEX_DO) return c.json({ sessions: [], configured: false });
  const index = c.env.BROWSER_LIVE_INDEX_DO.get(c.env.BROWSER_LIVE_INDEX_DO.idFromName(liveIndexName(who)));
  const listed = await traced(index).fetch(new Request("http://browser-live/list", { method: "POST", body: "{}" }));
  return c.json({ ...(await listed.json<{ sessions: unknown[] }>()), configured: true });
});
app.post("/v1/live/action", async c => {
  const who = await liveIdentity(c);
  if (!who?.id || !["watch", "control", "handback"].includes(who.action ?? "")) return c.json({ error_code: "bad_request" }, 400);
  if (!c.env.BROWSER_LIVE_INDEX_DO || !c.env.BROWSER_SESSION_DO) return c.json({ error_code: "browser_live_view_unavailable" }, 503);
  const index = c.env.BROWSER_LIVE_INDEX_DO.get(c.env.BROWSER_LIVE_INDEX_DO.idFromName(liveIndexName(who)));
  const found = await traced(index).fetch(new Request("http://browser-live/get", { method: "POST", body: JSON.stringify({ id: who.id }) }));
  if (!found.ok) return c.json({ error_code: "browser_session_not_found" }, 404);
  const { entry } = await found.json<{ entry: LiveSessionEntry }>();
  // The index is per person; check the stored scope too, so an entry can only act for its owner.
  if (entry.scope.tenantId !== who.tenantId || entry.scope.spaceId !== who.spaceId || entry.scope.actorId !== who.actorId || entry.id !== await browserSessionId(entry.scope))
    return c.json({ error_code: "forbidden" }, 403);
  const session = c.env.BROWSER_SESSION_DO.get(c.env.BROWSER_SESSION_DO.idFromName("browser:" + entry.id));
  const operation = who.action === "handback" ? "handback" : "live_view";
  return traced(session).fetch(new Request("http://browser-session/" + operation, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope: entry.scope, ...(operation === "live_view" ? { control: who.action === "control" } : {}) }) }));
});
app.get("/health", c => c.json({ ok: true, service: "browser",
  provider_configured: Boolean(c.env.BROWSER), sessions_configured: Boolean(c.env.BROWSER_SESSION_DO) }));
app.onError((error, c) => errorResponse(error, c.get("requestId") ?? "unknown"));
export default traceHandlers({ fetch: app.fetch }) satisfies ExportedHandler<BrowserEnv>;
