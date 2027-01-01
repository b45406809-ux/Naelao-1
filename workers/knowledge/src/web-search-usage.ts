/**
 * D21-09 / D10.M11.10: what a call on Naelao's own search key costs us, written to usage_events.
 * Nobody is charged for it (charge 0, not_billable): it exists so the monthly cost report can see the bill.
 * Prices are Tavily's pay-as-you-go list price, US$0.008 a credit: a basic search is 1 credit and an extracted
 * URL a fifth of one. The free monthly credits are not subtracted.
 */
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { traced } from "../../../packages/tracing/src/index.js";

export const TAVILY_SEARCH_COST_MICROS = 8_000;
export const TAVILY_EXTRACT_COST_MICROS = 1_600;

export async function recordWebSearchCost(
  env: { BILLING_WORKER?: Fetcher; PLATFORM_SECRET: string },
  scope: { tenantId: string; spaceId: string },
  costMicros: number,
): Promise<void> {
  if (!env.BILLING_WORKER) return;
  try {
    const response = await traced(env.BILLING_WORKER).fetch(await signInternalRequest(new Request("http://billing-worker/billing/usage", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": scope.tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, scope.tenantId),
      },
      body: JSON.stringify({ schema_version: 2, space_id: scope.spaceId, event_type: "web_search", quantity: 1,
        unit: "invocations", provider: "tavily", provider_cost_micros: costMicros, charge_micros: 0,
        payer_kind: "platform", decision: "not_billable", idempotency_key: `web-search:${crypto.randomUUID()}` }),
    }), env.PLATFORM_SECRET));
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) console.warn(`[web-search] cost not recorded: billing answered ${response.status}`);
  } catch {
    console.warn("[web-search] cost not recorded: billing unreachable");
  }
}

/** D10.M11 new pricing: no paid search once the plan's credits for it are gone. An unreachable billing worker
 *  does not block: a search is under two cents and the use is still recorded. */
export async function webSearchAllowed(
  env: { BILLING_WORKER?: Fetcher; PLATFORM_SECRET: string },
  scope: { tenantId: string; spaceId: string },
): Promise<boolean> {
  if (!env.BILLING_WORKER) return true;
  try {
    const response = await traced(env.BILLING_WORKER).fetch(await signInternalRequest(new Request(
      `http://billing-worker/internal/usage/infra-credits/check?space_id=${encodeURIComponent(scope.spaceId)}`, {
        headers: { "x-naelao-tenant-id": scope.tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, scope.tenantId) },
      }), env.PLATFORM_SECRET));
    if (!response.ok) return true;
    const body = await response.json() as { allowed?: boolean; new_pricing?: boolean };
    return !(body.new_pricing === true && body.allowed === false);
  } catch {
    return true;
  }
}

export const WEB_SEARCH_USED_UP = "The plan's usage is used up. It refills later, or buy more credits on the Usage page.";
