import { DurableObject } from "cloudflare:workers";
import { admitBrowserSession, browserSessionsPerSpace, emptyAdmissionState, releaseBrowserSession, type AdmissionState } from "./browser-admission.js";
import { traceClass } from "../../../packages/tracing/src/index.js";

/** One instance per Space (`idFromName("admission:" + tenant + ":" + space)`), and one per account for the plan's cap
 *  (`"admission:" + tenant + ":account:" + account`); see browser-admission.ts. */
export class BrowserAdmissionDO extends DurableObject<{ BROWSER_SESSIONS_PER_SPACE?: string }> {
  override async fetch(request: Request): Promise<Response> {
    const operation = new URL(request.url).pathname;
    const body = await request.json<{ holder?: unknown; lease_ms?: unknown; cap?: unknown }>().catch(() => ({} as { holder?: unknown; lease_ms?: unknown; cap?: unknown }));
    const holder = typeof body.holder === "string" && /^[A-Za-z0-9:_-]{1,200}$/.test(body.holder) ? body.holder : "";
    if (!holder) return Response.json({ error_code: "bad_request" }, { status: 400 });
    return this.ctx.blockConcurrencyWhile(async () => {
      const state = (await this.ctx.storage.get<AdmissionState>("admission")) ?? emptyAdmissionState();
      const now = Date.now();
      if (operation === "/release") {
        await this.ctx.storage.put("admission", releaseBrowserSession(state, holder, now));
        return Response.json({ ok: true });
      }
      if (operation !== "/acquire") return new Response(null, { status: 404 });
      const leaseMs = typeof body.lease_ms === "number" && Number.isSafeInteger(body.lease_ms) && body.lease_ms >= 1_000 && body.lease_ms <= 3_600_000 ? body.lease_ms : 180_000;
      // An account-wide instance is given the plan's cap; a Space instance uses the Space setting.
      const cap = typeof body.cap === "number" && Number.isSafeInteger(body.cap) && body.cap >= 0 && body.cap <= 1_000
        ? body.cap : browserSessionsPerSpace(this.env.BROWSER_SESSIONS_PER_SPACE);
      const next = admitBrowserSession(state, holder, now, leaseMs, cap);
      await this.ctx.storage.put("admission", next.state);
      if (next.decision.admitted) return Response.json({ ok: true, admitted: true });
      if ("queueFull" in next.decision) return Response.json({ ok: false, error_code: "browser_capacity_unavailable" }, { status: 503, headers: { "retry-after": "30" } });
      return Response.json({ ok: false, error_code: "browser_capacity_queued", position: next.decision.position },
        { status: 429, headers: { "retry-after": String(next.decision.retryAfterSeconds) } });
    });
  }
}
traceClass(BrowserAdmissionDO);
