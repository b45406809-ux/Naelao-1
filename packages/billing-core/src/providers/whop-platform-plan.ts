import { readBoundedResponseJson, readBoundedResponseText } from "@naelao/http";

/**
 * Whop as the PLATFORM billing provider (builder Growth/Business plan checkout) — a replacement
 * for Lemon Squeezy's `/billing/checkout`/`/billing/portal`/webhook path specifically (item 45's
 * "Lemon Squeezy is the ONLY billing provider" was written when Stripe was the alternative being
 * removed; Whop is added here ALONGSIDE it, tried first, LS kept as a fallback for a deployment/
 * region where it works — see AUDIT_TODO.md AI-7).
 *
 * This is Naelao platform billing, separate from a user connecting Whop through an MCP provider.
 * Here, Naelao itself is a normal Whop seller with its OWN company and its OWN master API key
 * (`WHOP_API_KEY`) — the same relationship any creator selling on Whop has, no invite needed.
 * Growth/Business plans are created ONCE in Naelao's own Whop company (like the LS variant ids
 * this mirrors), and a builder checks out against one of those two fixed plan ids.
 *
 * Whop has no API-mintable "customer portal" session the way Stripe/LS do — per Whop's own docs,
 * self-serve subscription management (cancel, update card, billing history) lives at a FIXED,
 * already-authenticated page (whop.com → Profile → Orders), not a per-customer generated link.
 * `WHOP_PLATFORM_ORDERS_URL` below defaults to that.
 *
 * Whop API v1, shapes of dated version `WHOP_API_VERSION_DATE` (docs.whop.com, read 2026-12-31).
 * Not yet run against a sandbox or live company.
 */

import type { NormalizedBillingEvent } from "./types.js";

const WHOP_API = "https://api.whop.com/api/v1";
const WHOP_API_VERSION_DATE = "2026-12-30";
const WHOP_WEBHOOK_TOLERANCE_SECONDS = 5 * 60;
const MAX_WHOP_PLAN_RESPONSE_BYTES = 128 * 1024;
const WHOP_PLAN_REQUEST_TIMEOUT_MS = 15_000;

async function whopSellerRequest<T>(
  apiBase: string,
  apiKey: string,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  const resp = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Api-Version-Date": WHOP_API_VERSION_DATE,
      Accept: "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(WHOP_PLAN_REQUEST_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const detail = await readBoundedResponseText(resp, 8 * 1024).catch(() => "");
    throw new Error(`Whop platform-plan ${method} ${path} failed: ${resp.status} ${detail}`.slice(0, 500));
  }
  try {
    return await readBoundedResponseJson<T>(resp, MAX_WHOP_PLAN_RESPONSE_BYTES);
  } catch {
    throw new Error(`Whop platform-plan ${method} ${path} returned an invalid or oversized response`);
  }
}

export interface WhopPlatformPlanCheckoutParams {
  planId: string;
  redirectUrl?: string;
  /** Whop copies this onto the payments and memberships the checkout creates; it routes the webhook. */
  metadata: Record<string, string>;
}

/** Create a checkout link against one of Naelao's own (already-created, fixed) Whop plan ids.
 *  `apiBase` is `WHOP_API_BASE`: the sandbox API outside production, else production. */
export async function createWhopPlatformPlanCheckout(
  apiKey: string,
  params: WhopPlatformPlanCheckoutParams,
  apiBase: string = WHOP_API
): Promise<{ checkout_url: string }> {
  const base = apiBase.replace(/\/+$/, "");
  const result = await whopSellerRequest<{ purchase_url?: unknown }>(base, apiKey, "POST", "/checkout_configurations", {
    // The current API calls a plan id `variant_id`.
    variant_id: params.planId,
    ...(params.redirectUrl ? { redirect_url: params.redirectUrl } : {}),
    metadata: params.metadata,
  });
  // purchase_url may be a site-relative path; resolve it on the site that matches the API.
  const site = new URL(base).hostname === "sandbox-api.whop.com" ? "https://sandbox.whop.com" : "https://whop.com";
  const url = typeof result.purchase_url === "string" && result.purchase_url ? new URL(result.purchase_url, site) : null;
  if (!url || url.href.length > 2048 || url.protocol !== "https:") throw new Error("Whop platform-plan checkout_configuration response did not include a valid HTTPS checkout url");
  return { checkout_url: url.href };
}

