import type { Context, Hono } from "hono";
import type { Env } from "../index.js";
import { gadgetActorId } from "../do/MicroAppDO.js";
import { resolveEndUserSpaceRole } from "../space-auth.js";
import { getDOName } from "@naelao/crypto";
import { mintInternalToken, readBoundedRequestBytes, readBoundedRequestText, readBoundedResponseJson, requireInternalHmac, resignForwardedRequest, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import { sharingIsOff } from "./extension-sharing.js";
import { projectExtensions } from "../project-extensions.js";
import { getPlanLimits, payerTier } from "@naelao/entitlements";
import type { ExtensionRecordTypeV1 } from "@naelao/agent-sdk";

const MAX_GADGET_REQUEST_BYTES = 1024 * 1024;
const MAX_CANVAS_GADGET_RESPONSE_BYTES = 512 * 1024;

export type SharedRuntimeStatus = { error: string | null; managed: boolean; installationId?: string; extensionId?: string;
  releaseVersion?: string; publisherId?: string; publisherKeyId?: string; phoneChannel?: boolean;
  phoneDashboardAllowed?: boolean; phoneSimulationAllowed?: boolean };
export async function sharedExtensionRuntimeError(env: Env, tenantId: string, spaceId: string, appId: string): Promise<SharedRuntimeStatus> {
  if (!env.SPACE_DO) return { error: null, managed: false };
  try {
    const actor = env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, env.PLATFORM_SECRET));
    const query = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, app_id: appId });
    const response = await traced(env.SPACE_DO.get(actor)).fetch(new Request(`http://space-do/space-shared-extension-runtime?${query}`));
    if (!response.ok) return { error: "space_extension_runtime_unavailable", managed: true };
    const runtime = await readBoundedResponseJson<{ managed?: unknown; active?: unknown; releaseValid?: unknown; dependenciesResolved?: unknown;
      publisherId?: unknown; publisherKeyId?: unknown; installationId?: unknown; extensionId?: unknown; releaseVersion?: unknown;
      phoneChannel?: unknown; phoneDashboardAllowed?: unknown; phoneSimulationAllowed?: unknown }>(response, 16 * 1024);
    if (runtime.managed !== true) return { error: null, managed: false };
    if (runtime.dependenciesResolved === false) return { error: "space_extension_dependency_unavailable", managed: true };
    if (runtime.active !== true || runtime.releaseValid !== true) return { error: "space_extension_release_invalid", managed: true };
    if (typeof runtime.publisherKeyId === "string") {
      if (typeof runtime.publisherId !== "string" || !/^pub_[a-z0-9_-]{1,48}$/.test(runtime.publisherId)
        || !/^[a-f0-9]{64}$/.test(runtime.publisherKeyId)) return { error: "space_extension_publisher_revoked", managed: true };
      const publisher = await env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys
        WHERE tenant_id=? AND space_id=? AND publisher_id=? AND key_id=? AND status='active'`)
        .bind(tenantId, spaceId, runtime.publisherId, runtime.publisherKeyId).first();
      if (!publisher) return { error: "space_extension_publisher_revoked", managed: true };
    }
    return { error: null, managed: true,
      ...(typeof runtime.installationId === "string" ? { installationId: runtime.installationId } : {}),
      ...(typeof runtime.extensionId === "string" ? { extensionId: runtime.extensionId } : {}),
      ...(typeof runtime.releaseVersion === "string" ? { releaseVersion: runtime.releaseVersion } : {}),
      ...(typeof runtime.publisherId === "string" ? { publisherId: runtime.publisherId } : {}),
      ...(typeof runtime.publisherKeyId === "string" ? { publisherKeyId: runtime.publisherKeyId } : {}),
      ...(typeof runtime.phoneChannel === "boolean" ? { phoneChannel: runtime.phoneChannel } : {}),
      ...(typeof runtime.phoneDashboardAllowed === "boolean" ? { phoneDashboardAllowed: runtime.phoneDashboardAllowed } : {}),
      ...(typeof runtime.phoneSimulationAllowed === "boolean" ? { phoneSimulationAllowed: runtime.phoneSimulationAllowed } : {}) };
  } catch { return { error: "space_extension_runtime_unavailable", managed: true }; }
}

export async function extensionRuntimeWork(env: Env, input: { action: "acquire" | "release"; tenantId: string; spaceId: string;
  projectId: string | null; installationId: string; workId: string; workKind: "gadget" | "gadget_read" | "phone_simulation" }): Promise<{ acquired?: boolean; errorCode?: string }> {
  if (!env.SPACE_DO) return { errorCode: "extension_runtime_work_unavailable" };
  try {
    const id = env.SPACE_DO.idFromName(await getDOName("space", input.spaceId, input.tenantId, env.PLATFORM_SECRET));
    const response = await traced(env.SPACE_DO.get(id)).fetch(await signInternalRequest(new Request("http://space-do/extension-runtime-work", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) },
      body: JSON.stringify({ ...input, instanceId: input.installationId }),
    }), env.PLATFORM_SECRET));
    const result = await readBoundedResponseJson<{ acquired?: unknown; error_code?: unknown }>(response, 8 * 1024)
      .catch(() => ({} as { acquired?: unknown; error_code?: unknown }));
    return { acquired: response.ok && result.acquired === true,
      ...(typeof result.error_code === "string" ? { errorCode: result.error_code } : response.ok ? {} : { errorCode: "extension_runtime_work_unavailable" }) };
  } catch { return { errorCode: "extension_runtime_work_unavailable" }; }
}

/** Keep an admitted installation lease until a streamed Worker response is consumed or cancelled. */
export async function releaseRuntimeWorkAfterResponse(response: Response, release: () => Promise<unknown>): Promise<Response> {
  if (!response.body) { await release(); return response; }
  const reader = response.body.getReader();
  let released = false;
  const releaseOnce = async () => {
    if (released) return;
    released = true;
    await release();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          controller.close();
          await releaseOnce();
        } else controller.enqueue(result.value);
      } catch (error) {
        controller.error(error);
        await releaseOnce();
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); }
      finally { await releaseOnce(); }
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function registerGadgetMcpRoutes(app: Hono<{ Bindings: Env }>): void {
  // These routes trust gateway-stamped tenant and role headers. Verify the internal
  // signature here as well as at the router so direct Worker access cannot forge them.
  app.use("/spaces/:spaceId/apps/*", requireInternalHmac(c => c.env.PLATFORM_SECRET ?? ""));
  // The Space owner signs in as a product user. Their settings saves need the role they hold in this Space,
  // looked up here, after the signature check. Anyone who is not its owner or admin keeps the product role.
  for (const path of ["/spaces/:spaceId/apps/:appId/api/settings", "/spaces/:spaceId/apps/:appId/api/assistant-voice"]) {
    app.use(path, async (c, next) => {
      const userId = c.req.header("x-naelao-user-id"), tenantId = c.req.header("x-naelao-tenant-id");
      if (c.req.header("x-naelao-role") === "product_end_user" && userId && tenantId) {
        const role = await resolveEndUserSpaceRole(c.env.PLATFORM_DB, c.req.param("spaceId") ?? "", userId, tenantId);
        if (role === "owner" || role === "admin") {
          const headers = new Headers(c.req.raw.headers);
          headers.set("x-naelao-role", role);
          c.req.raw = new Request(c.req.raw, { headers });
        }
      }
      await next();
    });
  }
  app.use("/spaces/:spaceId/projects/:projectId/apps/*", requireInternalHmac(c => c.env.PLATFORM_SECRET ?? ""));
  app.use("/spaces/:spaceId/projects/:projectId/extensions/:installationId/canvases/*", requireInternalHmac(c => c.env.PLATFORM_SECRET ?? ""));
  const forward = async (c: Context<{ Bindings: Env }>, path: string, method = c.req.method, bodyOverride?: ArrayBuffer) => {
    const tenantId = c.req.header("x-naelao-tenant-id");
    if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
    const { spaceId, appId } = c.req.param();
    if (!spaceId || !appId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "bad_request", message: "Invalid gadget identity" }, 400);
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active' AND o.status = 'active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found", message: "Space or app not found" }, 404);
    const role = c.req.header("x-naelao-role") ?? "viewer";
    if (!["owner", "admin"].includes(role)) {
      const userId = c.req.header("x-naelao-user-id");
      if (!userId) return c.json({ error_code: "forbidden", message: "Space membership required" }, 403);
      const member = await c.env.PLATFORM_DB.prepare(
        "SELECT 1 FROM space_members WHERE space_id = ? AND tenant_id = ? AND end_user_id = ? AND suspended_at IS NULL"
      ).bind(spaceId, tenantId, userId).first();
      if (!member) return c.json({ error_code: "forbidden", message: "Space membership required" }, 403);
    }
    if (method === "POST" && path.startsWith("/business-actions/") && !["owner", "admin"].includes(role))
      return c.json({ error_code: "business_action_forbidden" }, 403);
    const runtime = await sharedExtensionRuntimeError(c.env, tenantId, spaceId, appId);
    if (runtime.error) return c.json({ error_code: runtime.error }, 503);
    const id = gadgetActorId(c.env.MICRO_APP_DO, { scope: "SPACE_WIDE", spaceId, appId });
    let requestBody: ArrayBuffer | Uint8Array | undefined;
    if (method === "POST") {
      try { requestBody = bodyOverride ?? (await readBoundedRequestBytes(c.req.raw, MAX_GADGET_REQUEST_BYTES)).buffer as ArrayBuffer; }
      catch { return c.json({ error_code: "payload_too_large" }, 413); }
      if (requestBody.byteLength > MAX_GADGET_REQUEST_BYTES) return c.json({ error_code: "payload_too_large" }, 413);
    }
    if (method === "POST" && path === "/mcp" && !["owner", "admin"].includes(role) && requestBody?.byteLength) {
      let rpc: { method?: unknown; params?: { name?: unknown } };
      try { rpc = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(requestBody)) as typeof rpc; }
      catch { return c.json({ error_code: "invalid_mcp_request" }, 400); }
      const methodName = typeof rpc.method === "string" ? rpc.method : "";
      if (methodName === "tools/call") {
        const toolName = typeof rpc.params?.name === "string" ? rpc.params.name : "";
        const readOnlyTool = toolName.endsWith("_list") || toolName.endsWith("_get");
        if (!readOnlyTool) return c.json({ error_code: "gadget_write_forbidden" }, 403);
      } else if (!new Set(["initialize", "tools/list", "ping"]).has(methodName)) {
        return c.json({ error_code: "gadget_write_forbidden" }, 403);
      }
    }
    const forwardedHeaders = new Headers(c.req.raw.headers);
    forwardedHeaders.delete("x-naelao-active-installation-id");
    forwardedHeaders.delete("x-naelao-active-release-version");
    if (runtime.managed) {
      if (!runtime.installationId || !runtime.releaseVersion) return c.json({ error_code: "space_extension_runtime_unavailable" }, 503);
      forwardedHeaders.set("x-naelao-active-installation-id", runtime.installationId);
      forwardedHeaders.set("x-naelao-active-release-version", runtime.releaseVersion);
    }
    const request = new Request(`http://micro-app${path}`, { method, headers: forwardedHeaders, ...(requestBody ? { body: requestBody } : {}) });
    let workId: string | undefined;
    if (runtime.managed) {
      if (!runtime.installationId) return c.json({ error_code: "space_extension_runtime_unavailable" }, 503);
      workId = crypto.randomUUID();
      const admitted = await extensionRuntimeWork(c.env, { action: "acquire", tenantId, spaceId, projectId: null,
        installationId: runtime.installationId, workId, workKind: "gadget" });
      if (admitted.acquired !== true) return c.json({ error_code: admitted.errorCode ?? "extension_installation_inactive" }, 409);
    }
    const release = () => workId && runtime.installationId
      ? extensionRuntimeWork(c.env, { action: "release", tenantId, spaceId, projectId: null,
        installationId: runtime.installationId, workId, workKind: "gadget" }) : Promise.resolve();
    try { return await releaseRuntimeWorkAfterResponse(await traced(c.env.MICRO_APP_DO.get(id)).fetch(await resignForwardedRequest(request, c.env.PLATFORM_SECRET)), release); }
    catch (error) { await release(); throw error; }
  };
  const forwardSettings = async (c: Context<{ Bindings: Env }>) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const { spaceId = "", appId = "" } = c.req.param();
    const role = c.req.header("x-naelao-role") ?? "viewer";
    if (!tenantId || !spaceId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "bad_request" }, 400);
    if (c.req.method === "PATCH" && role !== "owner" && role !== "admin") return c.json({ error_code: "forbidden" }, 403);
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    if (role !== "owner" && role !== "admin") {
      const userId = c.req.header("x-naelao-user-id");
      if (!userId) return c.json({ error_code: "forbidden" }, 403);
      const member = await c.env.PLATFORM_DB.prepare("SELECT 1 FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL").bind(spaceId, tenantId, userId).first();
      if (!member) return c.json({ error_code: "forbidden" }, 403);
    }
    const runtime = await sharedExtensionRuntimeError(c.env, tenantId, spaceId, appId);
    if (runtime.error) return c.json({ error_code: runtime.error }, 503);
    let body: ArrayBuffer | undefined;
    if (c.req.method === "PATCH") {
      try { body = (await readBoundedRequestBytes(c.req.raw, 64 * 1024)).buffer as ArrayBuffer; }
      catch { return c.json({ error_code: "payload_too_large" }, 413); }
    }
    const id = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const query = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, app_id: appId });
    const request = new Request(`http://space-do/extension-settings?${query}`, {
      method: c.req.method,
      headers: c.req.raw.headers,
      ...(body ? { body } : {}),
    });
    return traced(c.env.SPACE_DO.get(id)).fetch(await resignForwardedRequest(request, c.env.PLATFORM_SECRET));
  };
  const forwardAssistantVoice = async (c: Context<{ Bindings: Env }>) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const { spaceId = "", appId = "" } = c.req.param();
    const role = c.req.header("x-naelao-role") ?? "viewer";
    if (!tenantId || !spaceId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "bad_request" }, 400);
    if (c.req.method === "PATCH" && role !== "owner" && role !== "admin") return c.json({ error_code: "forbidden" }, 403);
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    if (role !== "owner" && role !== "admin") {
      const userId = c.req.header("x-naelao-user-id");
      if (!userId) return c.json({ error_code: "forbidden" }, 403);
      const member = await c.env.PLATFORM_DB.prepare("SELECT 1 FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL").bind(spaceId, tenantId, userId).first();
      if (!member) return c.json({ error_code: "forbidden" }, 403);
    }
    const runtime = await sharedExtensionRuntimeError(c.env, tenantId, spaceId, appId);
    if (runtime.error) return c.json({ error_code: runtime.error }, 503);
    let body: ArrayBuffer | undefined;
    if (c.req.method === "PATCH") {
      try { body = (await readBoundedRequestBytes(c.req.raw, 8 * 1024)).buffer as ArrayBuffer; }
      catch { return c.json({ error_code: "payload_too_large" }, 413); }
    }
    const id = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const query = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, app_id: appId });
    return traced(c.env.SPACE_DO.get(id)).fetch(await resignForwardedRequest(new Request(`http://space-do/extension-assistant-voice?${query}`, {
      method: c.req.method, headers: c.req.raw.headers, ...(body ? { body } : {}),
    }), c.env.PLATFORM_SECRET));
  };
  const forwardPhoneDashboard = async (c: Context<{ Bindings: Env }>) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "", userId = c.req.header("x-naelao-user-id") ?? "";
    const { spaceId = "", appId = "" } = c.req.param();
    const role = c.req.header("x-naelao-role") ?? "viewer";
    if (c.req.method !== "GET" && c.req.method !== "POST") return c.json({ error_code: "method_not_allowed" }, 405);
    if (!tenantId || !userId || !spaceId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "bad_request" }, 400);
    if (role !== "owner" && role !== "admin") return c.json({ error_code: "forbidden" }, 403);
    let requestedCallSid: string | null = null;
    if (c.req.method === "POST") {
      let body: { call_sid?: unknown; confirm?: unknown };
      try {
        const bytes = await readBoundedRequestBytes(c.req.raw, 8 * 1024);
        body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)) as typeof body;
      } catch { return c.json({ error_code: "bad_request" }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)
        || Object.keys(body).some(key => !["call_sid", "confirm"].includes(key))
        || body.confirm !== true || typeof body.call_sid !== "string" || !/^CA[a-fA-F0-9]{32}$/.test(body.call_sid))
        return c.json({ error_code: "bad_request" }, 400);
      requestedCallSid = body.call_sid;
    }
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    const runtime = await sharedExtensionRuntimeError(c.env, tenantId, spaceId, appId);
    if (runtime.error) return c.json({ error_code: runtime.error }, 503);
    if (!runtime.managed || runtime.phoneChannel !== true || runtime.phoneDashboardAllowed !== true
      || !runtime.installationId || !runtime.extensionId || !runtime.releaseVersion
      || !runtime.publisherId || !runtime.publisherKeyId) return c.json({ error_code: "phone_dashboard_not_declared" }, 404);
    if (!c.env.SPACE_DO || !c.env.AGENTS_WORKER) return c.json({ error_code: "phone_dashboard_unavailable" }, 503);

    try {
      const phoneStatus = await traced(c.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request(
        `http://agents/spaces/${encodeURIComponent(spaceId)}/assistant-communications?action=phone-status`,
        { headers: { "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": role,
          "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) } }
      ), c.env.PLATFORM_SECRET));
      if (!phoneStatus.ok) return c.json({ error_code: phoneStatus.status === 403 ? "phone_dashboard_forbidden" : "phone_dashboard_data_unavailable" }, phoneStatus.status === 403 ? 403 : 503);
      const status = await readBoundedResponseJson<{
        extension_lines?: Array<{ id?: unknown; provider?: unknown; phone_number?: unknown; installation_id?: unknown; status?: unknown; handler_status?: unknown; speech_input_allowed?: unknown }>;
        recent_telnyx_extension_calls?: Array<{ binding_id?: unknown; installation_id?: unknown; handler_sha256?: unknown;
          state?: unknown; turn_count?: unknown; started_at?: unknown; duration_seconds?: unknown; caller_hint?: unknown;
          cost_report?: { status?: unknown; provider_cost_micros?: unknown; currency?: unknown; leg_count?: unknown } }>;
        recent_twilio_extension_calls?: Array<{ call_sid?: unknown; binding_id?: unknown; installation_id?: unknown; handler_sha256?: unknown;
          state?: unknown; started_at?: unknown; duration_seconds?: unknown; caller_hint?: unknown;
          cost_report?: { status?: unknown; provider_cost_micros?: unknown; currency?: unknown; provenance?: unknown } }>;
      }>(phoneStatus, 512 * 1024);
      const lines = (Array.isArray(status.extension_lines) ? status.extension_lines : [])
        .filter(line => line.installation_id === runtime.installationId && typeof line.id === "string"
          && (line.provider === "telnyx" || line.provider === "twilio") && typeof line.status === "string")
        .slice(0, 25);
      const bindingIds = new Set(lines.map(line => line.id as string));
      const twilioBindingIds = new Set(lines.filter(line => line.provider === "twilio").map(line => line.id as string));
      const recentCalls = (Array.isArray(status.recent_telnyx_extension_calls) ? status.recent_telnyx_extension_calls : [])
        .filter(call => typeof call.binding_id === "string" && bindingIds.has(call.binding_id)
          && call.installation_id === runtime.installationId && typeof call.handler_sha256 === "string" && /^[a-f0-9]{64}$/.test(call.handler_sha256))
        .slice(0, 50).map(call => {
          const report = call.cost_report;
          const cost = report?.status === "reported" && Number.isSafeInteger(report.provider_cost_micros)
            && typeof report.currency === "string" && /^[A-Z]{3}$/.test(report.currency)
            ? { status: "reported" as const, provider_cost_micros: report.provider_cost_micros, currency: report.currency,
                leg_count: Number.isSafeInteger(report.leg_count) ? report.leg_count : null }
            : { status: report?.status === "unavailable" ? "unavailable" as const : "not_linked" as const,
                provider_cost_micros: null, currency: null, leg_count: null };
          return { binding_id: call.binding_id as string, handler_sha256: call.handler_sha256,
            state: typeof call.state === "string" ? call.state.slice(0, 32) : "unknown",
            turn_count: Number.isSafeInteger(call.turn_count) ? call.turn_count : 0,
            started_at: Number.isSafeInteger(call.started_at) ? call.started_at : null,
            duration_seconds: Number.isSafeInteger(call.duration_seconds) ? call.duration_seconds : null,
            caller_hint: typeof call.caller_hint === "string" && /^•••• \d{4}$/.test(call.caller_hint) ? call.caller_hint : null,
            cost_report: cost };
        });
      const recentTwilioCalls = (Array.isArray(status.recent_twilio_extension_calls) ? status.recent_twilio_extension_calls : [])
        .filter(call => typeof call.binding_id === "string" && twilioBindingIds.has(call.binding_id)
          && call.installation_id === runtime.installationId && typeof call.handler_sha256 === "string" && /^[a-f0-9]{64}$/.test(call.handler_sha256))
        .slice(0, 50).map(call => ({ call_sid: typeof call.call_sid === "string" && /^CA[a-fA-F0-9]{32}$/.test(call.call_sid) ? call.call_sid : null,
          binding_id: call.binding_id as string, installation_id: call.installation_id as string, handler_sha256: call.handler_sha256,
          state: typeof call.state === "string" && ["received", "in-progress", "answered", "completed", "busy", "failed", "no-answer", "canceled"].includes(call.state)
            ? call.state : "unknown",
          started_at: Number.isSafeInteger(call.started_at) ? call.started_at : null,
          duration_seconds: Number.isSafeInteger(call.duration_seconds) ? call.duration_seconds : null,
          caller_hint: typeof call.caller_hint === "string" && /^•••• \d{4}$/.test(call.caller_hint) ? call.caller_hint : null,
          cost_report: call.cost_report?.status === "reported" && Number.isSafeInteger(call.cost_report.provider_cost_micros)
            && typeof call.cost_report.currency === "string" && /^[A-Z]{3}$/.test(call.cost_report.currency)
            ? { status: "reported" as const, provider_cost_micros: call.cost_report.provider_cost_micros,
                currency: call.cost_report.currency, provenance: "provider_api_observed" as const }
            : { status: "unknown" as const, provider_cost_micros: null, currency: null, provenance: null } }));
      if (requestedCallSid) {
        const call = recentTwilioCalls.find(item => item.call_sid === requestedCallSid
          && item.installation_id === runtime.installationId && item.binding_id && item.handler_sha256);
        if (!call || call.call_sid === null || typeof call.handler_sha256 !== "string") return c.json({ error_code: "phone_call_not_found" }, 404);
        const costResponse = await traced(c.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request(
          `http://agents/spaces/${encodeURIComponent(spaceId)}/assistant-communications?action=phone-twilio-cost`,
          { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
              "x-naelao-user-id": userId, "x-naelao-role": role,
              "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
            body: JSON.stringify({ id: call.call_sid, binding_id: call.binding_id, extension_call: true, confirm: true,
              extension_installation_id: runtime.installationId, handler_sha256: call.handler_sha256 }) }
        ), c.env.PLATFORM_SECRET));
        if (!costResponse.ok) return c.json({ error_code: costResponse.status === 403 ? "phone_dashboard_forbidden" : "phone_cost_unavailable" },
          costResponse.status === 403 ? 403 : 503);
        const cost = await readBoundedResponseJson<{ status?: unknown; amount?: unknown; currency?: unknown; provenance?: unknown }>(costResponse, 8 * 1024);
        if (cost.status === "observed" && typeof cost.amount === "string" && /^[0-9]{1,12}(?:\.[0-9]{1,12})?$/.test(cost.amount)
          && typeof cost.currency === "string" && /^[A-Z]{3}$/.test(cost.currency)) {
          return new Response(JSON.stringify({ status: "observed", amount: cost.amount, currency: cost.currency,
            provenance: "provider_api_observed" }), { headers: { "content-type": "application/json; charset=UTF-8", "cache-control": "private, no-store" } });
        }
        if (cost.status === "pending") return new Response(JSON.stringify({ status: "pending" }),
          { headers: { "content-type": "application/json; charset=UTF-8", "cache-control": "private, no-store" } });
        return c.json({ error_code: "phone_cost_unavailable" }, 503);
      }
      const safeLines = lines.map(line => ({ binding_id: line.id as string, provider: line.provider, status: line.status,
        handler_status: typeof line.handler_status === "string" ? line.handler_status : "unassigned",
        speech_input_allowed: line.provider === "twilio" && line.speech_input_allowed === true,
        number_hint: typeof line.phone_number === "string" && line.phone_number.length >= 4 ? `•••• ${line.phone_number.slice(-4)}` : null }));
      return new Response(JSON.stringify({ installation_status: safeLines.some(line => line.handler_status === "active") ? "assigned" : "not_assigned",
        signed_release: { extension_id: runtime.extensionId, version: runtime.releaseVersion, publisher_id: runtime.publisherId,
          publisher_key_id: runtime.publisherKeyId, publisher_key_status: "active" },
        lines: safeLines, recent_telnyx_calls: recentCalls,
        recent_twilio_calls: recentTwilioCalls.map(call => ({ call_sid: call.call_sid, binding_id: call.binding_id, handler_sha256: call.handler_sha256,
          state: call.state, started_at: call.started_at, duration_seconds: call.duration_seconds,
          caller_hint: call.caller_hint, cost_report: call.cost_report })),
        cost_disclosure: "Provider call costs appear only after an owner confirms a carrier API read. These are provider API observations, not invoices or customer charges; missing or pending prices remain unknown. Twilio Calls API price covers call connectivity and may exclude other call-related features." }),
        { headers: { "content-type": "application/json; charset=UTF-8", "cache-control": "private, no-store" } });
    } catch { return c.json({ error_code: "phone_dashboard_data_unavailable" }, 503); }
  };
  const forwardPhoneSimulation = async (c: Context<{ Bindings: Env }>) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "", userId = c.req.header("x-naelao-user-id") ?? "";
    const { spaceId = "", appId = "" } = c.req.param();
    const role = c.req.header("x-naelao-role") ?? "viewer";
    if (c.req.method !== "POST") return c.json({ error_code: "method_not_allowed" }, 405);
    if (!tenantId || !userId || !spaceId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "bad_request" }, 400);
    if (role !== "owner" && role !== "admin") return c.json({ error_code: "forbidden" }, 403);
    let body: { event_type?: unknown; digits?: unknown; input?: unknown; binding_id?: unknown; settings_source?: unknown };
    try {
      const bytes = await readBoundedRequestBytes(c.req.raw, 12 * 1024);
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)) as typeof body;
    } catch { return c.json({ error_code: "bad_request" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).some(key => !["event_type", "digits", "input", "binding_id", "settings_source"].includes(key))
      || (body.binding_id !== undefined && (typeof body.binding_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.binding_id)))
      || (body.settings_source !== undefined && body.settings_source !== "active" && body.settings_source !== "draft")
      || (body.event_type !== "call.received" && body.event_type !== "call.digits" && body.event_type !== "call.speech")
      || (body.event_type === "call.received" && (body.digits !== undefined || body.input !== undefined))
      || (body.event_type === "call.digits" && (typeof body.digits !== "string" || !/^[0-9]{1,8}$/.test(body.digits) || body.input !== undefined))
      || (body.event_type === "call.speech" && (typeof body.input !== "string" || !body.input.trim()
        || new TextEncoder().encode(body.input).byteLength > 2_000 || body.input.includes("\0") || body.digits !== undefined)))
      return c.json({ error_code: "phone_simulation_input_invalid" }, 400);
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    const runtime = await sharedExtensionRuntimeError(c.env, tenantId, spaceId, appId);
    if (runtime.error) return c.json({ error_code: runtime.error }, 503);
    if (!c.env.SPACE_DO || !c.env.AGENTS_WORKER) return c.json({ error_code: "phone_simulation_unavailable" }, 503);
    try {
      const actor = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
      const query = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, app_id: appId });
      const runtimeResponse = await traced(c.env.SPACE_DO.get(actor)).fetch(await upgradeInternalRequest(new Request(`http://space-do/space-shared-extension-runtime?${query}`), c.env.PLATFORM_SECRET));
      if (!runtimeResponse.ok) return c.json({ error_code: "phone_simulation_unavailable" }, 503);
      const runtime = await readBoundedResponseJson<{ managed?: unknown; active?: unknown; releaseValid?: unknown;
        installationId?: unknown; phoneChannel?: unknown; phoneDashboardAllowed?: unknown; phoneSimulationAllowed?: unknown }>(runtimeResponse, 16 * 1024);
      if (runtime.managed !== true || runtime.active !== true || runtime.releaseValid !== true
        || runtime.phoneChannel !== true || runtime.phoneDashboardAllowed !== true || runtime.phoneSimulationAllowed !== true
        || typeof runtime.installationId !== "string") return c.json({ error_code: "phone_simulation_not_declared" }, 404);
      const headers = { "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": role,
        "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) };
      const phoneStatus = await traced(c.env.AGENTS_WORKER).fetch(await upgradeInternalRequest(new Request(
        `http://agents/spaces/${encodeURIComponent(spaceId)}/assistant-communications?action=phone-status`, { headers }), c.env.PLATFORM_SECRET));
      if (!phoneStatus.ok) return c.json({ error_code: phoneStatus.status === 403 ? "phone_simulation_forbidden" : "phone_simulation_data_unavailable" }, phoneStatus.status === 403 ? 403 : 503);
      const status = await readBoundedResponseJson<{ extension_lines?: Array<{ id?: unknown; provider?: unknown; installation_id?: unknown; status?: unknown; handler_status?: unknown; speech_input_allowed?: unknown }> }>(phoneStatus, 512 * 1024);
      const matchingLines = (Array.isArray(status.extension_lines) ? status.extension_lines : [])
        .filter(line => line.installation_id === runtime.installationId && typeof line.id === "string"
          && (line.provider === "telnyx" || line.provider === "twilio") && line.status === "active" && line.handler_status === "active");
      const selectedLines = typeof body.binding_id === "string"
        ? matchingLines.filter(line => line.id === body.binding_id)
        : matchingLines;
      if (selectedLines.length !== 1) return c.json({ error_code: selectedLines.length ? "phone_simulation_line_ambiguous" : "phone_simulation_line_unavailable" }, 409);
      const selectedLine = selectedLines[0]!;
      if (body.event_type === "call.speech" && selectedLine.provider !== "twilio") return c.json({ error_code: "phone_simulation_speech_unsupported_for_provider" }, 409);
      if (body.event_type === "call.speech" && selectedLine.speech_input_allowed !== true) return c.json({ error_code: "phone_simulation_speech_disabled" }, 409);
      const simulation = await traced(c.env.AGENTS_WORKER).fetch(await upgradeInternalRequest(new Request(
        `http://agents/spaces/${encodeURIComponent(spaceId)}/assistant-communications?action=phone-handler-test`,
        { method: "POST", headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ action: "phone-handler-test", binding_id: selectedLine.id, event_type: body.event_type,
            ...(body.settings_source === "draft" ? { settings_source: "draft" } : {}),
            ...(body.event_type === "call.speech" ? { input: (body.input as string).trim() } : {}),
            ...(body.event_type === "call.digits" ? { digits: body.digits } : {}) }) }
      ), c.env.PLATFORM_SECRET));
      if (!simulation.ok) return c.json({ error_code: simulation.status === 403 ? "phone_simulation_forbidden" : "phone_simulation_failed" }, simulation.status === 403 ? 403 : 409);
      const result = await readBoundedResponseJson<{ simulation?: unknown; settings_source?: unknown; response?: unknown }>(simulation, 32 * 1024);
      if (result.simulation !== true || !result.response) return c.json({ error_code: "phone_simulation_response_invalid" }, 503);
      return new Response(JSON.stringify({ simulation: true, event_type: body.event_type, settings_source: result.settings_source === "draft" ? "draft" : "active",
        selected_line: { binding_id: selectedLine.id, provider: selectedLine.provider }, response: result.response,
        disclosure: result.settings_source === "draft" ? "Synthetic local handler run using the owner-reviewed settings draft; no carrier request or call session was created."
          : "Synthetic local handler run using published installation settings; no carrier request or call session was created." }),
        { headers: { "content-type": "application/json; charset=UTF-8", "cache-control": "private, no-store" } });
    } catch { return c.json({ error_code: "phone_simulation_unavailable" }, 503); }
  };
  const forwardTemplateSetup = async (c: Context<{ Bindings: Env }>) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const { spaceId = "", appId = "" } = c.req.param();
    const role = c.req.header("x-naelao-role") ?? "viewer";
    const incoming = new URL(c.req.url);
    const blueprintId = incoming.searchParams.get("blueprint_id") ?? "", projectId = incoming.searchParams.get("project_id") ?? "";
    if (!tenantId || !spaceId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)
      || !/^[A-Za-z0-9._:-]{1,160}$/.test(blueprintId) || !/^[a-z][a-z0-9_-]{0,63}$/.test(projectId))
      return c.json({ error_code: "bad_request" }, 400);
    if (c.req.method === "PATCH" && role !== "owner" && role !== "admin") return c.json({ error_code: "forbidden" }, 403);
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    if (role !== "owner" && role !== "admin") {
      const userId = c.req.header("x-naelao-user-id");
      if (!userId) return c.json({ error_code: "forbidden" }, 403);
      const member = await c.env.PLATFORM_DB.prepare("SELECT 1 FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL").bind(spaceId, tenantId, userId).first();
      if (!member) return c.json({ error_code: "forbidden" }, 403);
    }
    const runtime = await sharedExtensionRuntimeError(c.env, tenantId, spaceId, appId);
    if (runtime.error) return c.json({ error_code: runtime.error }, 503);
    let body: ArrayBuffer | undefined;
    if (c.req.method === "PATCH") {
      try { body = (await readBoundedRequestBytes(c.req.raw, 64 * 1024)).buffer as ArrayBuffer; }
      catch { return c.json({ error_code: "payload_too_large" }, 413); }
    }
    const id = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const query = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, app_id: appId, blueprint_id: blueprintId, project_id: projectId });
    return traced(c.env.SPACE_DO.get(id)).fetch(await resignForwardedRequest(new Request(`http://space-do/extension-template-setup?${query}`, {
      method: c.req.method, headers: c.req.raw.headers, ...(body ? { body } : {}),
    }), c.env.PLATFORM_SECRET));
  };
  app.post("/spaces/:spaceId/apps/:appId/mcp", c => forward(c, "/mcp"));
  app.get("/spaces/:spaceId/apps/:appId/business-actions", c => forward(c, "/business-actions", "GET"));
  app.post("/spaces/:spaceId/apps/:appId/business-actions/:actionId", c => forward(c, `/business-actions/${encodeURIComponent(c.req.param("actionId") ?? "")}`, "POST"));
  app.get("/spaces/:spaceId/apps/:appId/action-audit", c => {
    if (!["owner", "admin"].includes(c.req.header("x-naelao-role") ?? "")) return c.json({ error_code: "forbidden" }, 403);
    return forward(c, `/api/actions/audit${new URL(c.req.url).search}`, "GET");
  });
  app.get("/spaces/:spaceId/apps/:appId/app", c => forward(c, "/app", "GET"));
  app.get("/spaces/:spaceId/apps/:appId/api/data", c => forward(c, `/api/data${new URL(c.req.url).search}`, "GET"));
  app.get("/spaces/:spaceId/apps/:appId/api/storage", c => forward(c, "/api/storage", "GET"));
  app.get("/spaces/:spaceId/apps/:appId/api/settings", forwardSettings);
  app.patch("/spaces/:spaceId/apps/:appId/api/settings", forwardSettings);
  app.get("/spaces/:spaceId/apps/:appId/api/assistant-voice", forwardAssistantVoice);
  app.patch("/spaces/:spaceId/apps/:appId/api/assistant-voice", forwardAssistantVoice);
  app.get("/spaces/:spaceId/apps/:appId/api/phone-dashboard", forwardPhoneDashboard);
  app.post("/spaces/:spaceId/apps/:appId/api/phone-dashboard", forwardPhoneDashboard);
  app.post("/spaces/:spaceId/apps/:appId/api/phone-simulate", forwardPhoneSimulation);
  app.get("/spaces/:spaceId/apps/:appId/api/template-setup", forwardTemplateSetup);
  app.patch("/spaces/:spaceId/apps/:appId/api/template-setup", forwardTemplateSetup);
  app.post("/spaces/:spaceId/apps/:appId/api/data", c => forward(c, "/api/data"));
  app.delete("/spaces/:spaceId/apps/:appId/api/data", c => forward(c, `/api/data${new URL(c.req.url).search}`, "DELETE"));
  app.post("/spaces/:spaceId/apps/:appId/initialize", async c => {
    if (!["owner", "admin"].includes(c.req.header("x-naelao-role") ?? "")) return c.json({ error_code: "forbidden", message: "Space administrator required" }, 403);
    let bytes: Uint8Array;
    try { bytes = await readBoundedRequestBytes(c.req.raw, MAX_GADGET_REQUEST_BYTES); }
    catch { return c.json({ error_code: "payload_too_large" }, 413); }
    let body: { appId?: unknown; scope?: unknown; gadgetTier?: unknown };
    try { body = JSON.parse(new TextDecoder().decode(bytes)) as typeof body; }
    catch { return c.json({ error_code: "bad_request", message: "Invalid initialization payload" }, 400); }
    if (body.appId !== c.req.param("appId") || body.scope !== "SPACE_SHARED" || body.gadgetTier !== 3) {
      return c.json({ error_code: "bad_request", message: "Only the named SPACE_SHARED tier-3 gadget can be installed on this route" }, 400);
    }
    return forward(c, "/initialize", "POST", bytes.buffer as ArrayBuffer);
  });

  const projectAccess = async (c: Context<{ Bindings: Env }>, write: boolean): Promise<Response | null> => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "", role = c.req.header("x-naelao-role") ?? "viewer";
    const { spaceId = "", projectId = "" } = c.req.param();
    const userId = c.req.header("x-naelao-user-id") ?? "";
    if (!tenantId || !spaceId || !projectId || !/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) return c.json({ error_code: "bad_request" }, 400);
    if (write && !["owner", "admin"].includes(role)) return c.json({ error_code: "forbidden", message: "Space administrator required" }, 403);
    if (role !== "owner" && role !== "admin") {
      if (!userId) return c.json({ error_code: "forbidden", message: "Project membership required" }, 403);
      const member = await c.env.PLATFORM_DB.prepare("SELECT 1 FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL").bind(spaceId, tenantId, userId).first();
      if (!member) return c.json({ error_code: "forbidden", message: "Space membership required" }, 403);
    }
    const owned = await c.env.PLATFORM_DB.prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id=s.tenant_id
      WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    const id = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const viewer = ["owner", "admin"].includes(role) ? "space_manager=1" : `viewer_id=${encodeURIComponent(userId)}`;
    const project = await traced(c.env.SPACE_DO.get(id)).fetch(new Request(`http://space-do/projects/${encodeURIComponent(projectId)}?${viewer}`));
    if (!project.ok) return c.json({ error_code: project.status === 404 ? "not_found" : "forbidden" }, project.status === 404 ? 404 : 403);
    return null;
  };
  const forwardProject = async (c: Context<{ Bindings: Env }>, path: string, method = c.req.method, override?: ArrayBuffer, memberWrite = false,
    requireManaged = false, expectedInstallationId?: string) => {
    const blocked = await projectAccess(c, method !== "GET" && !memberWrite);
    if (blocked) return blocked;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const { spaceId = "", projectId = "", appId = "" } = c.req.param();
    if (!appId || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "bad_request" }, 400);
    const spaceDoId = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const runtime = await traced(c.env.SPACE_DO.get(spaceDoId)).fetch(await upgradeInternalRequest(new Request(`http://space-do/project-extension-runtime?${new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId, app_id: appId })}`), c.env.PLATFORM_SECRET));
    if (!runtime.ok) return c.json({ error_code: "extension_runtime_status_unavailable" }, 503);
    const runtimeState = await runtime.json<{ managed?: boolean; active?: boolean; releaseValid?: boolean; publisherKeyId?: string; installationId?: string; releaseVersion?: string }>()
      .catch((): { managed?: boolean; active?: boolean; releaseValid?: boolean; publisherKeyId?: string; installationId?: string; releaseVersion?: string } => ({}));
    if (requireManaged && runtimeState.managed !== true) return c.json({ error_code: "project_extension_unmanaged" }, 404);
    if (runtimeState.managed && !runtimeState.active) return c.json({ error_code: "project_extension_inactive" }, 404);
    if (runtimeState.managed && !runtimeState.releaseValid) return c.json({ error_code: "project_extension_release_invalid" }, 503);
    if (runtimeState.managed && runtimeState.publisherKeyId) {
      const trustedPublisher = await c.env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys
        WHERE tenant_id=? AND space_id=? AND key_id=? AND status='active'`).bind(tenantId, spaceId, runtimeState.publisherKeyId).first();
      if (!trustedPublisher) return c.json({ error_code: "project_extension_publisher_revoked" }, 503);
    }
    if (runtimeState.managed && !runtimeState.installationId) return c.json({ error_code: "extension_runtime_status_unavailable" }, 503);
    if (expectedInstallationId && runtimeState.installationId !== expectedInstallationId)
      return c.json({ error_code: "project_extension_installation_changed" }, 409);
    if (path === "/initialize" && runtimeState.managed) return c.json({ error_code: "project_extension_install_route_required" }, 409);
    const id = gadgetActorId(c.env.MICRO_APP_DO, { scope: "PROJECT_BOUND", spaceId, projectId, appId });
    let requestBody: ArrayBuffer | Uint8Array | undefined;
    if (method === "POST") {
      try { requestBody = override ?? (await readBoundedRequestBytes(c.req.raw, MAX_GADGET_REQUEST_BYTES)).buffer as ArrayBuffer; }
      catch { return c.json({ error_code: "payload_too_large" }, 413); }
      if (requestBody.byteLength > MAX_GADGET_REQUEST_BYTES) return c.json({ error_code: "payload_too_large" }, 413);
    }
    const forwardedHeaders = new Headers(c.req.raw.headers);
    forwardedHeaders.delete("x-naelao-active-installation-id");
    forwardedHeaders.delete("x-naelao-active-release-version");
    if (runtimeState.managed) {
      if (!runtimeState.installationId || !runtimeState.releaseVersion) return c.json({ error_code: "extension_runtime_status_unavailable" }, 503);
      forwardedHeaders.set("x-naelao-active-installation-id", runtimeState.installationId);
      forwardedHeaders.set("x-naelao-active-release-version", runtimeState.releaseVersion);
    }
    const request = new Request(`http://micro-app${path}`, { method, headers: forwardedHeaders, ...(requestBody ? { body: requestBody } : {}) });
    let workId: string | undefined;
    if (runtimeState.managed) {
      workId = crypto.randomUUID();
      const admitted = await extensionRuntimeWork(c.env, { action: "acquire", tenantId, spaceId, projectId,
        installationId: runtimeState.installationId!, workId, workKind: "gadget" });
      if (admitted.acquired !== true) return c.json({ error_code: admitted.errorCode ?? "extension_installation_inactive" }, 409);
    }
    const release = () => workId && runtimeState.installationId
      ? extensionRuntimeWork(c.env, { action: "release", tenantId, spaceId, projectId,
        installationId: runtimeState.installationId, workId, workKind: "gadget" }) : Promise.resolve();
    try { return await releaseRuntimeWorkAfterResponse(await traced(c.env.MICRO_APP_DO.get(id)).fetch(await resignForwardedRequest(request, c.env.PLATFORM_SECRET)), release); }
    catch (error) { await release(); throw error; }
  };
  app.post("/spaces/:spaceId/projects/:projectId/apps/:appId/initialize", async c => {
    const blocked = await projectAccess(c, true);
    if (blocked) return blocked;
    let bytes: Uint8Array;
    try { bytes = await readBoundedRequestBytes(c.req.raw, MAX_GADGET_REQUEST_BYTES); }
    catch { return c.json({ error_code: "payload_too_large" }, 413); }
    let body: { appId?: unknown; scope?: unknown; gadgetTier?: unknown };
    try { body = JSON.parse(new TextDecoder().decode(bytes)) as typeof body; } catch { return c.json({ error_code: "bad_request" }, 400); }
    if (body.appId !== c.req.param("appId") || body.scope !== "PROJECT_BOUND" || ![2, 3].includes(Number(body.gadgetTier))) return c.json({ error_code: "gadget_install_contract_invalid" }, 400);
    return forwardProject(c, "/initialize", "POST", bytes.buffer as ArrayBuffer);
  });
  app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/app", c => forwardProject(c, "/app"));
  app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/api/data", c => forwardProject(c, `/api/data${new URL(c.req.url).search}`));
  app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/api/storage", c => {
    if (!["owner", "admin"].includes(c.req.header("x-naelao-role") ?? "")) return c.json({ error_code: "forbidden" }, 403);
    const installationId = c.req.query("installation_id") ?? "";
    if (!/^[A-Za-z0-9._:-]{1,768}$/.test(installationId)) return c.json({ error_code: "installation_id_required" }, 400);
    return forwardProject(c, "/api/storage", "GET", undefined, false, true, installationId);
  });
  app.post("/spaces/:spaceId/projects/:projectId/apps/:appId/api/data", c => forwardProject(c, "/api/data"));
  app.delete("/spaces/:spaceId/projects/:projectId/apps/:appId/api/data", c => forwardProject(c, `/api/data${new URL(c.req.url).search}`, "DELETE"));
  app.post("/spaces/:spaceId/projects/:projectId/apps/:appId/mcp", c => forwardProject(c, "/mcp"));
  app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/business-actions", c => forwardProject(c, "/business-actions", "GET"));
  app.post("/spaces/:spaceId/projects/:projectId/apps/:appId/business-actions/:actionId", c => forwardProject(c,
    `/business-actions/${encodeURIComponent(c.req.param("actionId") ?? "")}`, "POST"));
  app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/collaboration", c => forwardProject(c, `/api/collaboration${new URL(c.req.url).search}`, "GET"));
  app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/action-audit", c => {
    if (!["owner", "admin"].includes(c.req.header("x-naelao-role") ?? "")) return c.json({ error_code: "forbidden", message: "Gadget action audit requires project administration" }, 403);
    return forwardProject(c, `/api/actions/audit${new URL(c.req.url).search}`, "GET");
  });
  app.post("/spaces/:spaceId/projects/:projectId/apps/:appId/collaboration", async c => {
    let body: { kind?: unknown; payload?: unknown };
    try { body = JSON.parse(await readBoundedRequestText(c.req.raw, 4_500)) as typeof body; } catch { return c.json({ error_code: "canvas_collaboration_event_invalid" }, 400); }
    if (!["cursor", "comment", "operation"].includes(String(body.kind))) return c.json({ error_code: "canvas_collaboration_event_invalid" }, 400);
    // All current project members may publish cursors, comments, and operation traces. This
    // endpoint never mutates Gadget tables or invokes a tool; those retain owner/admin policy.
    const bytes = new TextEncoder().encode(JSON.stringify(body)).byteLength;
    if (bytes > 4_500) return c.json({ error_code: "canvas_collaboration_payload_too_large" }, 413);
    return forwardProject(c, "/api/collaboration", "POST", new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer, true);
  });

  // Project canvases receive read-only access to only the Gadget tables explicitly named in
  // their signed extension release. Writes remain planner/worker operations with normal grants.
  /** Proves this screen of this installation was granted this table operation, and finds the table's store. */
  const canvasStore = async (c: Context<{ Bindings: Env }>, operation: string, table: string): Promise<Response | { appId: string; installationId: string; typeId?: string; sharedGrant?: { requirementId: string; revision: number; generation: number; manifestSha256: string; resourceSha256: string; providerInstallationId: string; providerGeneration: number } }> => {
    const write = operation === "insert" || operation === "update" || operation === "delete";
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const { spaceId = "", projectId = "", installationId = "", canvasId = "", gadgetId = "" } = c.req.param();
    const spaceDoId = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const spaceDo = c.env.SPACE_DO.get(spaceDoId);
    const installationUrl = new URL("http://space-do/workflow-installation");
    installationUrl.search = new URLSearchParams({ instance_id: installationId, tenant_id: tenantId, space_id: spaceId }).toString();
    const installedResponse = await traced(spaceDo).fetch(await signInternalRequest(new Request(installationUrl, { headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) } }), c.env.PLATFORM_SECRET));
    if (!installedResponse.ok) return c.json({ error_code: "extension_installation_unavailable" }, installedResponse.status === 404 ? 404 : 503);
    const installed = await installedResponse.json<{
      instance?: { instance_id?: string; tenant_id?: string; space_id?: string; project_id?: string | null; instance_key?: string | null; scope?: string; status?: string; generation?: number };
      manifest?: {
        id?: string;
        resourceRequirements?: Array<{ id: string; kind: string; scope: string; operations: Array<{ id: string }>;
          binding?: { from?: string; gadgetId?: string; typeId?: string; table?: string; fields?: string[]; actionIds?: string[] } }>;
        bundle?: { id?: string; primitives?: Array<{ id?: string; kind?: string;
          gadgetReads?: Array<{ gadgetId: string; tables: string[]; from?: string; events?: boolean; recordTypes?: ExtensionRecordTypeV1[]; askToChange?: string[] }>;
          gadgetWrites?: Array<{ gadgetId: string; tables: string[]; operations: string[] }> }> };
      };
      release?: { signatureValid?: boolean; dependenciesResolved?: boolean; publisher?: { keyId?: string; revoked?: boolean } } | null;
    }>();
    const instance = installed.instance, bundle = installed.manifest?.bundle;
    const canvas = bundle?.primitives?.find(part => part.id === canvasId && part.kind === "canvas");
    const declared = write
      ? canvas?.gadgetWrites?.find(grant => grant.gadgetId === gadgetId && grant.tables.includes(table) && grant.operations.includes(operation))
      : canvas?.gadgetReads?.find(grant => grant.gadgetId === gadgetId && grant.tables.includes(table));
    // Rows another add-on shares: read only, and only from the same Project.
    const from = !write ? (declared as { from?: string } | undefined)?.from : undefined;
    const gadgetExists = from ? true : bundle?.primitives?.some(part => part.id === gadgetId && part.kind === "gadget");
    if (!instance || instance.instance_id !== installationId || instance.tenant_id !== tenantId || instance.space_id !== spaceId
      || instance.project_id !== projectId || instance.scope !== "PROJECT_BOUND" || instance.status !== "active"
      || !installed.manifest?.id || installed.manifest.id !== bundle?.id || !canvas || !gadgetExists || !declared
      || installed.release?.signatureValid !== true || installed.release.dependenciesResolved !== true || installed.release.publisher?.revoked)
      return c.json({ error_code: installed.release?.dependenciesResolved === false ? "extension_dependency_unavailable" : write ? "canvas_gadget_write_not_granted" : "canvas_gadget_read_not_granted" }, 403);
    let source = { installationId, instanceKey: instance.instance_key }, typeId: string | undefined;
    if (from) {
      const foundCandidates = (await projectExtensions(c.env, tenantId, spaceId, projectId)).filter(item => item.extensionId === from
        && item.gadgets.some(gadget => gadget.id === gadgetId && gadget.shared?.includes(table)));
      let found = foundCandidates[0];
      if (!found) return c.json({ error_code: "extension_shared_source_disconnected", message: "This shared record source is no longer connected to this Project." }, 409);
      const requestedType = (declared as { recordTypes?: ExtensionRecordTypeV1[] } | undefined)?.recordTypes?.find(item => item.table === table);
      const askToChangeAction = operation.startsWith("ask_to_change.") ? operation.slice("ask_to_change.".length) : undefined;
      if (operation === "events" && (!(declared as { events?: boolean } | undefined)?.events || !requestedType))
        return c.json({ error_code: "extension_shared_record_events_not_granted" }, 403);
      if (askToChangeAction && (!(declared as { askToChange?: string[] } | undefined)?.askToChange?.includes(askToChangeAction) || !requestedType))
        return c.json({ error_code: "extension_shared_record_action_not_declared" }, 403);
      if (await sharingIsOff(c.env, tenantId, spaceId, installationId, from))
        return c.json({ error_code: "extension_sharing_disabled", message: `Sharing with ${from.replace(/^ext_/, "").replaceAll("_", " ")} is off.` }, 409);
      const recordRequirement = installed.manifest.resourceRequirements?.find(item => item.kind === "shared_records" && item.scope === "project"
        && item.binding?.from === from && item.binding.gadgetId === gadgetId && item.binding.table === table
        && item.binding.typeId === requestedType?.typeId && JSON.stringify([...(item.binding.fields ?? [])].sort()) === JSON.stringify([...(requestedType?.fields ?? [])].sort())
        && (!askToChangeAction || item.binding.actionIds?.includes(askToChangeAction))
        && item.operations.some(resourceOperation => resourceOperation.id === (askToChangeAction ? operation : operation === "events" ? "events" : "read")));
      if (!recordRequirement || !requestedType) return c.json({ error_code: "extension_shared_record_install_approval_required" }, 403);
      const grantsUrl = new URL("http://space-do/extension-resource-grants");
      grantsUrl.search = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId, instance_id: installationId }).toString();
      const grantResponse = await traced(spaceDo).fetch(await signInternalRequest(new Request(grantsUrl, {
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
      }), c.env.PLATFORM_SECRET));
      if (!grantResponse.ok) return c.json({ error_code: "extension_shared_record_install_approval_unavailable" }, 503);
      const grantSnapshot = await grantResponse.json<{ installation?: { generation?: number; manifest_sha256?: string; status?: string };
        requirements?: Array<{ requirement_id?: string; kind?: string; shared_record?: { from?: string; gadget_id?: string; type_id?: string; table?: string; fields?: string[] } | null }>;
        grants?: Array<{ requirement_id?: string; status?: string; revision?: number; installation_generation?: number; manifest_sha256?: string; resource_sha256?: string;
          operations?: string[]; tables?: string[]; shared_provider_instance_id?: string | null; shared_provider_generation?: number | null }> }>();
      const ownerRequirement = grantSnapshot.requirements?.find(item => item.requirement_id === recordRequirement.id && item.kind === "shared_records");
      const ownerGrant = grantSnapshot.grants?.find(item => item.requirement_id === recordRequirement.id && item.status === "approved"
        && item.installation_generation === instance.generation
        && item.manifest_sha256 === grantSnapshot.installation?.manifest_sha256
        && foundCandidates.some(candidate => candidate.installationId === item.shared_provider_instance_id)
        && item.operations?.includes(askToChangeAction ? operation : operation === "events" ? "events" : "read") && item.tables?.includes(table));
      found = foundCandidates.find(candidate => candidate.installationId === ownerGrant?.shared_provider_instance_id);
      if (!found) return c.json({ error_code: "extension_shared_record_install_not_approved" }, 403);
      const recordType = found.gadgets.flatMap(gadget => gadget.recordTypes ?? []).find(item => item.table === table);
      const actionDeclared = !askToChangeAction || found.gadgets.find(gadget => gadget.id === gadgetId)?.businessActions?.some(action => action.id === askToChangeAction);
      const providerUrl = new URL("http://space-do/workflow-installation");
      providerUrl.search = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId, instance_id: found.installationId }).toString();
      const providerResponse = await traced(spaceDo).fetch(await signInternalRequest(new Request(providerUrl, {
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
      }), c.env.PLATFORM_SECRET));
      if (!providerResponse.ok) return c.json({ error_code: "extension_shared_record_provider_unavailable" }, 409);
      const providerSnapshot = await providerResponse.json<{ instance?: { instance_id?: string; generation?: number; status?: string; project_id?: string | null } }>();
      const resourceSha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(recordRequirement))))]
        .map(byte => byte.toString(16).padStart(2, "0")).join("");
      if (grantSnapshot.installation?.status !== "active" || !grantSnapshot.installation.manifest_sha256
        || providerSnapshot.instance?.instance_id !== found.installationId || providerSnapshot.instance.status !== "active"
        || providerSnapshot.instance.project_id !== projectId || !providerSnapshot.instance.generation
        || ownerGrant?.shared_provider_generation !== providerSnapshot.instance.generation || !recordType
        || !actionDeclared
        || requestedType.typeId !== recordType.typeId || JSON.stringify([...requestedType.fields].sort()) !== JSON.stringify([...recordType.fields].sort())
        || ownerRequirement?.shared_record?.from !== from || ownerRequirement.shared_record.gadget_id !== gadgetId
        || ownerRequirement.shared_record.type_id !== recordType.typeId || ownerRequirement.shared_record.table !== table
        || JSON.stringify([...(ownerRequirement.shared_record.fields ?? [])].sort()) !== JSON.stringify([...recordType.fields].sort())
        || !ownerGrant || ownerGrant.resource_sha256 !== resourceSha256 || !ownerGrant.revision)
        return c.json({ error_code: "extension_shared_record_install_not_approved" }, 403);
      source = { installationId: found.installationId, instanceKey: found.instanceKey };
      if (operation === "events" && recordType) typeId = recordType.typeId;
      const appId = source.instanceKey && source.instanceKey !== "default" ? `${source.instanceKey}_${gadgetId}` : gadgetId;
      if (!/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "extension_gadget_identity_invalid" }, 400);
      const runtimeUrl = new URL("http://space-do/project-extension-runtime");
      runtimeUrl.search = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId, app_id: appId }).toString();
      const runtimeResponse = await traced(spaceDo).fetch(new Request(runtimeUrl));
      if (!runtimeResponse.ok) return c.json({ error_code: "extension_runtime_status_unavailable" }, 503);
      const runtime = await runtimeResponse.json<{ active?: boolean; releaseValid?: boolean; dependenciesResolved?: boolean; publisherKeyId?: string }>();
      if (!runtime.releaseValid || runtime.dependenciesResolved === false || !runtime.active) return c.json({ error_code: "project_extension_release_invalid" }, 503);
      if (runtime.publisherKeyId) {
        const trustedPublisher = await c.env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys WHERE tenant_id=? AND space_id=? AND key_id=? AND status='active'`)
          .bind(tenantId, spaceId, runtime.publisherKeyId).first();
        if (!trustedPublisher) return c.json({ error_code: "project_extension_publisher_revoked" }, 503);
      }
      return { appId, installationId: source.installationId, ...(typeId ? { typeId } : {}), sharedGrant: { requirementId: recordRequirement.id,
        revision: ownerGrant.revision, generation: instance.generation!, manifestSha256: grantSnapshot.installation.manifest_sha256, resourceSha256,
        providerInstallationId: found.installationId, providerGeneration: providerSnapshot.instance.generation } };
    }
    const appId = source.instanceKey && source.instanceKey !== "default" ? `${source.instanceKey}_${gadgetId}` : gadgetId;
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return c.json({ error_code: "extension_gadget_identity_invalid" }, 400);
    const runtimeUrl = new URL("http://space-do/project-extension-runtime");
    runtimeUrl.search = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId, app_id: appId }).toString();
    const runtimeResponse = await traced(spaceDo).fetch(new Request(runtimeUrl));
    if (!runtimeResponse.ok) return c.json({ error_code: "extension_runtime_status_unavailable" }, 503);
    const runtime = await runtimeResponse.json<{ active?: boolean; releaseValid?: boolean; dependenciesResolved?: boolean; publisherKeyId?: string }>();
    if (!runtime.releaseValid) return c.json({ error_code: "project_extension_release_invalid" }, 503);
    if (runtime.dependenciesResolved === false) return c.json({ error_code: "project_extension_dependency_unavailable" }, 503);
    if (!runtime.active) return c.json({ error_code: "project_extension_release_invalid" }, 503);
    if (runtime.publisherKeyId) {
      const trustedPublisher = await c.env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys
        WHERE tenant_id=? AND space_id=? AND key_id=? AND status='active'`).bind(tenantId, spaceId, runtime.publisherKeyId).first();
      if (!trustedPublisher) return c.json({ error_code: "project_extension_publisher_revoked" }, 503);
    }
    return { appId, installationId: source.installationId, ...(typeId ? { typeId } : {}) };
  };
  /** One table call on an extension's store, counted against the installation while it runs. */
  const callCanvasStore = async (c: Context<{ Bindings: Env }>, store: { appId: string; installationId: string }, operation: string,
    args: Record<string, unknown>, workKind: "gadget_read" | "gadget", headers: Record<string, string> = {}) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const { spaceId = "", projectId = "" } = c.req.param();
    const { appId, installationId } = store;
    const workId = crypto.randomUUID();
    const admitted = await extensionRuntimeWork(c.env, { action: "acquire", tenantId, spaceId, projectId,
      installationId, workId, workKind });
    if (admitted.acquired !== true) return c.json({ error_code: admitted.errorCode ?? "extension_installation_inactive" }, 409);
    const actor = gadgetActorId(c.env.MICRO_APP_DO, { scope: "PROJECT_BOUND", spaceId, projectId, appId });
    try {
      const response = await traced(c.env.MICRO_APP_DO.get(actor)).fetch(await upgradeInternalRequest(new Request("http://micro-app/mcp", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-user-id": c.req.header("x-naelao-user-id") ?? "canvas", "x-naelao-installation-id": installationId, ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name: `app_${appId}_${operation}`, arguments: args } }),
      }), c.env.PLATFORM_SECRET));
      if (!response.body) return response;
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_CANVAS_GADGET_RESPONSE_BYTES) {
          await reader.cancel();
          return c.json({ error_code: "canvas_gadget_response_too_large", maximum_bytes: MAX_CANVAS_GADGET_RESPONSE_BYTES }, 413);
        }
        chunks.push(chunk.value);
      }
      const responseBody = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { responseBody.set(chunk, offset); offset += chunk.byteLength; }
      return new Response(responseBody, { status: response.status, statusText: response.statusText, headers: response.headers });
    } finally {
      await extensionRuntimeWork(c.env, { action: "release", tenantId, spaceId, projectId,
        installationId, workId, workKind });
    }
  };
  app.get("/spaces/:spaceId/projects/:projectId/extensions/:installationId/canvases/:canvasId/gadgets/:gadgetId/records", async c => {
    const blocked = await projectAccess(c, false);
    if (blocked) return blocked;
        const { installationId = "", canvasId = "", gadgetId = "" } = c.req.param();
    if (!/^[A-Za-z0-9._:-]{1,768}$/.test(installationId) || !/^[a-z][a-z0-9._-]{1,63}$/.test(canvasId)
      || !/^[a-z][a-z0-9._-]{1,63}$/.test(gadgetId)) return c.json({ error_code: "canvas_gadget_read_invalid" }, 400);
    const operation = c.req.query("operation"), table = c.req.query("table"), rowId = c.req.query("id");
    if (!(operation === "list" || operation === "get" || operation === "events") || !table || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(table)
      || operation === "get" && (!rowId || rowId.length > 256)
      || operation !== "get" && rowId !== undefined) return c.json({ error_code: "canvas_gadget_read_invalid" }, 400);
    const store = await canvasStore(c, operation, table);
    if (store instanceof Response) return store;
    const args: Record<string, unknown> = { table };
    if (operation === "get") args.id = rowId;
    else if (operation === "events") {
      const after = Number(c.req.query("after") ?? "0"), limit = Number(c.req.query("limit") ?? "50");
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !store.typeId)
        return c.json({ error_code: "canvas_gadget_event_cursor_invalid" }, 400);
      args.typeId = store.typeId; args.after = after; args.limit = limit;
    } else {
      const limit = Number(c.req.query("limit") ?? "25");
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return c.json({ error_code: "canvas_gadget_read_limit_invalid" }, 400);
      args.limit = limit;
      if (c.req.query("newest_first") === "true") args.newest_first = true;
    }
    const response = await callCanvasStore(c, store, operation, args, "gadget_read");
    if (store.sharedGrant) {
      const tenantId = c.req.header("x-naelao-tenant-id") ?? "", { spaceId = "", projectId = "", installationId = "" } = c.req.param();
      const spaceDoId = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
      const grantsUrl = new URL("http://space-do/extension-resource-grants");
      grantsUrl.search = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId, instance_id: installationId }).toString();
      const currentResponse = await traced(c.env.SPACE_DO.get(spaceDoId)).fetch(await signInternalRequest(new Request(grantsUrl, {
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
      }), c.env.PLATFORM_SECRET));
      if (!currentResponse.ok) return c.json({ error_code: "extension_shared_record_install_approval_unavailable" }, 503);
      const current = await currentResponse.json<{ installation?: { generation?: number; manifest_sha256?: string; status?: string };
        grants?: Array<{ requirement_id?: string; status?: string; revision?: number; installation_generation?: number; manifest_sha256?: string; resource_sha256?: string;
          shared_provider_instance_id?: string | null; shared_provider_generation?: number | null }> }>();
      const providerUrl = new URL("http://space-do/workflow-installation");
      providerUrl.search = new URLSearchParams({ tenant_id: tenantId, space_id: spaceId, project_id: projectId,
        instance_id: store.sharedGrant.providerInstallationId }).toString();
      const providerResponse = await traced(c.env.SPACE_DO.get(spaceDoId)).fetch(await signInternalRequest(new Request(providerUrl, {
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
      }), c.env.PLATFORM_SECRET));
      const providerCurrent = providerResponse.ok ? await providerResponse.json<{ instance?: { instance_id?: string; generation?: number; status?: string; project_id?: string | null } }>() : null;
      const stillApproved = current.installation?.status === "active" && current.installation.generation === store.sharedGrant.generation
        && current.installation.manifest_sha256 === store.sharedGrant.manifestSha256 && current.grants?.some(grant => grant.requirement_id === store.sharedGrant!.requirementId
          && grant.status === "approved" && grant.revision === store.sharedGrant!.revision && grant.installation_generation === store.sharedGrant!.generation
          && grant.manifest_sha256 === store.sharedGrant!.manifestSha256 && grant.resource_sha256 === store.sharedGrant!.resourceSha256
          && grant.shared_provider_instance_id === store.sharedGrant!.providerInstallationId
          && grant.shared_provider_generation === store.sharedGrant!.providerGeneration)
        && providerCurrent?.instance?.instance_id === store.sharedGrant.providerInstallationId
        && providerCurrent.instance.generation === store.sharedGrant.providerGeneration && providerCurrent.instance.status === "active"
        && providerCurrent.instance.project_id === projectId;
      if (!stillApproved) return c.json({ error_code: "extension_shared_record_install_revoked" }, 403);
    }
    return response;
  });

  // A shared record can be changed only through an exact provider-declared owner action. The
  // host grant lease fences revocation until the audited provider action has returned.
  app.post("/spaces/:spaceId/projects/:projectId/extensions/:installationId/canvases/:canvasId/gadgets/:gadgetId/actions/:actionId", async c => {
    const blocked = await projectAccess(c, false);
    if (blocked) return blocked;
    const { spaceId = "", projectId = "", installationId = "", canvasId = "", gadgetId = "", actionId = "" } = c.req.param();
    const table = c.req.query("table") ?? "";
    if (!/^[A-Za-z0-9._:-]{1,768}$/.test(installationId) || !/^[a-z][a-z0-9._-]{1,63}$/.test(canvasId)
      || !/^[a-z][a-z0-9._-]{1,63}$/.test(gadgetId) || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(actionId)
      || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(table)) return c.json({ error_code: "canvas_gadget_action_invalid" }, 400);
    let bytes: Uint8Array;
    try { bytes = await readBoundedRequestBytes(c.req.raw, 32_768); }
    catch { return c.json({ error_code: "canvas_gadget_action_input_invalid" }, 413); }
    let input: unknown;
    try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); }
    catch { return c.json({ error_code: "canvas_gadget_action_input_invalid" }, 400); }
    if (!input || typeof input !== "object" || Array.isArray(input)) return c.json({ error_code: "canvas_gadget_action_input_invalid" }, 400);
    const store = await canvasStore(c, `ask_to_change.${actionId}`, table);
    if (store instanceof Response) return store;
    if (!store.sharedGrant) return c.json({ error_code: "extension_shared_record_action_not_granted" }, 403);
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const spaceDoId = c.env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, c.env.PLATFORM_SECRET));
    const spaceDo = c.env.SPACE_DO.get(spaceDoId);
    const claimUrl = new URL("http://space-do/extension-resource-operation");
    const claim = await traced(spaceDo).fetch(await signInternalRequest(new Request(claimUrl, { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
      body: JSON.stringify({ tenantId, spaceId, projectId, instanceId: installationId, requirementId: store.sharedGrant.requirementId,
        operationId: `ask_to_change.${actionId}`, resourceKind: "shared_records", gadgetId, table,
        manifestSha256: store.sharedGrant.manifestSha256, resourceSha256: store.sharedGrant.resourceSha256,
        installationGeneration: store.sharedGrant.generation, grantRevision: store.sharedGrant.revision,
        sharedProviderInstanceId: store.sharedGrant.providerInstallationId, sharedProviderGeneration: store.sharedGrant.providerGeneration }),
    }), c.env.PLATFORM_SECRET));
    if (!claim.ok) return c.json({ error_code: "extension_shared_record_action_grant_changed" }, claim.status === 429 ? 429 : 403);
    const lease = await claim.json<{ lease_id?: string }>();
    if (!lease.lease_id) return c.json({ error_code: "extension_shared_record_action_lease_invalid" }, 503);
    try {
      const targetPath = `/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(store.appId)}/business-actions/${encodeURIComponent(actionId)}`;
      const targetHeaders = new Headers(c.req.raw.headers);
      targetHeaders.set("content-type", "application/json");
      const nested = await upgradeInternalRequest(new Request(`http://spaces${targetPath}`, { method: "POST", headers: targetHeaders,
        body: JSON.stringify(input) }), c.env.PLATFORM_SECRET);
      return await app.request(nested, undefined, c.env);
    } finally {
      const releaseUrl = new URL("http://space-do/extension-resource-operation/release");
      await traced(spaceDo).fetch(await signInternalRequest(new Request(releaseUrl, { method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
          "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
        body: JSON.stringify({ tenantId, spaceId, projectId, instanceId: installationId, leaseId: lease.lease_id }),
      }), c.env.PLATFORM_SECRET));
    }
  });

  // Saving from a screen. Off unless the host turns it on.
  app.post("/spaces/:spaceId/projects/:projectId/extensions/:installationId/canvases/:canvasId/gadgets/:gadgetId/records", async c => {
    if (c.env.EXTENSION_SCREEN_WRITES_ENABLED !== "true") return c.json({ error_code: "canvas_gadget_write_unavailable" }, 404);
    const blocked = await projectAccess(c, false);
    if (blocked) return blocked;
    // A signed-in product user's role in this Space is looked up; the header only says they are one.
    let role = c.req.header("x-naelao-role") ?? "viewer";
    if (role === "product_end_user") role = await resolveEndUserSpaceRole(c.env.PLATFORM_DB, c.req.param("spaceId") ?? "",
      c.req.header("x-naelao-user-id") ?? "", c.req.header("x-naelao-tenant-id") ?? "") ?? "viewer";
    if (!["owner", "admin", "member"].includes(role)) return c.json({ error_code: "forbidden", message: "Viewers cannot save" }, 403);
    const { installationId = "", canvasId = "", gadgetId = "" } = c.req.param();
    if (!/^[A-Za-z0-9._:-]{1,768}$/.test(installationId) || !/^[a-z][a-z0-9._-]{1,63}$/.test(canvasId)
      || !/^[a-z][a-z0-9._-]{1,63}$/.test(gadgetId)) return c.json({ error_code: "canvas_gadget_write_invalid" }, 400);
    const raw = await c.req.text();
    if (raw.length > 32_768) return c.json({ error_code: "canvas_gadget_write_too_large" }, 413);
    let body: { operation?: unknown; table?: unknown; id?: unknown; record?: unknown };
    try { body = JSON.parse(raw) ?? {}; } catch { body = {}; }
    const { operation, table, id, record } = body;
    const hasRecord = Boolean(record) && typeof record === "object" && !Array.isArray(record);
    const hasId = typeof id === "string" && id.length > 0 && id.length <= 256 || Number.isSafeInteger(id);
    if (!(operation === "insert" || operation === "update" || operation === "delete")
      || typeof table !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(table)
      || (operation === "insert") === hasId || (operation === "delete") === hasRecord)
      return c.json({ error_code: "canvas_gadget_write_invalid" }, 400);
    const store = await canvasStore(c, operation, table);
    if (store instanceof Response) return store;
    const planName = await payerTier(c.env.PLATFORM_DB, c.req.header("x-naelao-tenant-id") ?? "", { spaceId: c.req.param("spaceId") });
    const limitBytes = getPlanLimits(planName).extension_storage_mb * 1024 * 1024;
    return callCanvasStore(c, store, operation, { table, ...(hasId ? { id } : {}), ...(hasRecord ? { record } : {}) }, "gadget",
      { "x-naelao-storage-limit-bytes": String(limitBytes) });
  });
}
