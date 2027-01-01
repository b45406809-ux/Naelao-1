import type { BrowserRuntimeScope } from "@naelao/agent-sdk";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { traced } from "../../../packages/tracing/src/index.js";

/** D10.M11: cloud browser time is normal plan usage. Cloudflare bills Browser Run at US$0.09 an hour, plus 30%. */
const COST_MICROS_PER_HOUR = 90_000;
const MARGIN = 1.3;

interface BrowserUsageEnv { PLATFORM_SECRET: string; BILLING_WORKER?: Fetcher }

async function billing(env: BrowserUsageEnv, tenantId: string, path: string, body?: unknown): Promise<Response> {
  const headers = { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) };
  return traced(env.BILLING_WORKER!).fetch(await signInternalRequest(new Request(`http://billing-worker${path}`,
    body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }), env.PLATFORM_SECRET));
}

/** False only under the new pricing once the plan's credits are gone. */
export async function browserUseAllowed(env: BrowserUsageEnv, scope: BrowserRuntimeScope): Promise<boolean> {
  if (!env.BILLING_WORKER) return true;
  try {
    const response = await billing(env, scope.tenantId, `/internal/usage/infra-credits/check?space_id=${encodeURIComponent(scope.spaceId)}`);
    if (!response.ok) return true;
    const body = await response.json() as { allowed?: boolean; new_pricing?: boolean };
    return !(body.new_pricing === true && body.allowed === false);
  } catch {
    return true;
  }
}

/** Never fails the browser call: a lost record is logged. */
export async function recordBrowserTime(env: BrowserUsageEnv, scope: BrowserRuntimeScope, startedAt: number, durationMs: number): Promise<void> {
  if (!env.BILLING_WORKER || durationMs <= 0) return;
  const cost = Math.ceil(durationMs * COST_MICROS_PER_HOUR / 3_600_000);
  const charge = Math.ceil(cost * MARGIN);
  try {
    const response = await billing(env, scope.tenantId, "/billing/usage", { schema_version: 2, event_type: "infra_credits",
      quantity: Math.ceil(charge / 10_000), unit: "credits", space_id: scope.spaceId, ...(scope.projectId ? { project_id: scope.projectId } : {}),
      run_id: scope.runId, provider: "browser-run", provider_cost_micros: cost, charge_micros: charge,
      payer_kind: "plan_quota", decision: "charged", idempotency_key: `browser:${scope.sessionId}:${startedAt}` });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) console.warn(`[browser] time not recorded: billing answered ${response.status}`);
  } catch {
    console.warn("[browser] time not recorded: billing unreachable");
  }
}