/** Whop has no mintable per-customer portal session — a fixed, already-authenticated page. */
export const WHOP_CUSTOMER_ORDERS_URL = "https://whop.com/orders/";

// ── Webhook verification + parsing (Standard Webhooks, Naelao's OWN company's webhook secret) ──

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{body}`, keyed with the `ws_...` secret as
 *  given, in any of the space-separated `v1,<base64>` signatures, no older or newer than 5 minutes. */
export async function verifyWhopPlatformPlanWebhook(
  rawBody: string,
  headers: Headers,
  webhookSecret: string
): Promise<boolean> {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!id || !timestamp || !signatures || !webhookSecret) return false;
  if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > WHOP_WEBHOOK_TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(webhookSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`));
  const expected = `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
  return signatures.split(" ").some((signature) => timingSafeEqual(expected, signature));
}

const EVENT_TYPES: Record<string, NormalizedBillingEvent["type"]> = {
  "membership.activated": "subscription.created",
  // Access has ended and no later "expired" event follows.
  "membership.deactivated": "subscription.expired",
  "payment.succeeded": "payment.success",
  "payment.failed": "payment.failed",
};

/**
 * Parse a verified Whop webhook (`{ id, type, api_version, timestamp, data }`) into the SAME
 * `NormalizedBillingEvent` shape `recordPlatformPlanSubscription` (workers/billing/src/lemon-squeezy.ts)
 * consumes. `data.metadata` is what `createWhopPlatformPlanCheckout` set.
 */
export function parseWhopPlatformPlanEvent(rawBody: string): NormalizedBillingEvent {
  const event = JSON.parse(rawBody) as {
    id?: string;
    type?: string;
    timestamp?: string;
    data?: {
      id?: string;
      status?: string;
      metadata?: Record<string, string> | null;
      member_id?: string | null;
      membership_id?: string | null;
      variant_id?: string | null;
      total?: { amount?: string; currency?: string; decimals?: number } | null;
      current_period_end?: string | null;
    };
  };
  const eventName = event.type ?? "";
  const type = EVENT_TYPES[eventName];
  if (!type) throw new Error(`Unmapped Whop platform-plan event: ${eventName}`);
  const data = event.data ?? {};

  // A payment names its membership in membership_id (data.id is the single payment); a membership
  // event is the membership. The plan (variant_id) is the catalog item, never a subscription identity.
  const subscriptionId = (eventName.startsWith("membership.") ? data.id : data.membership_id) || null;
  const total = data.total;
  // `total.amount` is a decimal string in major units. A payment without one fails the receipt check.
  const amountCents = total?.amount ? Math.round(Number(total.amount) * 10 ** (total.decimals ?? 2)) : NaN;
  // Orders events in the subscription writes; an event that is not newer cannot change them.
  const occurredAt = event.timestamp ? Date.parse(event.timestamp) : NaN;

  return {
    type,
    provider: "whop",
    spaceId: String(data.metadata?.["org_id"] ?? ""),
    customerId: String(data.member_id ?? subscriptionId ?? data.id ?? ""),
    subscriptionId,
    providerEventId: event.id ?? null,
    ...(Number.isNaN(occurredAt) ? {} : { providerUpdatedAt: new Date(occurredAt).toISOString() }),
    variantOrPriceId: String(data.variant_id ?? ""),
    amountCents: type === "payment.success" ? amountCents : amountCents || 0,
    currency: (total?.currency ?? "usd").toUpperCase(),
    metadata: data.metadata ?? {},
    ...(data.status ? { providerStatus: data.status } : {}),
    ...(data.current_period_end ? { currentPeriodEnd: data.current_period_end } : {}),
  };
}
