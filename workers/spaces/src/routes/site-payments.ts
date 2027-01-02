/**
 * Who takes the money for a members' site (master spec Part 37). Products, orders and members are Naelao's own records;
 * a payment company only starts a checkout, opens a seller's identity checks and says what was paid or ended. Another
 * company, or a connected store a person already has, is another adapter here and changes nothing else.
 */
import { verifyWhopPlatformPlanWebhook } from "@naelao/billing-core";
import type { ExtensionSiteProduct } from "@naelao/agent-sdk";

export interface SitePaymentsEnv { SITE_CHECKOUT?: string; WHOP_SITES_API_KEY?: string; WHOP_SITES_WEBHOOK_SECRET?: string; WHOP_API_BASE?: string; ENVIRONMENT?: string }

/** What a payment company tells us, in our words. `site`, `product` and `buyer` are what we set when checkout began. */
export interface SitePaymentEvent { type: "paid" | "ended" | "refunded"; eventId: string; ref: string; at: number; site: string; product: string; buyer: string }

export interface SitePayments {
  /** Makes this Space's seller account. */
  createSeller(input: { title: string; spaceId: string }): Promise<{ accountId: string }>;
  /** Where the seller proves who they are before they can be paid out. */
  sellerChecksUrl(accountId: string, returnUrl: string): Promise<string>;
  /** Where the buyer pays. The metadata comes back on every later event about this purchase. */
  checkoutUrl(input: { accountId: string; product: ExtensionSiteProduct; metadata: { naelao_site: string; naelao_product: string; naelao_buyer: string }; returnUrl: string }): Promise<string>;
}

/** No money moves: a button stands in for the payment page. Only where the deployment says it is not production, so a
 * missing or misspelt name leaves it off. */
export const testCheckout = (env: SitePaymentsEnv) => env.SITE_CHECKOUT === "test" && (env.ENVIRONMENT === "staging" || env.ENVIRONMENT === "development");

// ---- Whop: one subaccount per Space under Naelao's platform account, so a seller never signs up to Whop themselves.

/** Only Whop's own two API hosts, so the key goes nowhere else; the one that takes real money only in production. */
function base(env: SitePaymentsEnv): string {
  const url = (env.WHOP_API_BASE || "https://sandbox-api.whop.com/api/v1").replace(/\/+$/, "");
  const host = /^https:\/\/(sandbox-api|api)\.whop\.com\//.exec(`${url}/`)?.[1];
  if (!host || host === "api" && env.ENVIRONMENT !== "production") throw new Error("whop_api_base_invalid");
  return url;
}
const web = (env: SitePaymentsEnv) => new URL(base(env)).hostname === "sandbox-api.whop.com" ? "https://sandbox.whop.com" : "https://whop.com";

async function call(env: SitePaymentsEnv, path: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${base(env)}${path}`, { method: "POST", signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${env.WHOP_SITES_API_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`whop_${response.status}`); }
  return response.json<Record<string, unknown>>();
}
function whopUrl(env: SitePaymentsEnv, value: unknown): string {
  const url = new URL(String(value ?? ""), web(env));
  if (url.protocol !== "https:" || !/(^|\.)whop\.com$/.test(url.hostname)) throw new Error("whop_url_invalid");
  return url.href;
}

/** The Whop adapter, or null until this deployment is set to charge through it. */
export function whopPayments(env: SitePaymentsEnv): SitePayments | null {
  if (env.SITE_CHECKOUT !== "whop" || !env.WHOP_SITES_API_KEY) return null;
  return {
    async createSeller({ title, spaceId }) {
      const made = await call(env, "/accounts", { title: title.slice(0, 80), external_id: spaceId });
      if (typeof made.id !== "string") throw new Error("whop_account_invalid");
      return { accountId: made.id };
    },
    async sellerChecksUrl(accountId, returnUrl) {
      return whopUrl(env, (await call(env, "/account_links", { account_id: accountId, use_case: "account_onboarding", return_url: returnUrl, refresh_url: returnUrl })).url);
    },
    async checkoutUrl({ accountId, product, metadata, returnUrl }) {
      const price = product.priceCents / 100;
      return whopUrl(env, (await call(env, "/checkout_configurations", { mode: "payment", metadata, redirect_url: returnUrl,
        plan: { company_id: accountId, currency: "usd", ...(product.billing === "monthly"
          ? { plan_type: "renewal", initial_price: 0, renewal_price: price, billing_period: 30 } : { plan_type: "one_time", initial_price: price }) } })).purchase_url);
    },
  };
}

/** A signed Whop event in our words: null when the signature is wrong, undefined when it is about nothing we act on. */
export async function whopEvent(env: SitePaymentsEnv, raw: string, headers: Headers): Promise<SitePaymentEvent | null | undefined> {
  if (!env.WHOP_SITES_WEBHOOK_SECRET || !await verifyWhopPlatformPlanWebhook(raw, headers, env.WHOP_SITES_WEBHOOK_SECRET)) return null;
  const eventId = headers.get("webhook-id") ?? "";
  if (!/^[A-Za-z0-9_.:-]{1,256}$/.test(eventId)) return undefined;
  const event = JSON.parse(raw) as { type?: string; timestamp?: string; data?: { id?: string; metadata?: Record<string, unknown> | null; membership_id?: string | null;
    membership?: { id?: string } | null; payment?: { membership_id?: string | null; membership?: { id?: string } | null } | null } };
  const data = event.data ?? {}, meta = data.metadata ?? {};
  const type = event.type === "membership.activated" ? "paid" : event.type === "membership.deactivated" ? "ended"
    : event.type === "refund.created" || event.type === "dispute.created" ? "refunded" : null;
  if (!type) return undefined;
  const ref = String(event.type?.startsWith("membership.") ? data.id ?? ""
    : data.payment?.membership?.id ?? data.payment?.membership_id ?? data.membership?.id ?? data.membership_id ?? "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(ref)) return undefined;
  return { type, eventId, ref, at: Date.parse(event.timestamp ?? "") || Date.now(), site: String(meta.naelao_site ?? ""), product: String(meta.naelao_product ?? ""), buyer: String(meta.naelao_buyer ?? "") };
}
