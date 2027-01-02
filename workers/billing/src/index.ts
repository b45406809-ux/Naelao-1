import { errorLabel } from "@naelao/http";
import { badRequest, errorResponse, internalError, notFound, requestId, readBoundedRequestText, readBoundedRequestBytes, readBoundedResponseJson, RequestBodyTooLargeError, requireInternalHmac, verifyQaSeedRequest, isQaLabTenant, mintInternalToken, signInternalRequest } from "@naelao/http";
import { usageSummaryHandler } from "./usage-summary.js";
import { runSpaceCreditAlerts } from "./space-credit-alerts.js";
import { evaluateUsageAlerts, normalizeUsageAlertThresholds } from "./usage-alerts.js";
import { buildModelCatalogPreview } from "./model-cost-preview.js";
// G-D05: Billing worker — Lemon Squeezy webhooks, checkout, subscription sync.
// Vendor cutover: Lemon Squeezy is the ONLY billing provider — the builder's own platform-plan
// checkout/portal (previously the last Stripe-backed path) now runs through the same LS store as
// every other money path. stripe.ts is deleted; /webhooks/stripe removed.
import { Hono } from "hono";
import { checkQuota, checkWindowedQuota, recordUsageEvent, getUsageSummary, PLAN_LIMITS, creditLimitsFor, getPlanCreditUse, llmReservationAdmission, sttReservationAdmission, quotaScope, overageFor, getSttUsageSummary, LLM_PLAN_USAGE_PREDICATE, personPlanTier, getWindowUse, fullWindow, windowUsedUpMessage, drawCredits, UNPRICED_TOKEN_MICROS } from "./quota.js";
import { partnerCapAdmission, partnerCapRefusal } from "./partner-cap.js";
import { extraUsage, setExtraUsage } from "./extra-usage.js";
import { usageWindows } from "./usage-windows.js";
import { PLAN_STORAGE_BYTES, storedBytes } from "./storage-limit.js";
import { isPlanLimitKind, planLimit, planLimitMessage, planLimitUsed } from "./plan-limits.js";
import { recordCreditTopup, TOPUP_PLAN_ENV } from "./credit-topups.js";
import { handleLemonSqueezyWebhook, recordPlatformPlanSubscription, recordProductUserPlanSubscription, webhookReceipt } from "./lemon-squeezy.js";
import { withReceipt } from "@naelao/idempotency";
import { CREDIT_TOPUP_PACKS, normalizePlanTier, PLANS, BILLING_CORE_RATE_CARD_VERSION, RATE_CARD_VERSION, RATE_CARD, chargeMicrosFromProviderCost, providerCostMicrosFromUsd } from "@naelao/billing-core";
import { registerPartnerPortalRoutes } from "./partner-portal.js";
import { reconcileDeveloperPayouts } from "./payout-reconciliation.js";
import { runOpenRouterReconciliationSchedule } from "./openrouter-reconciliation-schedule.js";
import { dispatchDunningOutbox } from "./dunning-outbox.js";
import { validateDecisionUsageReceipt } from "./decision-usage.js";
import { registerMarketplaceLicenseRoutes } from "./marketplace-licenses.js";
import { recordManagedProviderCostReceipts, summarizeManagedProviderCostReceipts, type ManagedProviderCostReceiptInput } from "./managed-service-provider-costs.js";
import { isDevelopmentCheckoutAllowed } from "./checkout-policy.js";
import { recordBillingEvent, recordCheckoutStarted } from "./billing-audit.js";
import { diagnoseBindingLimit, externalLimitAdmission, parseExternalLimits, type BindingLimit, type ExternalLimit } from "./composed-limits.js";
import { legacyReserveQuoteRules, offeringReserveRules, resolveOfferingReserveRules } from "./managed-reserve-policy.js";
import { isDunningEventMessage } from "@naelao/types";
import { insertUsageEventRow, insertUsageEventRows } from "./usage-event-dao.js";
import { evaluatePlanCreditWindowShadow } from "./credit-window-shadow.js";
import { appendCreditLedgerEntry, getCreditLedgerBalance, releaseCreditLedgerReservation, reserveCreditLedgerCredits,
  grantPlanCycleAllowance, settleCreditLedgerReservation, expireGroupCreditPools, type CreditEntryType, type CreditPayerKind } from "./credit-ledger-dao.js";
import { runCreditWalletDayCloseSchedule } from "./credit-wallet-day-close.js";
import { journalFinalPlanQuotaUsageEvent } from "./credit-wallet-usage-dao.js";
import { traced, traceHandlers, tracedQueue, entryTrace, runWithTrace, currentTrace } from "../../../packages/tracing/src/index.js";
export { settleTemplateSubscriptionPayment } from "./settlement.js";

export interface BillingEnv {
  /** Optional native developer payout rail. */
  STRIPE_CONNECT_SECRET_KEY?: string;
  ENVIRONMENT: string;
  /** Explicit local/test-only opt-in for the simulated platform-plan checkout URL. */
  ALLOW_DEV_CHECKOUTS?: string;
  PLATFORM_APEX?: string;
  /** MS-29: "true" resolves managed reserve admission and quote policy from offerings (default off). */
  MANAGED_OFFERINGS_ENABLED?: string;
  /** MS-39: "true" composes every applicable spending limit into the managed reserve admission (default off). */
  MANAGED_LIMITS_COMPOSED_ENABLED?: string;
  /** B8 wallet settlement gate. Keep false through B7 shadow measurement. */
  CREDIT_WALLET_ENABLED?: string;
  /** "true": AI use is limited by the plan's monthly credits (money) instead of token windows. */
  CREDIT_LIMITS_ENABLED?: string;
  /** Part 33: also enforces a partner's monthly limit on a client Space. */
  PARTNER_RELEASES_ENABLED?: string;
  /** Signed-up people (end user ids, comma-separated) who may go past their credits, for testing. */
  QUOTA_OVERAGE_PEOPLE?: string;
  /** D10.M11: the new pricing. Staging only, and only with CREDIT_LIMITS_ENABLED. */
  NEW_PRICING_ENABLED?: string;
  /** D10.M11: listed to measure an account's stored files (staging, with the new pricing). */
  ARTIFACT_BUCKET?: R2Bucket;
  WORKSPACE_R2?: R2Bucket;
  KB_BUCKET?: R2Bucket;
  /** Naelao's one-time Whop plans for the credit top-up packs; a pack without one is not offered. */
  WHOP_TOPUP_1000_PLAN_ID?: string;
  WHOP_TOPUP_5000_PLAN_ID?: string;
  WHOP_TOPUP_20000_PLAN_ID?: string;
  /** Shared inter-worker HMAC secret (mintInternalToken/requireInternalHmac, @naelao/http) —
   *  needed to call spaces worker's internal routes directly (bypassing naelao-router). */
  PLATFORM_SECRET: string;
  QA_SEED_ENABLED?: string;
  QA_SEED_SECRET?: string;
  PLATFORM_DB: D1Database;
  /** Space plan projection used only by the non-blocking, records-only plan-window shadow. */
  SPACES_WORKER?: Fetcher;
  QUOTA_CACHE: KVNamespace;
  BILLING_EVENTS: Queue;
  DUNNING_EVENTS: Queue;
  /** Separate operator key for enabling verified managed-service plan entitlements. */
  MANAGED_SERVICES_OPERATOR_SECRET?: string;
  // Lemon Squeezy (the ONLY billing provider — spec Appendix H / CLAUDE.md #9)
  LEMON_SQUEEZY_WEBHOOK_SECRET?: string;
  LEMON_SQUEEZY_API_KEY?: string;
  LEMON_SQUEEZY_STORE_ID?: string;
  /** LS subscription variant ids for the builder's own platform plans (created once in the
   *  Naelao LS store, like STRIPE_*_PRICE_ID used to be). Optional — /billing/checkout degrades
   *  to the same dev-placeholder flow when its platform-plan variant is unset. */
  LEMON_SQUEEZY_GROWTH_VARIANT_ID?: string;
  LEMON_SQUEEZY_BUSINESS_VARIANT_ID?: string;
  /** Customer Products have their own checkout variants, independent of Naelao's org plan. */
  LEMON_SQUEEZY_CUSTOMER_GROWTH_VARIANT_ID?: string;
  LEMON_SQUEEZY_CUSTOMER_BUSINESS_VARIANT_ID?: string;
  // Whop is retained only as an optional provider for Naelao platform plans.
  /** Naelao's own Whop company API key (a normal seller key, like any Whop creator has — no
   *  invite needed). Optional — /billing/checkout falls through to Lemon Squeezy, then the dev
   *  placeholder, when unset. */
  WHOP_API_KEY?: string;
  /** Whop API base URL; unset means production. Staging points it at Whop's sandbox. */
  WHOP_API_BASE?: string;
  /** Plan ids for Naelao's own Growth/Business platform plans, created once in Naelao's Whop
   *  company dashboard (like LEMON_SQUEEZY_*_VARIANT_ID). */
  WHOP_GROWTH_PLAN_ID?: string;
  WHOP_BUSINESS_PLAN_ID?: string;
  WHOP_CUSTOMER_GROWTH_PLAN_ID?: string;
  WHOP_CUSTOMER_BUSINESS_PLAN_ID?: string;
  /** Naelao's own company's webhook signing secret. */
  WHOP_PLATFORM_PLAN_WEBHOOK_SECRET?: string;
}

interface ManagedServiceMeterOutboxRow { event_id: string; org_id: string; payload_json: string; attempt_count: number }

/** Dispatch committed managed-service meter intents at least once. D1 retains the intent until
 * Queue acknowledges it; the Queue consumer records the stable event ID before acknowledging. */
export async function dispatchManagedServiceMeterOutbox(env: BillingEnv, now = new Date(), limit = 50) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("managed_service_meter_outbox_limit_invalid");
  const at = now.toISOString();
  const leaseUntil = new Date(now.getTime() + 60_000).toISOString();
  const claimed = await env.PLATFORM_DB.prepare(`UPDATE managed_service_meter_outbox SET status='leased',lease_until=?,
      attempt_count=attempt_count+1,updated_at=? WHERE event_id IN (
        SELECT event_id FROM managed_service_meter_outbox WHERE
          (status='pending' AND next_attempt_at<=?) OR (status='leased' AND lease_until<=?)
        ORDER BY next_attempt_at,created_at,event_id LIMIT ?
      ) AND ((status='pending' AND next_attempt_at<=?) OR (status='leased' AND lease_until<=?))
      RETURNING event_id,org_id,payload_json,attempt_count`)
    .bind(leaseUntil,at,at,at,limit,at,at).all<ManagedServiceMeterOutboxRow>();
  let sent = 0, deferred = 0;
  for (const row of claimed.results ?? []) {
    let payload: BillingQueueMessage | null = null;
    try {
      payload = JSON.parse(row.payload_json) as BillingQueueMessage;
      if (payload.type !== "meter" || payload.event_id !== row.event_id || payload.org_id !== row.org_id) throw new Error("outbox_payload_invalid");
      await tracedQueue(env.BILLING_EVENTS).send(payload);
      await env.PLATFORM_DB.prepare(`UPDATE managed_service_meter_outbox SET status='sent',lease_until=NULL,sent_at=?,
        last_error=NULL,updated_at=? WHERE event_id=? AND org_id=? AND status='leased' AND lease_until=?`)
        .bind(at,at,row.event_id,row.org_id,leaseUntil).run();
      sent++;
    } catch {
      const backoffSeconds = Math.min(6 * 60 * 60, 30 * 2 ** Math.min(10, Math.max(0,row.attempt_count - 1)));
      await env.PLATFORM_DB.prepare(`UPDATE managed_service_meter_outbox SET status='pending',lease_until=NULL,
        next_attempt_at=?,last_error=?,updated_at=? WHERE event_id=? AND org_id=? AND status='leased' AND lease_until=?`)
        .bind(new Date(now.getTime() + backoffSeconds * 1000).toISOString(),payload ? "queue_send_failed" : "outbox_payload_invalid",
          at,row.event_id,row.org_id,leaseUntil).run();
      deferred++;
    }
  }
  return { claimed: claimed.results?.length ?? 0, sent, deferred };
}

// G-A11: Validate required secrets at startup. Vendor cutover: the STRIPE_* requirement is gone
// (Lemon Squeezy is the only provider, and its own vars are optional-with-honest-degradation like
// every other LS caller in this file); PLATFORM_SECRET is what every HMAC-gated route and direct
// spaces-worker call actually depends on.
function validateEnv(env: BillingEnv): void {
  if (!env.PLATFORM_SECRET) throw new Error("Missing required secret: PLATFORM_SECRET");
}

/** Billing-profile mutations and portal links are organization-admin operations. The router
 * strips caller-supplied identity headers and forwards role from the verified JWT. Keep this
 * check at the billing service boundary as well, since service bindings can bypass the router. */
function isOrgBillingAdmin(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

// ── App setup ─────────────────────────────────────────────────────────────────

/** An installation id spells out tenant, extension, Space and bot, so it is longer than any one of them. */
const MAX_INSTALLATION_ID = 400;
const app = new Hono<{ Bindings: BillingEnv }>();

async function recordPlanCreditWindowShadow(
  env: BillingEnv,
  orgId: string,
  spaceId: string,
  reservationId: string,
  runId: string,
  requestedMicros: number,
): Promise<void> {
  if (!env.SPACES_WORKER || !Number.isSafeInteger(requestedMicros) || requestedMicros < 0) return;
  const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
    `http://spaces-worker/spaces/${encodeURIComponent(spaceId)}/plan`,
    { headers: { "x-naelao-tenant-id": orgId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, orgId) } },
  ), env.PLATFORM_SECRET));
  if (!response.ok) {
    console.warn(JSON.stringify({ event: "plan_credit_window_shadow_unavailable", tenant_id: orgId, space_id: spaceId, status: response.status }));
    return;
  }
  const projection = await readBoundedResponseJson<{ plan?: unknown }>(response, 16 * 1024);
  if (!projection || !projection.plan) return;
  const plan = projection.plan as { cycle_start?: unknown; cycle_end?: unknown; included_credits?: unknown };
  if (typeof plan.cycle_start === "string" && typeof plan.cycle_end === "string" && Number.isSafeInteger(plan.included_credits)
    && (plan.included_credits as number) >= 0) {
    await grantPlanCycleAllowance(env.PLATFORM_DB, orgId, plan.cycle_start, plan.cycle_end, plan.included_credits as number).catch((error) => {
      console.warn(JSON.stringify({ event: "plan_credit_ledger_grant_failed", tenant_id: orgId, space_id: spaceId,
        reason: errorLabel(error) }));
    });
  }
  await evaluatePlanCreditWindowShadow(env.PLATFORM_DB, orgId, spaceId, reservationId, runId, requestedMicros,
    projection as Parameters<typeof evaluatePlanCreditWindowShadow>[6]);
}
app.use("*", requestId);
app.use("*", async (c, next) => { validateEnv(c.env); await next(); });
app.get("/health", c => c.json({ status: "ok", service: "billing", env: c.env.ENVIRONMENT }));
registerMarketplaceLicenseRoutes(app);
registerPartnerPortalRoutes(app);

// ── GET /billing/subscription ─────────────────────────────────────────────────
// Authenticated — router sets x-naelao-tenant-id from validated JWT
app.get("/billing/subscription", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId)
    return c.json(
      { error_code: "unauthorized", message: "Missing tenant" },
      401
    );

  const sub = await c.env.PLATFORM_DB.prepare(
    `SELECT plan_tier, status,
            current_period_start, current_period_end, cancel_at_period_end, trial_ends_at
     FROM subscriptions WHERE org_id = ?`
  )
    .bind(orgId)
    .first<{
      plan_tier: string;
      status: string;
      current_period_start: string | null;
      current_period_end: string | null;
      cancel_at_period_end: number;
      trial_ends_at: string | null;
    }>();

  const planTier = sub?.plan_tier ?? "free";
  const unifiedPlan = PLANS[normalizePlanTier(planTier)];

  // Fetch quota current/limit for all three metrics in parallel
  const [spacesQuota, kbDocsQuota, apiCallsQuota] = await Promise.all([
    checkQuota(c.env.QUOTA_CACHE, c.env.PLATFORM_DB, orgId, "spaces", planTier),
    checkQuota(
      c.env.QUOTA_CACHE,
      c.env.PLATFORM_DB,
      orgId,
      "kb_docs",
      planTier
    ),
    checkQuota(
      c.env.QUOTA_CACHE,
      c.env.PLATFORM_DB,
      orgId,
      "api_calls",
      planTier
    ),
  ]);

  return c.json({
    plan_tier: planTier,
    plan: unifiedPlan,
    status: sub?.status ?? "active",
    current_period_start: sub?.current_period_start ?? null,
    current_period_end: sub?.current_period_end ?? null,
    cancel_at_period_end: sub?.cancel_at_period_end === 1,
    trial_ends_at: sub?.trial_ends_at ?? null,
    quota: {
      spaces: spacesQuota,
      kb_docs: kbDocsQuota,
      api_calls: apiCallsQuota,
    },
  });
});

/** True once a provider key and at least one platform plan id are set, so a checkout can really open. */
function paymentsEnabled(env: BillingEnv): boolean {
  return Boolean((env.WHOP_API_KEY && (env.WHOP_GROWTH_PLAN_ID || env.WHOP_BUSINESS_PLAN_ID))
    || (env.LEMON_SQUEEZY_API_KEY && env.LEMON_SQUEEZY_STORE_ID && (env.LEMON_SQUEEZY_GROWTH_VARIANT_ID || env.LEMON_SQUEEZY_BUSINESS_VARIANT_ID)));
}

/** The credit packs that can really be bought here. */
function availableTopups(env: BillingEnv): Array<{ credits: number; usd: number }> {
  return env.WHOP_API_KEY ? CREDIT_TOPUP_PACKS.filter((pack) => env[TOPUP_PLAN_ENV[pack.credits]!]).map(({ credits, usd }) => ({ credits, usd })) : [];
}

/** Lemon Squeezy exposes a signed customer-portal URL on the customer object itself. */
async function lemonSqueezyPortalUrl(apiKey: string, customerId: string): Promise<string> {
  const resp = await fetch(`https://api.lemonsqueezy.com/v1/customers/${encodeURIComponent(customerId)}`, {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/vnd.api+json" },
  });
  if (!resp.ok) throw internalError(`Lemon Squeezy customer lookup failed (${resp.status})`);
  const data = await readBoundedResponseJson<{ data?: { attributes?: { urls?: { customer_portal?: string } } } }>(resp, 1024 * 1024);
  const portalUrl = data.data?.attributes?.urls?.customer_portal;
  if (!portalUrl) throw internalError("Lemon Squeezy returned no customer portal URL");
  return portalUrl;
}

// ── GET /billing/invoices (P11 G1) ────────────────────────────────────────────
// The provider-reported payments this account has made (stored by the webhooks). No provider call.
app.get("/billing/invoices", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) return c.json({ error_code: "forbidden", message: "Only organization owners and admins can see invoices" }, 403);
  const { results } = await c.env.PLATFORM_DB.prepare(`SELECT provider, plan_tier, amount_cents, currency, COALESCE(provider_event_at, recorded_at) AS paid_at
    FROM billing_plan_purchase_receipts WHERE purchase_scope='platform_plan' AND org_id=?
    ORDER BY COALESCE(provider_event_at, recorded_at) DESC, provider_event_id DESC LIMIT 51`).bind(orgId).all();
  return c.json({ data: (results ?? []).slice(0, 50), has_more: (results ?? []).length > 50 }, 200, { "cache-control": "private, no-store" });
});

// The card and billing page of one product user's own subscription. Spaces verifies the person first.
app.use("/internal/product-user-portal", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
app.post("/internal/product-user-portal", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ product_id?: string; end_user_id?: string }>().catch(() => ({} as { product_id?: string; end_user_id?: string }));
  if (!tenantId || !body.product_id || !body.end_user_id) throw badRequest("product_id and end_user_id are required");
  const sub = await c.env.PLATFORM_DB.prepare(`SELECT s.provider, s.provider_customer_id FROM products p
    JOIN product_end_users u ON u.product_space_id=p.id
    JOIN product_user_subscriptions s ON s.product_id=p.id AND s.end_user_id=u.end_user_id
    WHERE p.id=? AND p.tenant_id=? AND p.status='active' AND u.end_user_id=? AND u.deleted_at IS NULL AND u.suspended_at IS NULL`)
    .bind(body.product_id, tenantId, body.end_user_id).first<{ provider: string | null; provider_customer_id: string | null }>();
  if (sub?.provider === "whop") {
    const { WHOP_CUSTOMER_ORDERS_URL } = await import("@naelao/billing-core");
    return c.json({ portal_url: WHOP_CUSTOMER_ORDERS_URL });
  }
  if (!sub?.provider_customer_id) return c.json({ error_code: "billing_profile_not_found" }, 404);
  if (!c.env.LEMON_SQUEEZY_API_KEY) return c.json({ error_code: "customer_billing_unavailable" }, 503);
  return c.json({ portal_url: await lemonSqueezyPortalUrl(c.env.LEMON_SQUEEZY_API_KEY, sub.provider_customer_id) });
});

// ── GET /billing/plans (P11 G1) ───────────────────────────────────────────────
// Display-only plan catalogue for the plans page. Prices and credits are not enforced here.
app.get("/billing/plans", (c) =>
  c.json({ payments_enabled: paymentsEnabled(c.env), topups: availableTopups(c.env), plans: Object.values(PLANS).map(p => ({ tier: p.tier, monthly_price_usd: p.monthlyPriceUsd,
    monthly_credits: p.monthlyCredits, max_parallel_workers: p.maxParallelWorkers, byok_only: p.byokOnly })) }));

// ── GET /billing/model-catalog (P11 G9) ───────────────────────────────────────
// Curated models with price per 1k tokens and the estimate for a typical task. Read-only, no auth.
app.get("/billing/model-catalog", (c) => c.json(buildModelCatalogPreview()));

// ── GET /billing/usage-alerts?thresholds=50,80,100 (P11 G1) ───────────────────
// Authenticated: reports which 50/80/100% usage alerts each plan metric has reached.
app.get("/billing/usage-alerts", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const raw = c.req.query("thresholds");
  const thresholds = normalizeUsageAlertThresholds(raw === undefined ? undefined
    : raw.split(",").map(v => Number(v.trim())));
  if (!thresholds) return c.json({ error_code: "invalid_thresholds", message: "Thresholds must be a non-empty subset of 50, 80, 100" }, 400);
  const sub = await c.env.PLATFORM_DB.prepare("SELECT plan_tier FROM subscriptions WHERE org_id = ?").bind(orgId).first<{ plan_tier: string }>();
  const planTier = sub?.plan_tier ?? "free";
  const metrics = ["spaces", "kb_docs", "api_calls"] as const;
  const quotas = await Promise.all(metrics.map(m => checkQuota(c.env.QUOTA_CACHE, c.env.PLATFORM_DB, orgId, m, planTier)));
  return c.json({
    plan_tier: planTier,
    thresholds,
    metrics: Object.fromEntries(metrics.map((m, i) => {
      const quota = quotas[i]!;
      return [m, { current: quota.current, limit: quota.limit,
        alerts: evaluateUsageAlerts({ current: quota.current, limit: quota.limit, thresholds }) }];
    })),
  });
});

// Owner/admin-only provider acceptance evidence for recent platform-plan dunning notices.
// This reports the email provider's response and never claims inbox delivery.
app.get("/billing/dunning-notifications", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) {
    return c.json({ error_code: "forbidden", message: "Only organization owners and admins can review billing notices" }, 403);
  }
  const result = await c.env.PLATFORM_DB.prepare(`
    SELECT notification_id, provider_outcome, attempt_count, last_http_status,
           provider_receipt_id, first_attempt_at, last_attempt_at, accepted_at
    FROM dunning_notification_attempts
    WHERE tenant_id=? AND subscription_scope='platform_subscription'
    ORDER BY last_attempt_at DESC, notification_id DESC LIMIT 50
  `).bind(orgId).all<{
    notification_id: string;
    provider_outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous";
    attempt_count: number;
    last_http_status: number | null;
    provider_receipt_id: string | null;
    first_attempt_at: string;
    last_attempt_at: string;
    accepted_at: string | null;
  }>();
  return c.json({ data: result.results ?? [] }, 200, { "cache-control": "private, no-store" });
});

// Owner/admin-only, tenant-scoped outcomes for queue and synchronous Notifications sends. Message
// bodies, recipients, webhook URLs and device tokens are never retained or returned here.
app.get("/billing/notification-deliveries", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) {
    return c.json({ error_code: "forbidden", message: "Only organization owners and admins can review notification outcomes" }, 403);
  }
  const result = await c.env.PLATFORM_DB.prepare(`
    SELECT notification_id,channel,provider,outcome,attempt_count,queue_attempts,last_http_status,
           provider_receipt_id,failure_code,last_attempt_at,accepted_at
    FROM notification_delivery_attempts
    WHERE tenant_id=?
    ORDER BY last_attempt_at DESC,notification_id DESC LIMIT 50
  `).bind(orgId).all<{
    notification_id: string;
    channel: string;
    provider: string;
    outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous" | "not_sent" | "dead_lettered" | "persisted";
    attempt_count: number;
    queue_attempts: number;
    last_http_status: number | null;
    provider_receipt_id: string | null;
    failure_code: string | null;
    last_attempt_at: string;
    accepted_at: string | null;
  }>();
  return c.json({ data: result.results ?? [] }, 200, { "cache-control": "private, no-store" });
});

// ── POST /billing/topup ───────────────────────────────────────────────────────
// Buy a pack of extra credits (one-time). The credits arrive with Whop's signed payment event.
app.post("/billing/topup", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) {
    return c.json({ error_code: "forbidden", message: "Only organization owners and admins can buy credits" }, 403);
  }
  const body = await c.req.json<{ credits?: number; success_url?: string }>().catch(() => null);
  if (!body?.success_url || typeof body.credits !== "number") throw badRequest("credits and success_url are required");
  const pack = availableTopups(c.env).find((item) => item.credits === body.credits);
  if (!pack) return c.json({ error_code: "topup_unavailable", message: "That credit pack is not for sale" }, 404);
  const { createWhopPlatformPlanCheckout } = await import("@naelao/billing-core");
  const { checkout_url } = await createWhopPlatformPlanCheckout(c.env.WHOP_API_KEY!, {
    planId: c.env[TOPUP_PLAN_ENV[pack.credits]!]!,
    redirectUrl: body.success_url,
    metadata: { kind: "credit_topup", org_id: orgId, credits: String(pack.credits) },
  }, c.env.WHOP_API_BASE);
  return c.json({ checkout_url, credits: pack.credits });
});

// D10.M11.3: whether bought credits carry on past a full window, and how much of them a month.
app.get("/billing/extra-usage", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!newPricing(c.env)) return c.json({ available: false });
  return c.json(await extraUsageView(c.env.PLATFORM_DB, orgId, ""));
});

/** No default amount: turning it on needs a limit the account chose. */
async function saveExtraUsage(db: D1Database, orgId: string, account: string, input: unknown): Promise<{ enabled: boolean }> {
  const body = input as { enabled?: unknown; monthly_limit_usd?: unknown } | null;
  const limit = body?.monthly_limit_usd;
  if (!body || typeof body.enabled !== "boolean" || (body.enabled && limit === undefined)
    || (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit) || limit < 1 || limit > 100_000))) {
    throw badRequest("enabled is required, and turning it on needs monthly_limit_usd between 1 and 100000");
  }
  const previous = await extraUsage(db, orgId, account);
  await setExtraUsage(db, orgId, body.enabled, typeof limit === "number" ? Math.round(limit * 1_000_000) : previous.monthlyLimitMicros ?? 0, account);
  return { enabled: body.enabled };
}

async function extraUsageView(db: D1Database, orgId: string, account: string) {
  const extra = await extraUsage(db, orgId, account);
  return { available: true, enabled: extra.enabled, monthly_limit_usd: extra.monthlyLimitMicros === null ? null : extra.monthlyLimitMicros / 1_000_000,
    spent_this_month_usd: extra.spentThisMonthMicros / 1_000_000, balance_credits: Math.floor(extra.balanceMicros / 10_000) };
}

// D10.M11.3 for a product's signed-up people. Spaces derives the person from verified session claims.
app.use("/internal/product-user-extra-usage", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
app.post("/internal/product-user-extra-usage", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ end_user_id?: unknown; action?: unknown; credits?: unknown; success_url?: unknown; enabled?: unknown; monthly_limit_usd?: unknown }>().catch(() => null);
  if (!tenantId || !body || typeof body.end_user_id !== "string") return c.json({ error_code: "bad_request" }, 400);
  const db = c.env.PLATFORM_DB;
  const person = await db.prepare(`SELECT 1 FROM products p JOIN product_end_users u ON u.product_space_id=p.id
      WHERE p.tenant_id=? AND u.end_user_id=? AND u.suspended_at IS NULL AND u.deleted_at IS NULL LIMIT 1`).bind(tenantId, body.end_user_id).first();
  if (!person) return c.json({ error_code: "product_account_not_found" }, 404);
  if (!newPricing(c.env)) return c.json({ available: false });
  if (body.action === "set") return c.json(await saveExtraUsage(db, tenantId, body.end_user_id, body));
  if (body.action === "buy") {
    const pack = availableTopups(c.env).find((item) => item.credits === body.credits);
    if (!pack || typeof body.success_url !== "string") return c.json({ error_code: "topup_unavailable", message: "That credit pack is not for sale" }, 404);
    const { createWhopPlatformPlanCheckout } = await import("@naelao/billing-core");
    const { checkout_url } = await createWhopPlatformPlanCheckout(c.env.WHOP_API_KEY!, {
      planId: c.env[TOPUP_PLAN_ENV[pack.credits]!]!, redirectUrl: body.success_url,
      metadata: { kind: "credit_topup", org_id: tenantId, end_user_id: body.end_user_id, credits: String(pack.credits) },
    }, c.env.WHOP_API_BASE);
    return c.json({ checkout_url, credits: pack.credits });
  }
  return c.json({ ...await extraUsageView(db, tenantId, body.end_user_id), topups: availableTopups(c.env) });
});

app.put("/billing/extra-usage", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) {
    return c.json({ error_code: "forbidden", message: "Only organization owners and admins can change extra usage" }, 403);
  }
  if (!newPricing(c.env)) return c.json({ error_code: "unavailable", message: "Extra usage is not available" }, 404);
  return c.json(await saveExtraUsage(c.env.PLATFORM_DB, orgId, "", await c.req.json<unknown>().catch(() => null)));
});

// ── POST /billing/checkout ────────────────────────────────────────────────────
app.post("/billing/checkout", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  if (!orgId)
    return c.json(
      { error_code: "unauthorized", message: "Missing tenant" },
      401
    );
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) {
    return c.json({ error_code: "forbidden", message: "Only organization owners and admins can change billing plans" }, 403);
  }

  const body = await c.req.json<{
    plan: "growth" | "business";
    success_url: string;
    /** Accepted for back-compat with existing clients; Lemon Squeezy checkouts have no
     *  cancel-redirect concept (the buyer just closes the hosted page), so it is unused. */
    cancel_url?: string;
  }>();

  if (!body.plan || !body.success_url) {
    throw badRequest("plan and success_url are required");
  }
  if (body.plan !== "growth" && body.plan !== "business") {
    throw badRequest("plan must be 'growth' or 'business'");
  }

  const variantId =
    body.plan === "growth"
      ? c.env.LEMON_SQUEEZY_GROWTH_VARIANT_ID
      : c.env.LEMON_SQUEEZY_BUSINESS_VARIANT_ID;

  // The buyer email prefills the checkout (same lookup the Stripe path used to do).
  const owner = await c.env.PLATFORM_DB.prepare(
    "SELECT u.email FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = ? LIMIT 1"
  )
    .bind(userId)
    .first<{ email: string }>();

  // Try Whop first (AUDIT_TODO.md AI-7 pivot — Naelao's own normal Whop seller account, not the
  // invite-gated Platforms API). Falls through to Lemon Squeezy, then the dev placeholder, when
  // Naelao's own Whop plan ids aren't configured.
  const whopPlanId = body.plan === "growth" ? c.env.WHOP_GROWTH_PLAN_ID : c.env.WHOP_BUSINESS_PLAN_ID;
  if (c.env.WHOP_API_KEY && whopPlanId) {
    const { createWhopPlatformPlanCheckout } = await import("@naelao/billing-core");
    try {
      const { checkout_url } = await createWhopPlatformPlanCheckout(c.env.WHOP_API_KEY, {
        planId: whopPlanId,
        redirectUrl: body.success_url,
        // metadata.kind="platform_plan" is what routes the resulting webhook to
        // recordPlatformPlanSubscription — same contract the LS path below uses.
        metadata: { kind: "platform_plan", org_id: orgId, plan: body.plan },
      }, c.env.WHOP_API_BASE);
      await recordCheckoutStarted(c.env.PLATFORM_DB, { tenantId: orgId, actorId: userId || null, resourceType: "org", resourceId: orgId, plan: body.plan });
      return c.json({ checkout_url, plan: body.plan, provider: "whop" });
    } catch (err) {
      console.warn(`[billing/checkout] Whop platform-plan checkout failed, falling back to LS: ${errorLabel(err)}`);
    }
  }

  // A simulated checkout must never make an unavailable provider look purchasable in a shared
  // environment. Local tests may opt in explicitly; staging and production always fail closed.
  if (!c.env.LEMON_SQUEEZY_API_KEY || !c.env.LEMON_SQUEEZY_STORE_ID || !variantId) {
    if (!isDevelopmentCheckoutAllowed({ environment: c.env.ENVIRONMENT, allowDevCheckouts: c.env.ALLOW_DEV_CHECKOUTS })) {
      console.warn("billing.checkout.provider_unavailable", { environment: c.env.ENVIRONMENT });
      return c.json({ error_code: "checkout_provider_unavailable", message: "Checkout is not configured for this environment" }, 503);
    }
    return c.json({
      checkout_url: `https://checkout.${c.env.PLATFORM_APEX ?? "naelao.com"}/dev/platform-plan/${body.plan}`,
      plan: body.plan,
      dev: true,
    });
  }

  const { LemonSqueezyProvider } = await import("@naelao/billing-core");
  const provider = new LemonSqueezyProvider({
    LEMON_SQUEEZY_API_KEY: c.env.LEMON_SQUEEZY_API_KEY,
    LEMON_SQUEEZY_STORE_ID: c.env.LEMON_SQUEEZY_STORE_ID,
  });
  // metadata.kind="platform_plan" is what routes the resulting subscription.* / payment.success
  // webhooks to recordPlatformPlanSubscription (lemon-squeezy.ts) — an ORG-level event with no
  // space to resolve, handled before the webhook's space-dispatch machinery.
  const { url } = await provider.createCheckout({
    spaceId: orgId, // no space involved — carries the org through custom.spaceId harmlessly
    variantOrPriceId: variantId,
    ...(owner?.email ? { customerEmail: owner.email } : {}),
    successUrl: body.success_url,
    metadata: { kind: "platform_plan", org_id: orgId, plan: body.plan },
  });

  await recordCheckoutStarted(c.env.PLATFORM_DB, { tenantId: orgId, actorId: userId || null, resourceType: "org", resourceId: orgId, plan: body.plan });
  return c.json({ checkout_url: url, plan: body.plan });
});

// Product end-users buy their own Space allowance. The Spaces Worker reaches this route with
// an HMAC token after it verifies the Product account; no shared team org plan is consulted.
app.use("/internal/product-user-checkout", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
app.post("/internal/product-user-checkout", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ product_id?: string; end_user_id?: string; plan?: string; success_url?: string }>();
  if (!tenantId || !body.product_id || !body.end_user_id || !body.success_url || !["growth", "business"].includes(body.plan ?? ""))
    throw badRequest("product_id, end_user_id, plan, and success_url are required");
  const account = await c.env.PLATFORM_DB.prepare(
    `SELECT p.id, u.email FROM products p JOIN product_end_users u ON u.product_space_id=p.id
     WHERE p.id=? AND p.tenant_id=? AND p.status='active' AND u.end_user_id=? AND u.suspended_at IS NULL AND u.deleted_at IS NULL`
  ).bind(body.product_id, tenantId, body.end_user_id).first<{ id: string; email: string | null }>();
  if (!account) return c.json({ error_code: "product_account_not_found" }, 404);
  const plan = body.plan as "growth" | "business";
  const variantId = plan === "growth" ? c.env.LEMON_SQUEEZY_CUSTOMER_GROWTH_VARIANT_ID : c.env.LEMON_SQUEEZY_CUSTOMER_BUSINESS_VARIANT_ID;
  const custom = { kind: "product_user_plan", product_id: account.id, end_user_id: body.end_user_id, plan };
  const whopPlanId = plan === "growth" ? c.env.WHOP_CUSTOMER_GROWTH_PLAN_ID : c.env.WHOP_CUSTOMER_BUSINESS_PLAN_ID;
  const started = () => recordCheckoutStarted(c.env.PLATFORM_DB,
    { tenantId, actorId: body.end_user_id!, resourceType: "product_user", resourceId: body.end_user_id!, plan });
  if (c.env.WHOP_API_KEY && whopPlanId) {
    const { createWhopPlatformPlanCheckout } = await import("@naelao/billing-core");
    const result = await createWhopPlatformPlanCheckout(c.env.WHOP_API_KEY, { planId: whopPlanId,
      redirectUrl: body.success_url, metadata: custom }, c.env.WHOP_API_BASE);
    await started();
    return c.json({ checkout_url: result.checkout_url, plan, provider: "whop" });
  }
  if (!c.env.LEMON_SQUEEZY_API_KEY || !c.env.LEMON_SQUEEZY_STORE_ID || !variantId)
    return c.json({ error_code: "customer_billing_unavailable" }, 503);
  const { LemonSqueezyProvider } = await import("@naelao/billing-core");
  const provider = new LemonSqueezyProvider({ LEMON_SQUEEZY_API_KEY: c.env.LEMON_SQUEEZY_API_KEY, LEMON_SQUEEZY_STORE_ID: c.env.LEMON_SQUEEZY_STORE_ID });
  const result = await provider.createCheckout({ spaceId: account.id, variantOrPriceId: variantId,
    ...(account.email ? { customerEmail: account.email } : {}), successUrl: body.success_url, metadata: custom });
  await started();
  return c.json({ checkout_url: result.url, plan, provider: "lemon_squeezy" });
});

// Product-account subscription state, dunning queue handoff, and recent provider outcomes. Spaces
// derives the product/end-user pair from verified session claims and calls this route with tenant
// HMAC; this route never accepts browser credentials or returns provider IDs, recipients, or raw receipts.
app.use("/internal/product-user-billing-status", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
app.post("/internal/product-user-billing-status", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ product_id?: string; end_user_id?: string }>().catch(() => ({} as { product_id?: string; end_user_id?: string }));
  if (!tenantId || !body.product_id || !/^[A-Za-z0-9_-]{1,128}$/.test(body.product_id)
      || !body.end_user_id || !/^[A-Za-z0-9_-]{1,128}$/.test(body.end_user_id)) {
    return c.json({ error_code: "bad_request" }, 400);
  }
  const account = await c.env.PLATFORM_DB.prepare(`
    SELECT s.plan_tier,s.status,s.current_period_end,s.provider,s.provider_subscription_id
    FROM products p JOIN product_end_users u ON u.product_space_id=p.id
    LEFT JOIN product_user_subscriptions s ON s.product_id=p.id AND s.end_user_id=u.end_user_id
    WHERE p.id=? AND p.tenant_id=? AND p.status='active'
      AND u.end_user_id=? AND u.deleted_at IS NULL AND u.suspended_at IS NULL
  `).bind(body.product_id, tenantId, body.end_user_id)
    .first<{ plan_tier: string | null; status: string | null; current_period_end: string | null; provider: string | null; provider_subscription_id: string | null }>();
  if (!account) return c.json({ error_code: "product_account_not_found" }, 404);

  let notifications: Array<{ provider_outcome: string; attempt_count: number; last_attempt_at: string; accepted_at: string | null }> = [];
  let dispatches: Array<{ status: "pending" | "leased" | "sent"; attempt_count: number; updated_at: string; sent_at: string | null }> = [];
  const purchaseResult = await c.env.PLATFORM_DB.prepare(`
    SELECT r.provider,r.plan_tier,r.amount_cents,r.currency,COALESCE(r.provider_event_at,r.recorded_at) AS purchased_at
    FROM billing_plan_purchase_receipts r JOIN products p ON p.id=r.product_id AND p.tenant_id=? AND p.status='active'
    WHERE r.purchase_scope='product_user_plan' AND r.product_id=? AND r.end_user_id=?
    ORDER BY COALESCE(r.provider_event_at,r.recorded_at) DESC,r.recorded_at DESC,r.provider_event_id DESC
    LIMIT 11
  `).bind(tenantId, body.product_id, body.end_user_id)
    .all<{ provider: "lemon_squeezy" | "whop"; plan_tier: "growth" | "business"; amount_cents: number; currency: string; purchased_at: string }>();
  const purchaseRows = purchaseResult.results ?? [];
  const purchasesHaveMore = purchaseRows.length > 10;
  const purchases = purchaseRows.slice(0, 10).map(row => ({ provider: row.provider, plan_tier: row.plan_tier,
    amount_cents: row.amount_cents, currency: row.currency, purchased_at: row.purchased_at }));
  if (account.provider && account.provider_subscription_id) {
    const result = await c.env.PLATFORM_DB.prepare(`
      SELECT d.provider_outcome,d.attempt_count,d.last_attempt_at,d.accepted_at
      FROM dunning_notification_attempts d
      WHERE d.tenant_id=? AND d.subscription_scope='product_user_subscription'
        AND d.product_id=? AND d.end_user_id=?
        AND d.subscription_provider=? AND d.provider_subscription_id=?
      ORDER BY d.last_attempt_at DESC,d.notification_id DESC LIMIT 10
    `).bind(tenantId, body.product_id, body.end_user_id, account.provider, account.provider_subscription_id)
      .all<{ provider_outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous"; attempt_count: number; last_attempt_at: string; accepted_at: string | null }>();
    notifications = result.results ?? [];

    const dispatchResult = await c.env.PLATFORM_DB.prepare(`
      SELECT o.status,o.attempt_count,o.updated_at,o.sent_at
      FROM billing_dunning_outbox o
      WHERE o.tenant_id=? AND o.provider=? AND o.subscription_id=?
        AND CASE WHEN json_valid(o.payload_json) THEN json_extract(o.payload_json,'$.scope') ELSE '' END='product_user_subscription'
        AND CASE WHEN json_valid(o.payload_json) THEN json_extract(o.payload_json,'$.productId') ELSE '' END=?
        AND CASE WHEN json_valid(o.payload_json) THEN json_extract(o.payload_json,'$.endUserId') ELSE '' END=?
      ORDER BY o.created_at DESC,o.workflow_id DESC LIMIT 10
    `).bind(tenantId, account.provider, account.provider_subscription_id, body.product_id, body.end_user_id)
      .all<{ status: "pending" | "leased" | "sent"; attempt_count: number; updated_at: string; sent_at: string | null }>();
    dispatches = dispatchResult.results ?? [];
  }
  return c.json({
    subscription: account.status ? { plan_tier: account.plan_tier, status: account.status, current_period_end: account.current_period_end } : null,
    notifications,
    dispatches,
    purchase_history: { purchases, has_more: purchasesHaveMore },
  }, 200, { "cache-control": "private, no-store" });
});

// ── POST /billing/portal ──────────────────────────────────────────────────────
// Lemon Squeezy's hosted customer portal (subscription management / cancel / update card), OR
// Whop's fixed self-serve orders page when the org's active subscription is Whop-backed — Whop
// has no API-mintable per-customer portal session (see whop-platform-plan.ts's header), so this
// branch just returns that fixed URL rather than a personalized one.
app.post("/billing/portal", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId)
    return c.json(
      { error_code: "unauthorized", message: "Missing tenant" },
      401
    );
  if (!isOrgBillingAdmin(c.req.header("x-naelao-role"))) {
    return c.json({ error_code: "forbidden", message: "Only organization owners and admins can manage billing" }, 403);
  }

  const sub = await c.env.PLATFORM_DB.prepare(
    "SELECT ls_customer_id, whop_customer_id FROM subscriptions WHERE org_id = ?"
  )
    .bind(orgId)
    .first<{ ls_customer_id: string | null; whop_customer_id: string | null }>();

  if (sub?.whop_customer_id && !sub?.ls_customer_id) {
    const { WHOP_CUSTOMER_ORDERS_URL } = await import("@naelao/billing-core");
    return c.json({ portal_url: WHOP_CUSTOMER_ORDERS_URL, provider: "whop" });
  }

  const customerId = sub?.ls_customer_id;
  if (!customerId) {
    throw notFound("Billing profile (subscribe to a plan first)");
  }
  if (!c.env.LEMON_SQUEEZY_API_KEY) {
    return c.json({ error_code: "billing_unavailable", message: "Lemon Squeezy is not configured" }, 503);
  }

  return c.json({ portal_url: await lemonSqueezyPortalUrl(c.env.LEMON_SQUEEZY_API_KEY, customerId) });
});

// ── POST /billing/usage ───────────────────────────────────────────────────────
// Internal route — called by other workers via service binding. P0-3: this had NO auth gate at
// all despite its own "internal route" comment, AND trusted a client-supplied body.org_id for
// the actual write — so a legitimately-authenticated caller for tenant A could post
// {org_id: "tenant-B", quantity: 999999999} and pollute tenant B's usage_events, potentially
// tripping tenant B's quota AND triggering a fake Stripe metering event against their
// subscription (see the BILLING_EVENTS enqueue below). Confirmed zero production callers exist
// today (grepped the whole repo) — not actively exploited, but the first real caller
// (NaelaoAgentDO's llm_tokens recording, P0-3) must not inherit this. Gated with the same
// requireInternalHmac every other internal-only route in this file uses, and the org to record
// against is now the VERIFIED x-naelao-tenant-id header (the only field the HMAC signature
// actually covers), never the request body.
app.use("/billing/usage", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));

async function billingQaSeedAllowed(c: { req: { raw: Request; header: (name: string) => string | undefined }; env: BillingEnv }, tenantId: string): Promise<boolean> {
  return await verifyQaSeedRequest(c.req.raw, tenantId, {
    environment: c.env.ENVIRONMENT,
    enabled: c.env.QA_SEED_ENABLED,
    secret: c.env.QA_SEED_SECRET,
    platformSecret: c.env.PLATFORM_SECRET,
  }) && await isQaLabTenant(c.env.PLATFORM_DB, tenantId);
}

const QA_SEED_BATCH_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const QA_SEED_ROW_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

app.post("/internal/qa/seed/usage-rows", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!await billingQaSeedAllowed(c, tenantId)) return c.json({ error_code: "not_found" }, 404);
  const body = await c.req.json().catch(() => null) as {
    seed_batch_id?: unknown;
    space_id?: unknown;
    rows?: unknown;
  } | null;
  if (!body || typeof body.seed_batch_id !== "string" || !QA_SEED_BATCH_ID.test(body.seed_batch_id)
    || typeof body.space_id !== "string" || !Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 500) {
    return c.json({ error_code: "invalid_qa_seed_batch" }, 400);
  }
  const seedBatchId = body.seed_batch_id;
  const spaceId = body.space_id;
  const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id=? AND tenant_id=? AND status='active'")
    .bind(spaceId, tenantId).first<{ id: string }>();
  if (!space) return c.json({ error_code: "qa_seed_space_not_found" }, 404);
  const now = Date.now();
  const seen = new Set<string>();
  const rows: Array<{ row_id: string; event_type: "api_call" | "llm_tokens"; quantity: number; recorded_at: string }> = [];
  for (const raw of body.rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error_code: "invalid_qa_seed_row" }, 400);
    const row = raw as Record<string, unknown>;
    if (typeof row.row_id !== "string" || !QA_SEED_ROW_ID.test(row.row_id) || seen.has(row.row_id)
      || (row.event_type !== "api_call" && row.event_type !== "llm_tokens")
      || !Number.isSafeInteger(row.quantity) || (row.quantity as number) < 1 || (row.quantity as number) > 5000
      || typeof row.recorded_at !== "string") return c.json({ error_code: "invalid_qa_seed_row" }, 400);
    const recorded = Date.parse(row.recorded_at);
    if (!Number.isFinite(recorded) || recorded > now || new Date(recorded).toISOString() !== row.recorded_at) {
      return c.json({ error_code: "invalid_qa_seed_timestamp" }, 400);
    }
    seen.add(row.row_id);
    rows.push({ row_id: row.row_id, event_type: row.event_type, quantity: row.quantity as number, recorded_at: row.recorded_at });
  }
  const events = await Promise.all(rows.map(async (row) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${tenantId}:qa:${seedBatchId}:${row.row_id}`));
    const eventHash = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return {
      id: `qa:${eventHash}`,
      orgId: tenantId,
      spaceId,
      eventType: row.event_type,
      quantity: row.quantity,
      recordedAt: row.recorded_at,
      eventHash,
      schemaVersion: 2,
      unit: row.event_type === "api_call" ? "invocations" : "tokens",
      rateCardVersion: RATE_CARD_VERSION,
      payerKind: "unknown",
      decision: "not_billable",
      seedBatchId,
    };
  }));
  const result = await insertUsageEventRows(c.env.PLATFORM_DB, events);
  if (result.inserted && rows.some((row) => row.event_type === "api_call")) {
    await recordUsageEvent(c.env.QUOTA_CACHE, tenantId, "api_calls");
  }
  return c.json({ seed_batch_id: seedBatchId, ...result });
});

app.post("/internal/qa/unseed", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!await billingQaSeedAllowed(c, tenantId)) return c.json({ error_code: "not_found" }, 404);
  const body = await c.req.json().catch(() => null) as { seed_batch_id?: unknown } | null;
  if (!body || typeof body.seed_batch_id !== "string" || !QA_SEED_BATCH_ID.test(body.seed_batch_id)) {
    return c.json({ error_code: "invalid_qa_seed_batch" }, 400);
  }
  const result = await c.env.PLATFORM_DB.prepare("DELETE FROM usage_events WHERE org_id=? AND seed_batch_id=?")
    .bind(tenantId, body.seed_batch_id).run();
  if (result.meta.changes > 0) await recordUsageEvent(c.env.QUOTA_CACHE, tenantId, "api_calls");
  return c.json({ seed_batch_id: body.seed_batch_id, deleted: result.meta.changes });
});

/** B2: meters that are recorded today but have no approved price (rate card `priced: false`, or no entry at all). They are stamped
 *  with the rate card version and cost_credits = 0 so the ledger shows "recorded, not charged" instead of a null cost. */
const UNPRICED_RECORDED_EVENT_TYPES = new Set([
  "storage_bytes_written", "storage_bytes_deleted", "connector_calls", "browser_minutes", "browser_snapshots",
  "voice_minutes", "email_sends", "stt_seconds", "tts_characters", "knowledge_website_refresh_invocation", "platform_connector_key",
]);

app.post("/billing/usage", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);

  const body = await c.req.json<{
    space_id?: string;
    user_id?: string;
    event_type: string;
    quantity?: number;
    schema_version?: number;
    unit?: "tokens" | "credits" | "milliseconds" | "bytes" | "messages" | "invocations" | "units";
    rate_card_version?: string;
    cost_credits?: number;
    charge_micros?: number;
    provider_cost_micros?: number;
    price_status?: "priced" | "unpriced" | "estimated" | "missing";
    project_id?: string;
    chat_id?: string;
    payer_id?: string;
    originator_user_id?: string;
    installation_id?: string;
    run_id?: string;
    model_id?: string;
    provider?: string;
    connector_provider?: string;
    runtime_tier?: number;
    /** Opaque irreversible digest only; never send provider contact IDs to this ledger. */
    subject_hash?: string;
    service_identity_id?: string;
    service_authorization_revision?: string;
    payer_kind?: "plan_quota" | "platform" | "unknown";
    decision?: "allowed" | "denied" | "charged" | "released" | "failed" | "not_billable";
    /** MS-48: MS-16 unit rows are charged inside the run settlement; persisted in metadata_json so nothing is counted twice. */
    priced_in_settlement?: boolean;
    price_version?: string;
    /** B2: provider-reported split of an LLM row; `quantity` stays the total. */
    input_tokens?: number;
    output_tokens?: number;
    /** B2: a dynamic-price run settled at 0 credits because no fresh price evidence existed. Never charged later; visibility only. */
    price_missing?: boolean;
    /** Admission ceiling saved with a deferred project/service LLM event for safe late pricing. */
    price_cap_micros?: number;
    // G-AN09: Caller may supply an idempotency key; if absent, one is computed
    idempotency_key?: string;
  }>().catch(() => null);

  if (!body || typeof body.event_type !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(body.event_type)) return c.json({ error_code: "invalid_usage_event" }, 400);

  const quantity = body.quantity ?? 1;
  const schemaVersion = body.schema_version ?? 1;
  const units = new Set(["tokens", "credits", "milliseconds", "bytes", "messages", "invocations", "units"]);
  const unit = body.unit ?? (body.event_type === "llm_tokens" ? "tokens" : body.event_type === "infra_credits" ? "credits" : "units");
  if (!Number.isSafeInteger(quantity) || quantity < 0 || ![1, 2].includes(schemaVersion)
    || !units.has(unit) || (schemaVersion === 2 && (!body.unit || !body.idempotency_key))
    || (body.idempotency_key !== undefined && (typeof body.idempotency_key !== "string" || body.idempotency_key.length < 1 || body.idempotency_key.length > 200))
    || (body.cost_credits !== undefined && (!Number.isSafeInteger(body.cost_credits) || body.cost_credits < 0))
    || (body.cost_credits !== undefined && body.charge_micros === undefined && body.price_missing !== true && body.cost_credits > Number.MAX_SAFE_INTEGER / 10_000)
    || (body.charge_micros !== undefined && (!Number.isSafeInteger(body.charge_micros) || body.charge_micros < 0))
    || (body.provider_cost_micros !== undefined && (!Number.isSafeInteger(body.provider_cost_micros) || body.provider_cost_micros < 0))
    || (body.provider_cost_micros !== undefined && body.charge_micros === undefined)
    || (body.price_status !== undefined && !["priced", "unpriced", "estimated", "missing"].includes(body.price_status))
    || (body.price_status === "unpriced" && (body.charge_micros !== 0 || body.provider_cost_micros !== undefined))
    || (body.price_missing === true && body.charge_micros !== undefined)
    || (body.price_cap_micros !== undefined && (!Number.isSafeInteger(body.price_cap_micros) || body.price_cap_micros < 1 || body.price_missing !== true))
    || (body.subject_hash !== undefined && !/^[a-f0-9]{64}$/.test(body.subject_hash))
    || (body.rate_card_version !== undefined && (body.rate_card_version.length < 1 || body.rate_card_version.length > 80))
    || (body.project_id !== undefined && body.project_id.length > 128)
    || (body.chat_id !== undefined && (typeof body.chat_id !== "string" || body.chat_id.length < 1 || body.chat_id.length > 160))
    || (body.payer_id !== undefined && (typeof body.payer_id !== "string" || body.payer_id.length < 1 || body.payer_id.length > 160))
    || (body.originator_user_id !== undefined && (typeof body.originator_user_id !== "string" || body.originator_user_id.length < 1 || body.originator_user_id.length > 160))
    || ((body.payer_kind === "platform" || body.payer_kind === "plan_quota") && body.payer_id !== undefined && body.payer_id !== orgId)
    || (body.installation_id !== undefined && body.installation_id.length > MAX_INSTALLATION_ID)
    || (body.run_id !== undefined && body.run_id.length > 160)
    || (body.provider !== undefined && (body.provider.length < 1 || body.provider.length > 80))
    || (body.model_id !== undefined && (body.model_id.length < 1 || body.model_id.length > 160))
    || (body.connector_provider !== undefined && (body.connector_provider.length < 1 || body.connector_provider.length > 80))
    || (body.runtime_tier !== undefined && (!Number.isInteger(body.runtime_tier) || body.runtime_tier < 1 || body.runtime_tier > 6))
    || (body.priced_in_settlement !== undefined && typeof body.priced_in_settlement !== "boolean")
    || (body.input_tokens !== undefined && (!Number.isSafeInteger(body.input_tokens) || body.input_tokens < 0))
    || (body.output_tokens !== undefined && (!Number.isSafeInteger(body.output_tokens) || body.output_tokens < 0))
    || (body.price_missing !== undefined && typeof body.price_missing !== "boolean")
    || (body.price_version !== undefined && (typeof body.price_version !== "string" || body.price_version.length < 1 || body.price_version.length > 80))) {
    return c.json({ error_code: "invalid_usage_event" }, 400);
  }
  // Persist only the approved settlement, price-version and deferred-price metadata fields.
  const metadataJson = body.priced_in_settlement !== undefined || body.price_version !== undefined || body.price_missing !== undefined || body.price_cap_micros !== undefined
    ? JSON.stringify({ ...(body.priced_in_settlement !== undefined ? { priced_in_settlement: body.priced_in_settlement } : {}),
      ...(body.price_version !== undefined ? { price_version: body.price_version } : {}),
      ...(body.price_missing !== undefined ? { price_missing: body.price_missing } : {}),
      ...(body.price_cap_micros !== undefined ? { price_cap_micros: body.price_cap_micros } : {}) })
    : null;
  if ((body.service_identity_id === undefined) !== (body.service_authorization_revision === undefined)
    || (body.service_identity_id !== undefined && (!/^scheduled_job:[A-Za-z0-9_-]{1,128}$/.test(body.service_identity_id)
      || typeof body.service_authorization_revision !== "string" || body.service_authorization_revision.length < 1
      || body.service_authorization_revision.length > 128))) return c.json({ error_code: "invalid_service_attribution" }, 400);
  await attributeScheduledRun(c.env.PLATFORM_DB, orgId, body);
  if (newPricing(c.env) && (body.event_type === "infra_credits" || body.event_type === "web_search")) {
    // One isolate run or workflow step is sent rounded up to a whole credit, 20 to 100 times its price. That did
    // no harm to a separate allowance; out of the usage windows it would cost more than the model's answer.
    if (body.event_type === "infra_credits" && quantity === 1 && body.provider === undefined && body.runtime_tier !== 5) {
      body.charge_micros = body.runtime_tier ? chargeMicrosFromProviderCost(RATE_CARD.isolate_run.unitCostUsd, RATE_CARD.isolate_run.margin)
        : chargeMicrosFromProviderCost(RATE_CARD.workflow_step.unitCostUsd, RATE_CARD.workflow_step.margin);
    }
    await attributeSpaceOwner(c.env.PLATFORM_DB, orgId, body.space_id, body);
    // Use with no hold before it still starts the 5-hour window it is counted in.
    const scope = await quotaScope(c.env.PLATFORM_DB, orgId, body.originator_user_id ?? body.user_id);
    await usageWindows(c.env.PLATFORM_DB, orgId, scope && "person" in scope ? scope.person : "", "free", true);
    // A search is recorded at what it costs us; the new pricing charges it at cost plus the margin.
    if (body.event_type === "web_search" && body.provider_cost_micros) {
      body.charge_micros = chargeMicrosFromProviderCost(body.provider_cost_micros / 1_000_000);
      body.payer_kind = "plan_quota";
      body.decision = "charged";
    }
  }
  const unpricedRecorded = body.cost_credits === undefined && body.charge_micros === undefined
    && body.provider_cost_micros === undefined && body.priced_in_settlement === undefined
    && UNPRICED_RECORDED_EVENT_TYPES.has(body.event_type);
  const recordedRateCardVersion = body.rate_card_version ?? body.price_version ?? RATE_CARD_VERSION;
  const recordedChargeMicros = body.charge_micros ?? (body.price_missing === true ? undefined
    : unpricedRecorded ? 0 : body.cost_credits !== undefined ? body.cost_credits * 10_000 : undefined);
  const recordedCostCredits = undefined;
  const recordedPriceStatus = body.price_status ?? (unpricedRecorded ? "unpriced" : body.price_missing === true ? "missing"
    : recordedChargeMicros !== undefined || body.priced_in_settlement === true ? "priced" : undefined);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  // G-AN09: Compute stable event hash for idempotency.
  // Truncate timestamp to the minute so retries within the same minute are deduplicated.
  // Format: sha256(org_id:space_id:user_id:event_type:YYYY-MM-DDTHH:MM)
  let eventHash: string | null = null;
  if (body.idempotency_key) {
    // Caller-supplied key takes precedence, but uniqueness is tenant-scoped: the same run or
    // event identifier in two organizations must never cause one tenant's usage row to suppress
    // the other's.
    const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${orgId}:${body.idempotency_key}`));
    eventHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");
  } else {
    const minuteBucket = now.slice(0, 16); // "YYYY-MM-DDTHH:MM"
    const hashInput = `${orgId}:${body.space_id ?? ""}:${body.user_id ?? ""}:${body.event_type}:${minuteBucket}`;
    const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(hashInput));
    eventHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");
  }

  // G-AN09: INSERT OR IGNORE on event_hash — if duplicate, silently skip (idempotent)
  const result = await insertUsageEventRow(c.env.PLATFORM_DB, {
    id,
    orgId,
    spaceId: body.space_id,
    eventType: body.event_type,
    quantity,
    recordedAt: now,
    eventHash,
    schemaVersion,
    unit,
    rateCardVersion: recordedRateCardVersion,
    costCredits: recordedCostCredits,
    chargeMicros: recordedChargeMicros,
    providerCostMicros: body.provider_cost_micros,
    priceStatus: recordedPriceStatus,
    projectId: body.project_id,
    chatId: body.chat_id,
    payerId: body.payer_kind === "platform" || body.payer_kind === "plan_quota" ? orgId : body.payer_id,
    originatorUserId: body.originator_user_id ?? body.user_id,
    installationId: body.installation_id,
    runId: body.run_id,
    provider: body.provider,
    modelId: body.model_id,
    connectorProvider: body.connector_provider,
    runtimeTier: body.runtime_tier,
    subjectHash: body.subject_hash,
    payerKind: body.payer_kind,
    decision: body.decision,
    serviceIdentityId: body.service_identity_id,
    serviceAuthorizationRevision: body.service_authorization_revision,
    metadataJson,
    inputTokens: body.input_tokens,
    outputTokens: body.output_tokens,
  });

  // Resolve the canonical row by tenant-scoped event hash so retries repair the wallet journal
  // even though this generic ingestion route assigns a fresh candidate row ID on each attempt.
  if (["llm_tokens", "project_llm_tokens", "decision_tokens", "stt_seconds", "infra_credits", "web_search"].includes(body.event_type)) {
    const canonical = await c.env.PLATFORM_DB.prepare("SELECT id FROM usage_events WHERE org_id=? AND event_hash=?")
      .bind(orgId, eventHash).first<{ id: string }>();
    if (canonical) await afterPlanUsage(c.env, orgId, canonical.id);
  }

  // If INSERT was ignored (duplicate), return success without re-enqueuing
  if (!result.inserted) {
    return c.json({ recorded: false, deduplicated: true, id }, 200);
  }

  // F12: invalidate the KV quota cache instead of incrementing it — the next checkQuota call
  // recomputes fresh from D1's atomic COUNT/SUM aggregate rather than trusting a number a
  // concurrent writer could have raced.
  if (body.event_type === "api_call") {
    await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "api_calls");
  } else if (body.event_type === "kb_doc") {
    await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "kb_docs");
  } else if (body.event_type === "llm_tokens" && (schemaVersion === 1 || body.payer_kind === "plan_quota")) {
    await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "llm_tokens");
  } else if (body.event_type === "infra_credits" && (schemaVersion === 1 || ["plan_quota", "platform", "unknown"].includes(body.payer_kind ?? ""))) {
    await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "infra_credits");
  }

  // Only plan/platform usage is forwarded to subscription metering.
  // `not_billable` rows (for example Space BYOK OpenRouter tokens, which the customer's own key pays
  // for) are ledger-only: they must never reach subscription metering.
  if ((schemaVersion === 1 || body.payer_kind === "plan_quota" || body.payer_kind === "platform" || body.payer_kind === "unknown")
    && body.decision !== "not_billable" && body.event_type !== "web_search") await tracedQueue(c.env.BILLING_EVENTS).send({
    type: "meter",
    org_id: orgId,
    space_id: body.space_id,
    event_type: body.event_type,
    quantity,
    event_id: id,
    event_hash: eventHash,
    recorded_at: now,
    schema_version: schemaVersion,
    unit,
    ...(recordedRateCardVersion ? { rate_card_version: recordedRateCardVersion } : {}),
    ...(recordedCostCredits !== undefined ? { cost_credits: recordedCostCredits } : {}),
    ...(recordedChargeMicros !== undefined ? { charge_micros: recordedChargeMicros } : {}),
    ...(body.provider_cost_micros !== undefined ? { provider_cost_micros: body.provider_cost_micros } : {}),
    ...(recordedPriceStatus !== undefined ? { price_status: recordedPriceStatus } : {}),
    ...(body.project_id ? { project_id: body.project_id } : {}),
    ...(body.chat_id ? { chat_id: body.chat_id } : {}),
    ...(body.payer_kind === "platform" || body.payer_kind === "plan_quota" ? { payer_id: orgId } : body.payer_id ? { payer_id: body.payer_id } : {}),
    ...((body.originator_user_id ?? body.user_id) ? { originator_user_id: body.originator_user_id ?? body.user_id } : {}),
    ...(body.installation_id ? { installation_id: body.installation_id } : {}),
    ...(body.run_id ? { run_id: body.run_id } : {}),
    ...(body.provider ? { provider: body.provider } : {}),
    ...(body.model_id ? { model_id: body.model_id } : {}),
    ...(body.connector_provider ? { connector_provider: body.connector_provider } : {}),
    ...(body.runtime_tier !== undefined ? { runtime_tier: body.runtime_tier } : {}),
    ...(body.subject_hash ? { subject_hash: body.subject_hash } : {}),
    ...(body.payer_kind ? { payer_kind: body.payer_kind } : {}),
    ...(body.decision ? { decision: body.decision } : {}),
  });

  return c.json({ recorded: true, id }, 201);
});

// ── Workflow budget holds ───────────────────────────────────────────────────
// A workflow's declared budget is held before its durable instance starts. The conditional
// INSERT accounts for both recorded monthly infra usage and unexpired holds in one D1 statement,
// so two concurrent dispatches cannot both consume the same remaining allowance.
app.use("/internal/workflows/budget/*", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.use("/internal/managed-services/credits/*", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));

// Holds estimated builder LLM tokens before provider dispatch so concurrent Space Assistant
// runs share the same day/week/month quota envelope. Holds are separate from usage_events and
// only actual post-run token counts become billable usage.
app.use("/internal/usage/llm-tokens/reservations/*", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.use("/internal/decisions/reservations/*", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.use("/internal/credits/ledger/*", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));

app.post("/internal/credits/ledger/entries", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{
    id?: string; payer_kind?: CreditPayerKind; payer_id?: string; entry_type?: CreditEntryType; delta_credits?: number;
    idempotency_key?: string; usage_event_id?: string; related_entry_id?: string; source_kind?: "plan" | "topup";
    expires_at?: string; created_at?: string;
  }>().catch(() => null);
  if (!orgId || !body?.id || !body.payer_kind || !body.payer_id || !body.entry_type || body.delta_credits === undefined || !body.idempotency_key)
    return c.json({ error_code: "bad_request" }, 400);
  try {
    const result = await appendCreditLedgerEntry(c.env.PLATFORM_DB, {
      id: body.id, payerKind: body.payer_kind, payerId: body.payer_id, entryType: body.entry_type,
      deltaCredits: body.delta_credits, idempotencyKey: body.idempotency_key, usageEventId: body.usage_event_id,
      relatedEntryId: body.related_entry_id, sourceKind: body.source_kind, overdraftAllowed: false, expiresAt: body.expires_at,
      createdAt: body.created_at,
    });
    return c.json(result, result.inserted ? 201 : 200);
  } catch (error) {
    const code = error instanceof Error ? error.message : "credit_ledger_write_failed";
    if (code === "credit_ledger_idempotency_conflict") return c.json({ error_code: code }, 409);
    if (code === "credit_refund_invalid") return c.json({ error_code: code }, 400);
    if (code.startsWith("credit_ledger_") && !code.includes("insufficient"))
      return c.json({ error_code: code }, 400);
    if (code.includes("credit_balance_insufficient")) return c.json({ error_code: code }, 402);
    if (code.includes("credit_bucket_insufficient")) return c.json({ error_code: code }, 402);
    throw error;
  }
});

app.post("/internal/credits/ledger/reservations", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ reservation_id?: string; payer_kind?: CreditPayerKind; payer_id?: string; credits?: number; expires_at?: string;
    group_id?: string; caller_id?: string }>().catch(() => null);
  if (!orgId || !body?.reservation_id || !body.payer_kind || !body.payer_id || body.credits === undefined || !body.expires_at)
    return c.json({ error_code: "bad_request" }, 400);
  try {
    const result = await reserveCreditLedgerCredits(c.env.PLATFORM_DB, { reservationId: body.reservation_id, payerKind: body.payer_kind,
      payerId: body.payer_id, credits: body.credits, expiresAt: body.expires_at,
      ...(body.group_id !== undefined ? { groupId: body.group_id } : {}), ...(body.caller_id !== undefined ? { callerId: body.caller_id } : {}) });
    return c.json(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    const code = error instanceof Error ? error.message : "credit_reservation_failed";
    if (code.includes("credit_balance_insufficient")) return c.json({ error_code: code }, 402);
    if (code.includes("credit_group_pool_caller_cap")) return c.json({ error_code: code }, 402);
    if (code.includes("credit_group_pool_unavailable")) return c.json({ error_code: code }, 402);
    if (code.includes("credit_bucket_insufficient")) return c.json({ error_code: code }, 402);
    if (code.includes("conflict") || code.includes("not_held")) return c.json({ error_code: code }, 409);
    if (code.startsWith("credit_group_pool_")) return c.json({ error_code: code }, 400);
    if (code.startsWith("credit_reservation_")) return c.json({ error_code: code }, 400);
    throw error;
  }
});

app.post("/internal/credits/ledger/reservations/:reservationId/settle", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ actual_credits?: number; usage_event_id?: string }>().catch(() => null);
  if (!orgId || !body || body.actual_credits === undefined) return c.json({ error_code: "bad_request" }, 400);
  try {
    const result = await settleCreditLedgerReservation(c.env.PLATFORM_DB, { reservationId: c.req.param("reservationId"),
      actualCredits: body.actual_credits, usageEventId: body.usage_event_id });
    return c.json(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    const code = error instanceof Error ? error.message : "credit_settlement_failed";
    if (code === "credit_reservation_not_found") return c.json({ error_code: code }, 404);
    if (code.includes("conflict") || code.includes("not_held") || code.includes("exceeds")) return c.json({ error_code: code }, 409);
    if (code.endsWith("_invalid")) return c.json({ error_code: code }, 400);
    throw error;
  }
});

app.post("/internal/credits/ledger/reservations/:reservationId/release", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "tenant_required" }, 400);
  return c.json({ released: await releaseCreditLedgerReservation(c.env.PLATFORM_DB, c.req.param("reservationId")) });
});

app.get("/internal/credits/ledger/:payerKind/:payerId/balance", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "tenant_required" }, 400);
  const payerKind = c.req.param("payerKind") as CreditPayerKind;
  const payerId = c.req.param("payerId");
  try {
    return c.json({ payer_kind: payerKind, payer_id: payerId, balance_credits: await getCreditLedgerBalance(c.env.PLATFORM_DB, payerKind, payerId) });
  } catch {
    return c.json({ error_code: "credit_ledger_identity_invalid" }, 400);
  }
});
app.post("/internal/decisions/reservations/reserve", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ reservation_id?: string; run_id?: string; space_id?: string; project_id?: string | null; model_id?: string; price_snapshot?: string; input_usd_per_token?: number; output_usd_per_token?: number; max_tokens?: number; max_credits?: number; payer_id?: string; originator_user_id?: string }>().catch(() => null);
  if (!orgId || !body?.reservation_id || !body.run_id || !body.space_id || !body.model_id || !body.price_snapshot || body.reservation_id.length > 200 || body.run_id.length > 128 || body.space_id.length > 160 || body.model_id.length > 160 || !Number.isFinite(Date.parse(body.price_snapshot)) || Date.now() - Date.parse(body.price_snapshot) < 0 || Date.now() - Date.parse(body.price_snapshot) > 15 * 60_000 || !Number.isFinite(body.input_usd_per_token) || (body.input_usd_per_token ?? -1) < 0 || !Number.isFinite(body.output_usd_per_token) || (body.output_usd_per_token ?? -1) < 0 || !Number.isSafeInteger(body.max_tokens) || (body.max_tokens ?? 0) < 1 || !Number.isSafeInteger(body.max_credits) || (body.max_credits ?? 0) < 1 || (body.max_credits ?? Infinity) > 10_000_000 || (body.payer_id !== undefined && body.payer_id !== orgId)
    || (body.originator_user_id !== undefined && (typeof body.originator_user_id !== "string" || !body.originator_user_id || body.originator_user_id.length > 160))) return c.json({ error_code: "bad_request" }, 400);
  await attributeScheduledRun(c.env.PLATFORM_DB, orgId, body);
  const prior = await c.env.PLATFORM_DB.prepare("SELECT * FROM decision_call_reservations WHERE id=? AND org_id=?").bind(body.reservation_id, orgId).first<Record<string, unknown>>();
  if (prior) {
    const same = prior.run_id === body.run_id && prior.space_id === body.space_id && prior.project_id === (body.project_id ?? null) && prior.model_id === body.model_id && prior.price_snapshot === body.price_snapshot && prior.max_tokens === body.max_tokens && prior.max_credits === body.max_credits
      && prior.payer_id === (body.payer_id ?? orgId) && prior.originator_user_id === (body.originator_user_id ?? null);
    return same && prior.status === "held" ? c.json({ reserved: true, reservation_id: body.reservation_id, status: prior.status, deduplicated: true }) : c.json({ error_code: prior.status === "uncertain" ? "reservation_outcome_uncertain" : "reservation_identity_conflict" }, 409);
  }
  const tier = await resolvePlanTier(c.env.PLATFORM_DB, orgId);
  const decisionScope = await quotaScope(c.env.PLATFORM_DB, orgId, body.originator_user_id);
  const limits = await creditLimitsFor(c.env.PLATFORM_DB, orgId, tier, c.env.CREDIT_LIMITS_ENABLED === "true", decisionScope,
    newPricing(c.env) ? { open: true, runId: body.run_id } : undefined);
  const decisionOverage = overageFor(await resolveAllowOverage(c.env.PLATFORM_DB, orgId), decisionScope, c.env.CREDIT_LIMITS_ENABLED === "true", c.env.QUOTA_OVERAGE_PEOPLE);
  const admission = llmReservationAdmission(orgId, body.max_tokens!, limits, decisionOverage, true,
    decisionScope, body.max_credits! * 100);
  const partnerCap = partnerCapAdmission(c.env.PARTNER_RELEASES_ENABLED === "true", orgId, body.space_id, body.max_credits! * 100);
  const inserted = await c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO decision_call_reservations
    (id,org_id,space_id,project_id,run_id,model_id,price_snapshot,input_usd_per_token,output_usd_per_token,max_tokens,max_credits,status,payer_id,originator_user_id)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,'held',?,? WHERE (${admission.predicate}) AND ${partnerCap.predicate}`)
    .bind(body.reservation_id, orgId, body.space_id, body.project_id ?? null, body.run_id, body.model_id, body.price_snapshot,
      body.input_usd_per_token, body.output_usd_per_token, body.max_tokens, body.max_credits, body.payer_id ?? orgId,
      body.originator_user_id ?? null, ...admission.bindings, ...partnerCap.bindings).run();
  if (!inserted.meta.changes) {
    const raced = await c.env.PLATFORM_DB.prepare("SELECT * FROM decision_call_reservations WHERE id=? AND org_id=?")
      .bind(body.reservation_id, orgId).first<Record<string, unknown>>();
    if (raced) {
      const same = raced.run_id === body.run_id && raced.space_id === body.space_id && raced.project_id === (body.project_id ?? null)
        && raced.model_id === body.model_id && raced.price_snapshot === body.price_snapshot && raced.max_tokens === body.max_tokens
        && raced.max_credits === body.max_credits && raced.payer_id === (body.payer_id ?? orgId)
        && raced.originator_user_id === (body.originator_user_id ?? null);
      return same && raced.status === "held"
        ? c.json({ reserved: true, reservation_id: body.reservation_id, status: raced.status, deduplicated: true })
        : c.json({ error_code: raced.status === "uncertain" ? "reservation_outcome_uncertain" : "reservation_identity_conflict" }, 409);
    }
    const refused = await partnerCapRefusal(c.env.PLATFORM_DB, c.env.PARTNER_RELEASES_ENABLED === "true", orgId, body.space_id, body.max_credits! * 100);
    if (refused) return c.json(refused, 402);
    return c.json({ error_code: "quota_exceeded" }, 402);
  }
  await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "llm_tokens");
  if (c.env.SPACES_WORKER) {
    c.executionCtx.waitUntil(recordPlanCreditWindowShadow(c.env, orgId, body.space_id, body.reservation_id, body.run_id,
      body.max_credits! * 10_000).catch((error) => console.warn(JSON.stringify({ event: "plan_credit_window_shadow_failed",
        tenant_id: orgId, space_id: body.space_id, reason: errorLabel(error) }))));
  }
  return c.json({ reserved: true, reservation_id: body.reservation_id }, 201);
});
app.post("/internal/decisions/reservations/settle", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ reservation_id?: string; outcome?: "confirmed" | "uncertain"; input_tokens?: number; output_tokens?: number; cost_usd?: number; generation_id?: string; evidence_source?: "openrouter_response" | "openrouter_generation_api"; model_id?: string }>().catch(() => null);
  if (!orgId || !body?.reservation_id || !["confirmed", "uncertain"].includes(String(body.outcome))) return c.json({ error_code: "bad_request" }, 400);
  const prior = await c.env.PLATFORM_DB.prepare("SELECT * FROM decision_call_reservations WHERE id=? AND org_id=?").bind(body.reservation_id, orgId).first<Record<string, unknown>>();
  if (!prior) return c.json({ error_code: "reservation_not_found" }, 404);
  if (prior.status === "settled") {
    if (body.generation_id && prior.provider_generation_id !== body.generation_id) return c.json({ error_code: "decision_generation_receipt_conflict" }, 409);
    await afterPlanUsage(c.env, orgId, `decision:${orgId}:${body.reservation_id}`);
    return c.json({ settled: true, deduplicated: true, reservation_id: body.reservation_id, cost_credits: prior.cost_credits,
      charge_micros: prior.charge_micros ?? null, provider_cost_micros: prior.provider_cost_micros ?? null });
  }
  if (body.outcome === "uncertain") {
    const generationId = body.generation_id;
    if (generationId !== undefined && (typeof generationId !== "string" || !/^gen-[A-Za-z0-9-]{1,124}$/.test(generationId) || body.model_id !== prior.model_id)) return c.json({ error_code: "bad_request" }, 400);
    const updated = await c.env.PLATFORM_DB.prepare("UPDATE decision_call_reservations SET status='uncertain',provider_generation_id=COALESCE(provider_generation_id,?),updated_at=datetime('now') WHERE id=? AND org_id=? AND status IN ('held','uncertain') AND (provider_generation_id IS NULL OR provider_generation_id=?)").bind(generationId ?? null, body.reservation_id, orgId, generationId ?? null).run();
    if (!updated.meta.changes) return c.json({ error_code: "decision_generation_receipt_conflict" }, 409);
    return c.json({ settled: false, uncertain: true, reservation_id: body.reservation_id });
  }
  const receipt = body.generation_id && body.model_id && body.evidence_source && body.input_tokens !== undefined && body.output_tokens !== undefined && body.cost_usd !== undefined
    ? { generation_id: body.generation_id, model_id: body.model_id, evidence_source: body.evidence_source, input_tokens: body.input_tokens, output_tokens: body.output_tokens, cost_usd: body.cost_usd }
    : null;
  const validated = receipt && validateDecisionUsageReceipt({ status: String(prior.status), model_id: String(prior.model_id), max_tokens: Number(prior.max_tokens), max_credits: Number(prior.max_credits), provider_generation_id: prior.provider_generation_id as string | null }, receipt);
  if (!validated) return c.json({ error_code: "decision_usage_receipt_invalid" }, 409);
  const { tokens, costCredits, chargeMicros, providerCostMicros } = validated;
  const payerId = String(prior.payer_id ?? orgId);
  const originatorUserId = typeof prior.originator_user_id === "string" ? prior.originator_user_id : null;
  const generationId = receipt.generation_id;
  const rateCardVersion = `openrouter:generation:${generationId}`;
  const eventHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`decision:${orgId}:${body.reservation_id}`)))].map(byte => byte.toString(16).padStart(2,"0")).join("");
  const now = new Date().toISOString();
  const result = await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare("UPDATE decision_call_reservations SET status='settled',actual_tokens=?,cost_credits=?,rate_card_version=?,provider_generation_id=?,provider_cost_usd=?,usage_evidence_source=?,charge_micros=?,provider_cost_micros=?,updated_at=? WHERE id=? AND org_id=? AND status IN ('held','uncertain') AND (provider_generation_id IS NULL OR provider_generation_id=?)").bind(tokens, costCredits, rateCardVersion, generationId, receipt.cost_usd, receipt.evidence_source, chargeMicros, providerCostMicros, now, body.reservation_id, orgId, generationId),
    c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,event_hash,schema_version,unit,rate_card_version,project_id,run_id,provider,model_id,payer_kind,decision,charge_micros,provider_cost_micros,price_status,payer_id,originator_user_id,trace_id) VALUES(?,?,?,'decision_tokens',?,?,?,2,'tokens',?,?,?,?,?,'plan_quota','charged',?,?,'priced',?,?,?)`).bind(`decision:${orgId}:${body.reservation_id}`, orgId, prior.space_id, tokens, now, eventHash, rateCardVersion, prior.project_id, prior.run_id, "openrouter", prior.model_id, chargeMicros, providerCostMicros, payerId, originatorUserId, currentTrace()?.traceId ?? null),
  ]);
  if (!result[0]?.meta.changes && prior.status !== "settled") return c.json({ error_code: "decision_settlement_race" }, 409);
  await afterPlanUsage(c.env, orgId, `decision:${orgId}:${body.reservation_id}`);
  await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "llm_tokens");
  return c.json({ settled: true, reservation_id: body.reservation_id, cost_credits: costCredits,
    charge_micros: chargeMicros, provider_cost_micros: providerCostMicros, generation_id: generationId });
});
app.post("/internal/decisions/reservations/status", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ reservation_id?: string; run_id?: string; space_id?: string }>().catch(() => null);
  if (!orgId || !body?.reservation_id || !body.run_id || !body.space_id) return c.json({ error_code: "bad_request" }, 400);
  const row = await c.env.PLATFORM_DB.prepare("SELECT status,run_id,space_id,model_id,price_snapshot,actual_tokens,cost_credits,rate_card_version,provider_generation_id,provider_cost_usd,usage_evidence_source,max_tokens,max_credits,created_at FROM decision_call_reservations WHERE id=? AND org_id=?").bind(body.reservation_id, orgId).first<Record<string, unknown>>();
  if (!row || row.run_id !== body.run_id || row.space_id !== body.space_id) return c.json({ error_code: "reservation_not_found" }, 404);
  return c.json({ status: row.status, model_id: row.model_id, rate_card_version: row.rate_card_version, actual_tokens: row.actual_tokens, cost_credits: row.cost_credits, generation_id: row.provider_generation_id, cost_usd: row.provider_cost_usd, evidence_source: row.usage_evidence_source, max_tokens: row.max_tokens, max_credits: row.max_credits, created_at: row.created_at });
});
function nextUtcDayReset(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}
function nextUtcMonthReset(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

export async function expireLlmTokenReservations(db: D1Database, now = new Date().toISOString(), limit = 1_000): Promise<number> {
  const result = await db.prepare(`UPDATE llm_token_reservations SET status='expired',updated_at=?
    WHERE status='held' AND julianday(expires_at)<=julianday(?) AND id IN (
      SELECT id FROM llm_token_reservations WHERE status='held' AND julianday(expires_at)<=julianday(?) ORDER BY expires_at LIMIT ?
    )`).bind(now, now, now, limit).run();
  return result.meta.changes;
}

app.post("/internal/usage/llm-tokens/reservations/renew", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ run_id?: string; lease_seconds?: number }>().catch(() => null);
  const leaseSeconds = body?.lease_seconds ?? 15 * 60;
  if (!orgId || !body?.run_id || body.run_id.length > 128 || !Number.isSafeInteger(leaseSeconds) || leaseSeconds < 60 || leaseSeconds > 2 * 60 * 60)
    return c.json({ error_code: "bad_request" }, 400);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString();
  const result = await c.env.PLATFORM_DB.prepare(`UPDATE llm_token_reservations SET expires_at=?,updated_at=?
    WHERE org_id=? AND run_id=? AND status='held' AND julianday(expires_at)>julianday(?)`)
    .bind(expiresAt, now, orgId, body.run_id, now).run();
  return result.meta.changes > 0
    ? c.json({ renewed: true, run_id: body.run_id, reservations: result.meta.changes, expires_at: expiresAt })
    : c.json({ renewed: false, error_code: "reservation_not_renewable" }, 409);
});

app.post("/internal/usage/llm-tokens/reservations/reserve", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ reservation_id?: string; run_id?: string; space_id?: string; project_id?: string; chat_id?: string; payer_id?: string; originator_user_id?: string; chain_id?: string; estimated_tokens?: number; max_charge_micros?: number; hold_micros?: number; expires_in_seconds?: number; service_identity_id?: string; service_authorization_revision?: string; payer_user_id?: string; bot_owner_id?: string; group_id?: string }>().catch(() => null);
  const id = body?.reservation_id ?? "", runId = body?.run_id ?? "", spaceId = body?.space_id ?? "", tokens = body?.estimated_tokens ?? 0;
  const expiresInSeconds = body?.expires_in_seconds ?? 15 * 60;
  if (!orgId || !id || id.length > 200 || !runId || runId.length > 128 || !spaceId || !Number.isSafeInteger(tokens) || tokens <= 0 || tokens > 10_000_000
    || (body?.max_charge_micros !== undefined && (!Number.isSafeInteger(body.max_charge_micros) || body.max_charge_micros < 1))
    || (body?.hold_micros !== undefined && (!Number.isSafeInteger(body.hold_micros) || body.hold_micros < 1))
    || (body?.project_id !== undefined && (typeof body.project_id !== "string" || !body.project_id || body.project_id.length > 128))
    || (body?.chat_id !== undefined && (typeof body.chat_id !== "string" || !body.chat_id || body.chat_id.length > 160))
    || (body?.payer_id !== undefined && (typeof body.payer_id !== "string" || !body.payer_id || body.payer_id.length > 160 || body.payer_id !== orgId))
    || (body?.originator_user_id !== undefined && (typeof body.originator_user_id !== "string" || !body.originator_user_id || body.originator_user_id.length > 160))
    || (body?.chain_id !== undefined && (typeof body.chain_id !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(body.chain_id)))
    || (body?.chain_id !== undefined && body.group_id === undefined)
    || !Number.isSafeInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 2 * 60 * 60
    || (body?.service_identity_id === undefined) !== (body?.service_authorization_revision === undefined)
    || (body?.service_identity_id !== undefined && (!/^scheduled_job:[A-Za-z0-9_-]{1,128}$/.test(body.service_identity_id)
      || typeof body.service_authorization_revision !== "string" || body.service_authorization_revision.length < 1 || body.service_authorization_revision.length > 128))
    || (body?.payer_user_id !== undefined && (typeof body.payer_user_id !== "string" || body.payer_user_id.length < 1 || body.payer_user_id.length > 160))
    || (body?.bot_owner_id !== undefined && (typeof body.bot_owner_id !== "string" || body.bot_owner_id.length < 1 || body.bot_owner_id.length > 160))
    || (body?.group_id !== undefined && (typeof body.group_id !== "string" || body.group_id.length < 1 || body.group_id.length > 160))
    || ((body?.bot_owner_id === undefined) !== (body?.group_id === undefined))
    || (body?.group_id !== undefined && body.payer_user_id === undefined)) return c.json({ error_code: "bad_request" }, 400);
  await attributeScheduledRun(c.env.PLATFORM_DB, orgId, body!);
  const existing = await c.env.PLATFORM_DB.prepare("SELECT run_id,estimated_tokens,max_charge_micros,status,expires_at,service_identity_id,service_authorization_revision,payer_user_id,bot_owner_id,group_id,project_id,chat_id,payer_id,originator_user_id,chain_id FROM llm_token_reservations WHERE id=? AND org_id=?").bind(id, orgId).first<{ run_id: string; estimated_tokens: number; max_charge_micros: number | null; status: string; expires_at: string; service_identity_id: string | null; service_authorization_revision: string | null; payer_user_id: string | null; bot_owner_id: string | null; group_id: string | null; project_id: string | null; chat_id: string | null; payer_id: string | null; originator_user_id: string | null; chain_id: string | null }>();
  if (existing?.status === "held" && Date.parse(existing.expires_at) <= Date.now()) return c.json({ error_code: "reservation_expired" }, 409);
  if (existing) return existing.run_id === runId && existing.estimated_tokens === tokens && existing.status === "held"
    && existing.max_charge_micros === (body?.max_charge_micros ?? null)
    && existing.service_identity_id === (body?.service_identity_id ?? null)
    && existing.service_authorization_revision === (body?.service_authorization_revision ?? null)
    && existing.payer_user_id === (body?.payer_user_id ?? null)
    && existing.bot_owner_id === (body?.bot_owner_id ?? null)
    && existing.group_id === (body?.group_id ?? null)
    && existing.project_id === (body?.project_id ?? null)
    && existing.chat_id === (body?.chat_id ?? null)
    && existing.payer_id === (body?.payer_id ?? orgId)
    && existing.originator_user_id === (body?.originator_user_id ?? null)
    && existing.chain_id === (body?.chain_id ?? null)
    ? c.json({ reserved: true, deduplicated: true, reservation_id: id })
    : c.json({ error_code: "reservation_id_conflict" }, 409);
  const runAttribution = await c.env.PLATFORM_DB.prepare("SELECT DISTINCT payer_user_id,bot_owner_id,group_id,project_id,chat_id,payer_id,originator_user_id,chain_id FROM llm_token_reservations WHERE org_id=? AND run_id=? LIMIT 2")
    .bind(orgId, runId).all<{ payer_user_id: string | null; bot_owner_id: string | null; group_id: string | null; project_id: string | null; chat_id: string | null; payer_id: string | null; originator_user_id: string | null; chain_id: string | null }>();
  if (runAttribution.results?.some(row => row.payer_user_id !== (body?.payer_user_id ?? null)
    || row.bot_owner_id !== (body?.bot_owner_id ?? null) || row.group_id !== (body?.group_id ?? null)
    || row.project_id !== (body?.project_id ?? null) || row.chat_id !== (body?.chat_id ?? null)
    || row.payer_id !== (body?.payer_id ?? orgId) || row.originator_user_id !== (body?.originator_user_id ?? null)
    || row.chain_id !== (body?.chain_id ?? null))) {
    return c.json({ error_code: "reservation_attribution_conflict" }, 409);
  }
  const planTier = await resolvePlanTier(c.env.PLATFORM_DB, orgId);
  const allowOverage = await resolveAllowOverage(c.env.PLATFORM_DB, orgId);
  const scope = await quotaScope(c.env.PLATFORM_DB, orgId, body?.originator_user_id);
  const limits = await creditLimitsFor(c.env.PLATFORM_DB, orgId, planTier, c.env.CREDIT_LIMITS_ENABLED === "true", scope,
    newPricing(c.env) ? { open: true, runId } : undefined);
  const admission = llmReservationAdmission(orgId, tokens, limits, overageFor(allowOverage, scope, c.env.CREDIT_LIMITS_ENABLED === "true", c.env.QUOTA_OVERAGE_PEOPLE), true, scope, body?.hold_micros ?? body?.max_charge_micros);
  const binds: unknown[] = [id, orgId, spaceId, runId, tokens, body?.max_charge_micros ?? null, body?.project_id ?? null, body?.chat_id ?? null, new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
    body?.service_identity_id ?? null, body?.service_authorization_revision ?? null,
    body?.payer_user_id ?? null, body?.bot_owner_id ?? null, body?.group_id ?? null, body?.payer_id ?? orgId, body?.originator_user_id ?? null, body?.chain_id ?? null, body?.hold_micros ?? null];
  const requestMicros = body?.hold_micros ?? body?.max_charge_micros ?? tokens * UNPRICED_TOKEN_MICROS;
  const partnerCap = partnerCapAdmission(c.env.PARTNER_RELEASES_ENABLED === "true", orgId, spaceId, requestMicros);
  binds.push(...admission.bindings, ...partnerCap.bindings);
  const result = await c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,max_charge_micros,project_id,chat_id,status,expires_at,service_identity_id,service_authorization_revision,payer_user_id,bot_owner_id,group_id,payer_id,originator_user_id,chain_id,hold_micros,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,?,'held',?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now') WHERE (${admission.predicate}) AND ${partnerCap.predicate}`).bind(...binds).run();
  if (!result.meta.changes) {
    const raced = await c.env.PLATFORM_DB.prepare(`SELECT run_id,estimated_tokens,max_charge_micros,status,space_id,service_identity_id,service_authorization_revision,
      payer_user_id,bot_owner_id,group_id,project_id,chat_id,payer_id,originator_user_id,chain_id FROM llm_token_reservations WHERE id=? AND org_id=?`)
      .bind(id, orgId).first<{ run_id: string; estimated_tokens: number; max_charge_micros: number | null; status: string; space_id: string;
        service_identity_id: string | null; service_authorization_revision: string | null; payer_user_id: string | null; bot_owner_id: string | null; group_id: string | null;
        project_id: string | null; chat_id: string | null; payer_id: string | null; originator_user_id: string | null; chain_id: string | null }>();
    if (raced) {
      const same = raced.run_id === runId && raced.estimated_tokens === tokens && raced.status === "held" && raced.space_id === spaceId
        && raced.max_charge_micros === (body?.max_charge_micros ?? null)
        && raced.service_identity_id === (body?.service_identity_id ?? null) && raced.service_authorization_revision === (body?.service_authorization_revision ?? null)
        && raced.payer_user_id === (body?.payer_user_id ?? null) && raced.bot_owner_id === (body?.bot_owner_id ?? null) && raced.group_id === (body?.group_id ?? null)
        && raced.project_id === (body?.project_id ?? null) && raced.chat_id === (body?.chat_id ?? null)
        && raced.payer_id === (body?.payer_id ?? orgId) && raced.originator_user_id === (body?.originator_user_id ?? null)
        && raced.chain_id === (body?.chain_id ?? null);
      return same ? c.json({ reserved: true, deduplicated: true, reservation_id: id }) : c.json({ error_code: "reservation_id_conflict" }, 409);
    }
    const refused = await partnerCapRefusal(c.env.PLATFORM_DB, c.env.PARTNER_RELEASES_ENABLED === "true", orgId, spaceId, requestMicros);
    if (refused) return c.json(refused, 402);
    if (limits.windows) {
      const windows = await getWindowUse(c.env.PLATFORM_DB, orgId, limits, scope);
      const full = fullWindow(windows, body?.hold_micros ?? body?.max_charge_micros ?? tokens, limits.creditRoomMicros) ?? windows[0]!;
      return c.json({ error_code: "quota_exceeded", message: windowUsedUpMessage(full.kind),
        window: full.kind, unit: "credits", used: Math.ceil(full.usedMicros / 10_000), limit: full.openMicros / 10_000,
        resets_at: full.resetsAt, price_estimate: body?.max_charge_micros ?? null }, 402);
    }
    if (limits.monthlyCreditMicros !== undefined) {
      const use = await getPlanCreditUse(c.env.PLATFORM_DB, orgId, scope);
      return c.json({ error_code: "quota_exceeded", message: "This month's plan credits are used up",
        window: "month", unit: "credits", used: Math.ceil((use.usedMicros + use.heldMicros) / 10_000), limit: limits.monthlyCreditMicros / 10_000,
        resets_at: nextUtcMonthReset(), price_estimate: body?.max_charge_micros ?? null }, 402);
    }
    const windows = [
      { name: "day", start: "datetime('now','start of day')", limit: limits.maxDailyTokens ?? limits.maxMonthlyTokens, reset: nextUtcDayReset() },
      { name: "week", start: "datetime('now','-7 days')", limit: limits.maxWeeklyTokens ?? limits.maxMonthlyTokens, reset: new Date(Date.now() + 7 * 86400_000).toISOString() },
      { name: "month", start: "datetime('now','start of month')", limit: limits.maxMonthlyTokens, reset: nextUtcMonthReset() },
    ];
    for (const window of windows) {
      if (!(window.limit > 0)) continue;
      const counts = await c.env.PLATFORM_DB.prepare(`SELECT
        COALESCE((SELECT SUM(quantity) FROM usage_events WHERE org_id=? AND ${LLM_PLAN_USAGE_PREDICATE} AND recorded_at>=${window.start}),0)
        + COALESCE((SELECT SUM(estimated_tokens) FROM llm_token_reservations WHERE org_id=? AND status='held' AND julianday(expires_at)>julianday('now') AND created_at>=${window.start}),0)
        + COALESCE((SELECT SUM(max_tokens) FROM decision_call_reservations WHERE org_id=? AND status IN ('held','uncertain') AND created_at>=${window.start}),0) AS used`)
        .bind(orgId, orgId, orgId).first<{ used: number }>();
      const used = counts?.used ?? 0;
      if (used + tokens > window.limit) return c.json({ error_code: "quota_exceeded", message: "Estimated LLM request would exceed the daily, weekly, or monthly token quota",
        window: window.name, used, requested: tokens, limit: window.limit, resets_at: window.reset, price_estimate: body?.max_charge_micros ?? null }, 402);
    }
    return c.json({ error_code: "quota_exceeded", message: "Estimated LLM request would exceed the daily, weekly, or monthly token quota",
      window: "unknown", used: null, requested: tokens, limit: null, resets_at: null, price_estimate: body?.max_charge_micros ?? null }, 402);
  }
  if (body?.max_charge_micros !== undefined && c.env.SPACES_WORKER) {
    c.executionCtx.waitUntil(recordPlanCreditWindowShadow(c.env, orgId, spaceId, id, runId, body.max_charge_micros)
      .catch((error) => console.warn(JSON.stringify({ event: "plan_credit_window_shadow_failed", tenant_id: orgId, space_id: spaceId,
        reason: errorLabel(error) }))));
  }
  return c.json({ reserved: true, reservation_id: id, estimated_tokens: tokens, max_charge_micros: body?.max_charge_micros ?? null }, 201);
});
// Lower one call's hold to the tokens the call actually used, once the provider has answered. A
// hold is a worst-case estimate (one token per byte plus the full output cap), and holds are only
// settled when the run ends, so a multi-step run and its parallel workers stacked ~5x their real
// use and a free plan hit its daily cap at ~25% real usage. Only ever lowers a held reservation.
app.post("/internal/usage/llm-tokens/reservations/trim", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ reservation_id?: string; actual_tokens?: number; hold_micros?: number }>().catch(() => null);
  const id = body?.reservation_id ?? "", tokens = body?.actual_tokens, hold = body?.hold_micros;
  if (hold !== undefined && (!Number.isSafeInteger(hold) || hold < 0)) return c.json({ error_code: "bad_request" }, 400);
  if (!orgId || !id || id.length > 200 || !Number.isSafeInteger(tokens) || (tokens as number) < 0 || (tokens as number) > 10_000_000) return c.json({ error_code: "bad_request" }, 400);
  const result = await c.env.PLATFORM_DB.prepare(`UPDATE llm_token_reservations SET estimated_tokens=MIN(estimated_tokens,?),hold_micros=COALESCE(MIN(COALESCE(hold_micros,?),?),hold_micros),updated_at=datetime('now')
    WHERE id=? AND org_id=? AND status='held' AND (estimated_tokens>? OR hold_micros>?)`)
    .bind(tokens, hold ?? null, hold ?? null, id, orgId, tokens, hold ?? null).run();
  return c.json({ trimmed: result.meta.changes > 0 });
});
app.post("/internal/usage/llm-tokens/reservations/release", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ run_id?: string; reservation_id?: string }>().catch(() => null);
  if (!orgId || !body || (body.run_id === undefined) === (body.reservation_id === undefined)
    || (body.run_id !== undefined && (!body.run_id || body.run_id.length > 128))
    || (body.reservation_id !== undefined && (!body.reservation_id || body.reservation_id.length > 200))) return c.json({ error_code: "bad_request" }, 400);
  const result = body.reservation_id !== undefined
    ? await c.env.PLATFORM_DB.prepare("UPDATE llm_token_reservations SET status='released',updated_at=datetime('now') WHERE org_id=? AND id=? AND status='held'").bind(orgId, body.reservation_id).run()
    : await c.env.PLATFORM_DB.prepare("UPDATE llm_token_reservations SET status='released',updated_at=datetime('now') WHERE org_id=? AND run_id=? AND status='held'").bind(orgId, body.run_id).run();
  return c.json({ released: result.meta.changes > 0 });
});
app.post("/internal/usage/llm-tokens/reservations/settle", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{
    run_id?: string; actual_tokens?: number; model_id?: string; cost_credits?: number; rate_card_version?: string; provider_cost_usd?: number; charge_micros?: number;
    /** B2: provider-reported split; actual_tokens stays the total. */
    input_tokens?: number; output_tokens?: number;
    provider_generation_ids?: string[];
    /** B2: dynamic price evidence was missing so cost_credits is 0; recorded as metadata only. */
    price_missing?: boolean;
    price_status?: "priced" | "estimated";
  }>().catch(() => null);
  if (!orgId || !body?.run_id || !Number.isSafeInteger(body.actual_tokens)
    || (body.input_tokens !== undefined && (!Number.isSafeInteger(body.input_tokens) || body.input_tokens < 0))
    || (body.output_tokens !== undefined && (!Number.isSafeInteger(body.output_tokens) || body.output_tokens < 0))
    || (body.provider_generation_ids !== undefined && (!Array.isArray(body.provider_generation_ids) || body.provider_generation_ids.length > 128
      || body.provider_generation_ids.some(id => typeof id !== "string" || !/^gen-[A-Za-z0-9-]{1,124}$/.test(id))
      || new Set(body.provider_generation_ids).size !== body.provider_generation_ids.length))
    || (body.price_missing !== undefined && typeof body.price_missing !== "boolean")
    || (body.price_status !== undefined && !["priced", "estimated"].includes(body.price_status)) || (body.actual_tokens ?? -1) < 0
    || (body.model_id !== undefined && (typeof body.model_id !== "string" || body.model_id.length < 1 || body.model_id.length > 160))
    || (body.cost_credits !== undefined && (!Number.isSafeInteger(body.cost_credits) || body.cost_credits < 0))
    || (body.provider_cost_usd !== undefined && (!Number.isFinite(body.provider_cost_usd) || body.provider_cost_usd < 0 || body.provider_cost_usd > 1_000_000))
    || (body.charge_micros !== undefined && (!Number.isSafeInteger(body.charge_micros) || body.charge_micros < 0))
    || (body.cost_credits !== undefined && body.charge_micros === undefined && body.price_missing !== true && body.cost_credits > Number.MAX_SAFE_INTEGER / 10_000)
    || (body.rate_card_version !== undefined && (typeof body.rate_card_version !== "string" || body.rate_card_version.length < 1 || body.rate_card_version.length > 80))) return c.json({ error_code: "bad_request" }, 400);
  const prior = await c.env.PLATFORM_DB.prepare("SELECT actual_tokens FROM llm_token_run_settlements WHERE org_id=? AND run_id=?").bind(orgId, body.run_id).first<{ actual_tokens: number }>();
  if (prior) {
    await afterPlanUsage(c.env, orgId, `llm-run:${body.run_id}`);
    const cap = await c.env.PLATFORM_DB.prepare("SELECT SUM(max_charge_micros) AS max_charge_micros FROM llm_token_reservations WHERE org_id=? AND run_id=? AND max_charge_micros IS NOT NULL")
      .bind(orgId, body.run_id).first<{ max_charge_micros: number | null }>();
    return c.json({ settled: true, deduplicated: true, actual_tokens: prior.actual_tokens, max_charge_micros: cap?.max_charge_micros ?? null });
  }
  const heldRows = await c.env.PLATFORM_DB.prepare(`SELECT DISTINCT space_id,project_id,chat_id,service_identity_id,service_authorization_revision,payer_user_id,bot_owner_id,group_id,payer_id,originator_user_id,chain_id,status
    FROM llm_token_reservations WHERE org_id=? AND run_id=? AND status IN ('held','released','expired') LIMIT 2`).bind(orgId, body.run_id)
    .all<{ space_id: string; project_id: string | null; chat_id: string | null; service_identity_id: string | null; service_authorization_revision: string | null; payer_user_id: string | null; bot_owner_id: string | null; group_id: string | null; payer_id: string; originator_user_id: string | null; chain_id: string | null; status: string }>();
  if ((heldRows.results?.length ?? 0) > 1) return c.json({ error_code: "reservation_attribution_conflict" }, 409);
  const held = heldRows.results?.[0];
  if (!held) return c.json({ settled: false, error_code: "reservation_not_found" }, 409);
  const chargedAfterRelease = heldRows.results!.every(row => row.status !== "held");
  const settlementDecision = chargedAfterRelease ? "charged_after_release" : "charged";
  const now = new Date().toISOString();
  const hashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`llm-token-reservation:${orgId}:${body.run_id}`));
  const eventHash = Array.from(new Uint8Array(hashBytes)).map(byte => byte.toString(16).padStart(2, "0")).join("");
  const eventId = `llm-run:${body.run_id}`;
  // Every chat call is OpenRouter-direct; `@cf/` ids are legacy rows (Workers AI media/embeddings
  // are no longer used) and still map to Cloudflare so historic reconciliation stays truthful.
  const provider = body.model_id?.startsWith("openrouter/") ? "openrouter"
    : body.model_id?.startsWith("@cf/") ? "cloudflare"
      : body.model_id?.startsWith("claude-") ? "anthropic" : body.model_id?.startsWith("gemini") ? "google"
        : body.model_id?.includes("/") ? body.model_id.split("/")[0] ?? "unknown" : "unknown";
  const providerCostMicros = body.provider_cost_usd === undefined ? undefined : providerCostMicrosFromUsd(body.provider_cost_usd);
  const rateCardVersion = body.rate_card_version ?? RATE_CARD_VERSION;
  const rawChargeMicros = body.provider_cost_usd !== undefined ? chargeMicrosFromProviderCost(body.provider_cost_usd)
    : body.charge_micros ?? (body.price_missing === true || body.cost_credits === undefined ? undefined : body.cost_credits * 10_000);
  const nonzeroUsageChargeMicros = (body.actual_tokens ?? 0) > 0 && rawChargeMicros === 0 ? 1 : rawChargeMicros;
  const capRow = await c.env.PLATFORM_DB.prepare("SELECT SUM(max_charge_micros) AS max_charge_micros FROM llm_token_reservations WHERE org_id=? AND run_id=? AND max_charge_micros IS NOT NULL")
    .bind(orgId, body.run_id).first<{ max_charge_micros: number | null }>();
  const maxChargeMicros = capRow?.max_charge_micros ?? undefined;
  const priceCapped = nonzeroUsageChargeMicros !== undefined && maxChargeMicros !== undefined && nonzeroUsageChargeMicros > maxChargeMicros;
  const chargeMicros = priceCapped ? maxChargeMicros : nonzeroUsageChargeMicros;
  const priceStatus = body.price_missing === true ? "missing" : priceCapped ? "estimated" : body.price_status ?? (chargeMicros !== undefined ? "priced" : undefined);
  // Migration 0312 (token split) and 0309 (metadata_json) columns are named only when the caller supplied values.
  const extraColumns: string[] = [];
  const extraValues: Array<string | number> = [];
  if (body.input_tokens !== undefined) { extraColumns.push("input_tokens"); extraValues.push(body.input_tokens); }
  if (body.output_tokens !== undefined) { extraColumns.push("output_tokens"); extraValues.push(body.output_tokens); }
  if (body.price_missing === true || priceCapped || body.price_status === "estimated") {
    extraColumns.push("metadata_json");
    extraValues.push(JSON.stringify({ ...(body.price_missing === true ? { price_missing: true } : {}),
      ...(priceCapped ? { price_capped: true } : {}), ...(body.price_status === "estimated" ? { price_estimated: true } : {}) }));
  }
  if (providerCostMicros !== undefined) { extraColumns.push("provider_cost_micros"); extraValues.push(providerCostMicros); }
  if (chargeMicros !== undefined) { extraColumns.push("charge_micros"); extraValues.push(chargeMicros); }
  if (priceStatus !== undefined) { extraColumns.push("price_status"); extraValues.push(priceStatus); }
  const batch = await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare("UPDATE llm_token_reservations SET status='settled',updated_at=? WHERE org_id=? AND run_id=? AND status IN ('held','released','expired')").bind(now, orgId, body.run_id),
    c.env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO llm_token_run_settlements(org_id,run_id,actual_tokens,settled_at) VALUES(?,?,?,?)").bind(orgId, body.run_id, body.actual_tokens, now),
    c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO usage_events
      (id,org_id,space_id,project_id,chat_id,event_type,quantity,recorded_at,event_hash,schema_version,unit,rate_card_version,cost_credits,provider,model_id,run_id,payer_kind,decision,service_identity_id,service_authorization_revision,payer_user_id,bot_owner_id,group_id,payer_id,originator_user_id,chain_id,trace_id${extraColumns.map(c => `,${c}`).join("")})
      SELECT ?,?,?,?,?,'llm_tokens',?,?,?,2,'tokens',?,?,?,?,?,'plan_quota',?,?,?,?,?,?,?,?,?,?${extraColumns.map(() => ",?").join("")} WHERE ? > 0`)
      .bind(eventId, orgId, held.space_id, held.project_id, held.chat_id, body.actual_tokens, now, eventHash,
        rateCardVersion, chargeMicros === undefined && body.price_missing !== true ? body.cost_credits ?? null : null, body.model_id ? provider : null, body.model_id ?? null,
        body.run_id, settlementDecision, held.service_identity_id, held.service_authorization_revision, held.payer_user_id, held.bot_owner_id, held.group_id, held.payer_id, held.originator_user_id, held.chain_id, currentTrace()?.traceId ?? null,
        ...extraValues, body.actual_tokens),
  ]);
  if ((batch[2]?.meta.changes ?? 0) > 0 && (body.actual_tokens ?? 0) > 0) {
    if (provider === "openrouter" && body.model_id && body.provider_generation_ids?.length) {
      await c.env.PLATFORM_DB.batch(body.provider_generation_ids.map(generationId => c.env.PLATFORM_DB.prepare(
        "INSERT OR IGNORE INTO openrouter_generation_receipts(usage_event_id,generation_id,model_id,created_at) VALUES(?,?,?,?)")
        .bind(eventId, generationId, body.model_id, now)));
    }
    await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "llm_tokens");
    await tracedQueue(c.env.BILLING_EVENTS).send({
      type: "meter", org_id: orgId, space_id: held.space_id, event_type: "llm_tokens", quantity: body.actual_tokens!,
      ...(held.project_id ? { project_id: held.project_id } : {}), ...(held.chat_id ? { chat_id: held.chat_id } : {}), payer_id: held.payer_id,
      ...(held.originator_user_id ? { originator_user_id: held.originator_user_id } : {}),
      event_id: eventId, event_hash: eventHash, recorded_at: now, schema_version: 2, unit: "tokens",
      payer_kind: "plan_quota", decision: settlementDecision,
      rate_card_version: rateCardVersion,
      ...(body.cost_credits !== undefined && chargeMicros === undefined && body.price_missing !== true ? { cost_credits: body.cost_credits } : {}),
      ...(providerCostMicros !== undefined ? { provider_cost_micros: providerCostMicros } : {}),
      ...(chargeMicros !== undefined ? { charge_micros: chargeMicros } : {}),
      ...(priceStatus ? { price_status: priceStatus } : {}),
      ...(body.input_tokens !== undefined ? { input_tokens: body.input_tokens } : {}),
      ...(body.output_tokens !== undefined ? { output_tokens: body.output_tokens } : {}),
      ...(body.price_missing === true ? { price_missing: true } : {}),
      ...(priceCapped ? { price_capped: true } : {}),
      ...(body.price_status === "estimated" ? { price_estimated: true } : {}),
      ...(body.model_id ? { model_id: body.model_id, provider } : {}),
    });
  }
  if ((body.actual_tokens ?? 0) > 0) await afterPlanUsage(c.env, orgId, eventId);
  // B7: most chat holds carry no price ceiling, so the shadow windows saw nothing. Look again once the real charge is
  // known. The charge is already in the usage counted, so nothing more is asked for. Never changes admission.
  if (maxChargeMicros === undefined && (chargeMicros ?? 0) > 0 && (batch[2]?.meta.changes ?? 0) > 0 && c.env.SPACES_WORKER) {
    c.executionCtx.waitUntil(recordPlanCreditWindowShadow(c.env, orgId, held.space_id, `settled:${body.run_id}`, body.run_id, 0)
      .catch((error) => console.warn(JSON.stringify({ event: "plan_credit_window_shadow_failed", tenant_id: orgId, space_id: held.space_id,
        reason: errorLabel(error) }))));
  }
  return c.json({ settled: true, actual_tokens: body.actual_tokens, charge_micros: chargeMicros ?? null,
    provider_cost_micros: providerCostMicros ?? null, price_status: priceStatus ?? null, price_capped: priceCapped,
    max_charge_micros: maxChargeMicros ?? null,
    deduplicated: (batch[1]?.meta.changes ?? 0) === 0 });
});

// Complete a previously recorded missing-price LLM row after authenticated generation evidence
// or the 24-hour catalog fallback arrives. The event id stays stable, so retries cannot duplicate it.
app.post("/internal/usage/llm-tokens/reservations/reprice", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ run_id?: string; provider_cost_usd?: number; charge_micros?: number; price_status?: "priced" | "estimated"; price_capped?: boolean }>().catch(() => null);
  if (!orgId || !body?.run_id || body.run_id.length > 128 || !["priced", "estimated"].includes(body.price_status ?? "") ||
      (body.provider_cost_usd !== undefined && (!Number.isFinite(body.provider_cost_usd) || body.provider_cost_usd < 0 || body.provider_cost_usd > 1_000_000)) ||
      (body.charge_micros !== undefined && (!Number.isSafeInteger(body.charge_micros) || body.charge_micros < 0)) ||
      (body.price_status === "priced" && body.provider_cost_usd === undefined) ||
      (body.price_status === "estimated" && body.charge_micros === undefined)) return c.json({ error_code: "bad_request" }, 400);
  const providerCostMicros = body.provider_cost_usd === undefined ? undefined : providerCostMicrosFromUsd(body.provider_cost_usd);
  const chargeMicros = body.price_status === "estimated" ? body.charge_micros!
    : body.provider_cost_usd !== undefined ? Math.max(1, chargeMicrosFromProviderCost(body.provider_cost_usd)) : body.charge_micros!;
  const capRow = await c.env.PLATFORM_DB.prepare("SELECT SUM(max_charge_micros) AS max_charge_micros FROM llm_token_reservations WHERE org_id=? AND run_id=? AND max_charge_micros IS NOT NULL")
    .bind(orgId, body.run_id).first<{ max_charge_micros: number | null }>();
  const prior = await c.env.PLATFORM_DB.prepare("SELECT id,event_type,metadata_json,charge_micros,provider_cost_micros,price_status FROM usage_events WHERE org_id=? AND run_id=? AND event_type IN ('llm_tokens','project_llm_tokens') LIMIT 1")
    .bind(orgId, body.run_id).first<{ id: string; event_type: string; metadata_json: string | null; charge_micros: number | null; provider_cost_micros: number | null; price_status: string | null }>();
  let metadataCap: number | undefined;
  if (prior?.metadata_json) {
    try { const value = (JSON.parse(prior.metadata_json) as { price_cap_micros?: unknown }).price_cap_micros;
      if (Number.isSafeInteger(value) && (value as number) > 0) metadataCap = value as number; } catch { /* malformed metadata remains unpriced */ }
  }
  const maxChargeMicros = capRow?.max_charge_micros ?? metadataCap;
  if (!Number.isSafeInteger(maxChargeMicros) || (maxChargeMicros ?? 0) < 1 || chargeMicros > maxChargeMicros!) return c.json({ error_code: "charge_exceeds_reservation" }, 409);
  if (prior && prior.price_status === body.price_status && prior.charge_micros === chargeMicros && prior.provider_cost_micros === (providerCostMicros ?? null)) {
    await afterPlanUsage(c.env, orgId, prior.id);
    return c.json({ repriced: true, deduplicated: true, charge_micros: chargeMicros, price_status: body.price_status });
  }
  if (!prior || !["llm_tokens", "project_llm_tokens"].includes(prior.event_type) || prior.price_status !== "missing" || prior.charge_micros !== null) return c.json({ error_code: "missing_price_row_not_found" }, 409);
  const result = await c.env.PLATFORM_DB.prepare(`UPDATE usage_events SET charge_micros=?,provider_cost_micros=?,price_status=?,metadata_json=json_set(json_set(COALESCE(metadata_json,'{}'),'$.price_reconciled',json('true')),'$.price_capped',json(?))
    WHERE id=? AND org_id=? AND run_id=? AND event_type IN ('llm_tokens','project_llm_tokens') AND price_status='missing' AND charge_micros IS NULL`)
    .bind(chargeMicros, providerCostMicros ?? null, body.price_status, body.price_capped === true ? "true" : "false", prior.id, orgId, body.run_id).run();
  if ((result.meta.changes ?? 0) >= 1) await afterPlanUsage(c.env, orgId, prior.id);
  return (result.meta.changes ?? 0) >= 1 ? c.json({ repriced: true, deduplicated: false, charge_micros: chargeMicros, price_status: body.price_status })
    : c.json({ error_code: "missing_price_row_not_found" }, 409);
});

// Dictation (speech-to-text) metering. Holds ride the existing llm_token_reservations table (run_id 'stt:...',
// estimated_tokens = estimated SECONDS) so they share expiry, release and idempotency with every other hold; settle
// writes a usage_events row 'stt_seconds' (unit 'seconds') carrying the credits cost. Caps are per hour/day/week in
// seconds (PLAN_LIMITS maxSttSeconds*), honouring orgs.allow_quota_overage. BYOK calls never reach these routes.
app.use("/internal/usage/stt/*", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.post("/internal/usage/stt/reserve", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ run_id?: string; space_id?: string; project_id?: string; chat_id?: string; originator_user_id?: string; payer_id?: string; service_identity_id?: string; service_authorization_revision?: string; seconds?: number }>().catch(() => null);
  const runId = body?.run_id ?? "", spaceId = body?.space_id ?? "", seconds = body?.seconds ?? 0;
  if (!orgId || !body || !/^stt:[A-Za-z0-9._:-]{1,120}$/.test(runId) || !spaceId || spaceId.length > 160 || (body.project_id !== undefined && (typeof body.project_id !== "string" || !body.project_id || body.project_id.length > 128))
    || (body.chat_id !== undefined && (typeof body.chat_id !== "string" || !body.chat_id || body.chat_id.length > 160))
    || (body.payer_id !== undefined && body.payer_id !== orgId)
    || (body.originator_user_id !== undefined && (typeof body.originator_user_id !== "string" || !body.originator_user_id || body.originator_user_id.length > 160))
    || ((body.service_identity_id === undefined) !== (body.service_authorization_revision === undefined))
    || (body.service_identity_id !== undefined && (!/^scheduled_job:[A-Za-z0-9_-]{1,128}$/.test(body.service_identity_id)
      || typeof body.service_authorization_revision !== "string" || !body.service_authorization_revision || body.service_authorization_revision.length > 128))
    || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 3600) return c.json({ error_code: "bad_request" }, 400);
  const existing = await c.env.PLATFORM_DB.prepare("SELECT estimated_tokens,status,space_id,project_id,chat_id,payer_id,originator_user_id,service_identity_id,service_authorization_revision FROM llm_token_reservations WHERE id=? AND org_id=?").bind(runId, orgId).first<{ estimated_tokens: number; status: string; space_id: string; project_id: string | null; chat_id: string | null; payer_id: string | null; originator_user_id: string | null; service_identity_id: string | null; service_authorization_revision: string | null }>();
  if (existing) return existing.estimated_tokens === seconds && existing.status === "held" && existing.space_id === spaceId
    && existing.project_id === (body.project_id ?? null) && existing.chat_id === (body.chat_id ?? null)
    && existing.payer_id === orgId && existing.originator_user_id === (body.originator_user_id ?? null)
    && existing.service_identity_id === (body.service_identity_id ?? null)
    && existing.service_authorization_revision === (body.service_authorization_revision ?? null)
    ? c.json({ reserved: true, deduplicated: true, run_id: runId }) : c.json({ error_code: "reservation_id_conflict" }, 409);
  const sttScope = await quotaScope(c.env.PLATFORM_DB, orgId, body.originator_user_id);
  const planTier = await planOf(c.env.PLATFORM_DB, orgId, sttScope && "person" in sttScope ? sttScope.person : null);
  const allowOverage = await resolveAllowOverage(c.env.PLATFORM_DB, orgId);
  const limits = PLAN_LIMITS[planTier] ?? PLAN_LIMITS.free!;
  const admission = sttReservationAdmission(orgId, seconds, limits, allowOverage, sttScope);
  const result = await c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,project_id,chat_id,payer_id,originator_user_id,service_identity_id,service_authorization_revision,status,expires_at,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,'held',?,datetime('now'),datetime('now') WHERE ${admission.predicate}`)
    .bind(runId, orgId, spaceId, runId, seconds, body.project_id ?? null, body.chat_id ?? null, orgId, body.originator_user_id ?? null, body.service_identity_id ?? null, body.service_authorization_revision ?? null, new Date(Date.now() + 15 * 60_000).toISOString(), ...admission.bindings).run();
  if (!result.meta.changes) {
    const summary = await getSttUsageSummary(c.env.PLATFORM_DB, orgId, planTier);
    const hit = summary.find((row) => row.used + seconds > row.limit) ?? summary[0]!;
    return c.json({ error_code: "stt_quota_exceeded", message: `Dictation limit reached for the ${hit.window === "hour" ? "hour" : hit.window === "day" ? "day" : "week"}`, window: hit.window, used_seconds: hit.used, limit_seconds: hit.limit, requested_seconds: seconds, plan_tier: planTier, usage: summary }, 402);
  }
  return c.json({ reserved: true, run_id: runId, seconds, plan_tier: planTier, overage: allowOverage }, 201);
});
app.post("/internal/usage/stt/release", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ run_id?: string }>().catch(() => null);
  if (!orgId || !body?.run_id?.startsWith("stt:")) return c.json({ error_code: "bad_request" }, 400);
  const result = await c.env.PLATFORM_DB.prepare("UPDATE llm_token_reservations SET status='released',updated_at=datetime('now') WHERE org_id=? AND run_id=? AND status='held'").bind(orgId, body.run_id).run();
  return c.json({ released: result.meta.changes > 0 });
});
app.post("/internal/usage/stt/settle", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{ run_id?: string; seconds?: number; model_id?: string; cost_credits?: number; cost_usd?: number; price_source?: "provider_usage" | "model_estimate"; rate_card_version?: string; generation_id?: string }>().catch(() => null);
  if (!orgId || !body?.run_id || !/^stt:[A-Za-z0-9._:-]{1,120}$/.test(body.run_id) || typeof body.seconds !== "number" || !Number.isFinite(body.seconds) || body.seconds < 0 || body.seconds > 3600
    || typeof body.model_id !== "string" || body.model_id.length < 1 || body.model_id.length > 160
    // Spec D10.M1.1: USD is the source of truth. cost_credits is required only for legacy callers that send no cost_usd.
    || (body.cost_usd === undefined && !Number.isSafeInteger(body.cost_credits)) || (body.cost_credits !== undefined && (!Number.isSafeInteger(body.cost_credits) || body.cost_credits < 0))
    || (body.cost_usd === undefined && (body.cost_credits ?? 0) > Number.MAX_SAFE_INTEGER / 10_000)
    || (body.rate_card_version !== undefined && (typeof body.rate_card_version !== "string" || body.rate_card_version.length > 80))
    || (body.cost_usd !== undefined && (!Number.isFinite(body.cost_usd) || body.cost_usd < 0 || body.cost_usd > 1_000_000))
    || (body.price_source !== undefined && !["provider_usage", "model_estimate"].includes(body.price_source))) return c.json({ error_code: "bad_request" }, 400);
  const prior = await c.env.PLATFORM_DB.prepare("SELECT actual_tokens FROM llm_token_run_settlements WHERE org_id=? AND run_id=?").bind(orgId, body.run_id).first<{ actual_tokens: number }>();
  if (prior) {
    await afterPlanUsage(c.env, orgId, `stt-run:${body.run_id}`);
    return c.json({ settled: true, deduplicated: true, seconds: prior.actual_tokens });
  }
  const held = await c.env.PLATFORM_DB.prepare("SELECT space_id,project_id,chat_id,payer_id,originator_user_id,service_identity_id,service_authorization_revision FROM llm_token_reservations WHERE org_id=? AND run_id=? AND status='held' LIMIT 1").bind(orgId, body.run_id).first<{ space_id: string; project_id: string | null; chat_id: string | null; payer_id: string | null; originator_user_id: string | null; service_identity_id: string | null; service_authorization_revision: string | null }>();
  if (!held) return c.json({ settled: false, error_code: "reservation_not_found" }, 409);
  const seconds = Math.ceil(body.seconds);
  const providerCostMicros = body.cost_usd === undefined ? undefined : providerCostMicrosFromUsd(body.cost_usd);
  const chargeMicros = body.cost_usd === undefined ? body.cost_credits! * 10_000 : chargeMicrosFromProviderCost(body.cost_usd);
  const rateCardVersion = body.rate_card_version ?? RATE_CARD_VERSION;
  const now = new Date().toISOString();
  const hashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`stt-run:${orgId}:${body.run_id}`));
  const eventHash = Array.from(new Uint8Array(hashBytes)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const batch = await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare("UPDATE llm_token_reservations SET status='settled',updated_at=? WHERE org_id=? AND run_id=? AND status='held'").bind(now, orgId, body.run_id),
    c.env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO llm_token_run_settlements(org_id,run_id,actual_tokens,settled_at) VALUES(?,?,?,?)").bind(orgId, body.run_id, seconds, now),
    c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO usage_events
      (id,org_id,space_id,project_id,chat_id,event_type,quantity,recorded_at,event_hash,schema_version,unit,rate_card_version,cost_credits,provider,model_id,run_id,payer_kind,decision,metadata_json,provider_cost_micros,charge_micros,price_status,payer_id,originator_user_id,service_identity_id,service_authorization_revision,trace_id)
      VALUES(?,?,?,?,?,'stt_seconds',?,?,?,2,'seconds',?,?,?,?,?,'plan_quota','charged',?,?,?,?,?,?,?,?,?)`)
      .bind(`stt-run:${body.run_id}`, orgId, held.space_id, held.project_id, held.chat_id, seconds, now, eventHash, rateCardVersion, null,
        body.model_id.split("/")[0] ?? "unknown", body.model_id, body.run_id,
        JSON.stringify({ cost_usd: typeof body.cost_usd === "number" ? body.cost_usd : null, price_source: body.cost_usd === undefined ? "legacy_credits" : body.price_source ?? "unspecified_usd", generation_id: body.generation_id ?? null, billed_seconds: body.seconds }),
        providerCostMicros ?? null, chargeMicros ?? null, body.cost_usd === undefined ? "priced" : body.price_source === "model_estimate" ? "estimated" : "priced",
        held.payer_id ?? orgId, held.originator_user_id, held.service_identity_id, held.service_authorization_revision, currentTrace()?.traceId ?? null),
  ]);
  if (seconds > 0) await afterPlanUsage(c.env, orgId, `stt-run:${body.run_id}`);
  return c.json({ settled: true, seconds, ...(providerCostMicros !== undefined ? { provider_cost_micros: providerCostMicros } : {}), charge_micros: chargeMicros, deduplicated: (batch[2]?.meta.changes ?? 0) === 0 });
});
app.get("/internal/usage/stt/summary", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const planTier = await planOf(c.env.PLATFORM_DB, orgId, await spacePerson(c.env.PLATFORM_DB, orgId, c.req.query("space_id")));
  return c.json({ plan_tier: planTier, overage: await resolveAllowOverage(c.env.PLATFORM_DB, orgId), usage: await getSttUsageSummary(c.env.PLATFORM_DB, orgId, planTier) });
});

app.post("/internal/workflows/budget/reserve", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const body = await c.req.json<{
    reservation_id?: string; workflow_id?: string; space_id?: string; budget_key?: string; credits?: number; expires_at?: string;
    project_id?: string; installation_id?: string; installation_budget_credits?: number; installation_budget_revision?: number; runtime_tier?: number; originator_user_id?: string;
  }>().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error_code: "bad_request" }, 400);
  const id = body.reservation_id ?? body.workflow_id ?? "";
  const workflowId = body.workflow_id ?? "";
  const credits = body.credits;
  if (typeof id !== "string" || !id || typeof workflowId !== "string" || !workflowId || id !== workflowId || id.length > 160
    || typeof body.space_id !== "string" || !body.space_id || body.space_id.length > 160
    || typeof body.budget_key !== "string" || !body.budget_key || body.budget_key.length > 200
    || !Number.isSafeInteger(credits) || (credits ?? 0) <= 0 || (credits ?? 0) > 10_000_000
    || (body.expires_at !== undefined && typeof body.expires_at !== "string")) return c.json({ error_code: "bad_request" }, 400);
  const expiryMs = body.expires_at ? Date.parse(body.expires_at) : Date.now() + 86400_000;
  if (!Number.isFinite(expiryMs) || expiryMs <= Date.now() || expiryMs > Date.now() + 91 * 86400_000) return c.json({ error_code: "bad_request", message: "Invalid workflow reservation expiry" }, 400);
  const expiry = new Date(expiryMs).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");
  if ((body.project_id !== undefined && (typeof body.project_id !== "string" || body.project_id.length > 128))
    || (body.installation_id !== undefined && (typeof body.installation_id !== "string" || body.installation_id.length > MAX_INSTALLATION_ID))
    || ((body.installation_budget_credits === undefined) !== (body.installation_budget_revision === undefined))
    || (body.installation_budget_credits !== undefined && (!body.installation_id || !Number.isSafeInteger(body.installation_budget_credits)
      || body.installation_budget_credits < 1 || body.installation_budget_credits > 10_000_000 || credits! > body.installation_budget_credits))
    || (body.installation_budget_revision !== undefined && (!Number.isSafeInteger(body.installation_budget_revision) || body.installation_budget_revision < 1))
    || (body.runtime_tier !== undefined && (!Number.isInteger(body.runtime_tier) || body.runtime_tier < 1 || body.runtime_tier > 6))) return c.json({ error_code: "bad_request" }, 400);
  if (body.originator_user_id !== undefined && (typeof body.originator_user_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(body.originator_user_id)))
    return c.json({ error_code: "bad_request" }, 400);
  if (newPricing(c.env)) await attributeSpaceOwner(c.env.PLATFORM_DB, orgId, body.space_id, body);
  const existing = await c.env.PLATFORM_DB.prepare("SELECT id,status,credits,space_id,budget_key,project_id,installation_id,installation_budget_credits,installation_budget_revision,runtime_tier,originator_user_id FROM workflow_budget_reservations WHERE org_id = ? AND workflow_id = ?")
    .bind(orgId, workflowId).first<{ id: string; status: string; credits: number; space_id: string; budget_key: string; project_id: string | null;
      installation_id: string | null; installation_budget_credits: number | null; installation_budget_revision: number | null; runtime_tier: number | null; originator_user_id: string | null }>();
  const planTier = await resolvePlanTier(c.env.PLATFORM_DB, orgId);
  const quota = await checkQuota(c.env.QUOTA_CACHE, c.env.PLATFORM_DB, orgId, "infra_credits", planTier);
  // The separate monthly computer-time allowance, or (new pricing) the same credits everything else draws on.
  const admission = newPricing(c.env) ? await computeAdmission(c.env, orgId, planTier, body.originator_user_id, credits! * 10_000, workflowId) : null;
  const planGate: { sql: string; bindings: Array<string | number> } = admission ? { sql: admission.predicate, bindings: admission.bindings } : {
    sql: `? +
      (SELECT COALESCE(SUM(quantity),0) FROM usage_events WHERE org_id = ? AND event_type = 'infra_credits' AND recorded_at >= datetime('now','start of month') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown'))) +
      (SELECT COALESCE(SUM(credits),0) FROM workflow_budget_reservations WHERE org_id = ? AND status = 'held' AND julianday(expires_at) > julianday('now')) +
      (SELECT COALESCE(SUM(credits),0) FROM managed_service_credit_reservations WHERE org_id = ? AND (status='uncertain' OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))) <= ?`,
    bindings: [credits!, orgId, orgId, orgId, quota.limit],
  };
  if (existing) {
    if (existing.id !== id || existing.space_id !== body.space_id || existing.budget_key !== body.budget_key || existing.credits !== credits
      || existing.project_id !== (body.project_id ?? null) || existing.installation_id !== (body.installation_id ?? null)
      || existing.installation_budget_credits !== (body.installation_budget_credits ?? null)
      || existing.installation_budget_revision !== (body.installation_budget_revision ?? null)
      || existing.runtime_tier !== (body.runtime_tier ?? null) || existing.originator_user_id !== (body.originator_user_id ?? null)) return c.json({ error_code: "reservation_scope_conflict" }, 409);
    if (existing.status === "released") {
      const renewed = await c.env.PLATFORM_DB.prepare(`UPDATE workflow_budget_reservations SET status='held', credits=?, expires_at=?, updated_at=datetime('now')
        WHERE id=? AND org_id=? AND status='released'
        AND ${planGate.sql}
        AND (? IS NULL OR ? + (SELECT COALESCE(SUM(quantity),0) FROM usage_events WHERE org_id=? AND installation_id=? AND event_type='infra_credits'
          AND recorded_at>=datetime('now','start of month') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown')))
          + (SELECT COALESCE(SUM(credits),0) FROM workflow_budget_reservations WHERE org_id=? AND installation_id=? AND status='held'
            AND julianday(expires_at)>julianday('now') AND id<>?) <= ?)`)
        .bind(credits, expiry, existing.id, orgId, ...planGate.bindings,
          body.installation_budget_credits ?? null, credits, orgId, body.installation_id ?? "", orgId, body.installation_id ?? "", existing.id,
          body.installation_budget_credits ?? 0).run();
      if (!renewed.meta.changes) return c.json({ error_code: "infra_quota_exceeded", message: "Workflow retry budget is unavailable" }, 402);
    }
    if (existing.status === "settled") return c.json({ error_code: "reservation_already_settled" }, 409);
    return c.json({ reserved: true, reservation_id: existing.id, status: existing.status === "released" ? "held" : existing.status, credits }, 200);
  }
  const inserted = await c.env.PLATFORM_DB.prepare(`
    INSERT OR IGNORE INTO workflow_budget_reservations
      (id,org_id,space_id,workflow_id,budget_key,project_id,installation_id,installation_budget_credits,installation_budget_revision,runtime_tier,originator_user_id,credits,status,expires_at,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'held',?,datetime('now'),datetime('now')
    WHERE ${planGate.sql}
      AND (? IS NULL OR ? +
        (SELECT COALESCE(SUM(quantity),0) FROM usage_events WHERE org_id=? AND installation_id=? AND event_type='infra_credits'
          AND recorded_at>=datetime('now','start of month') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown'))) +
        (SELECT COALESCE(SUM(credits),0) FROM workflow_budget_reservations WHERE org_id=? AND installation_id=? AND status='held'
          AND julianday(expires_at)>julianday('now')) <= ?)
  `).bind(id, orgId, body.space_id, workflowId, body.budget_key, body.project_id ?? null, body.installation_id ?? null,
    body.installation_budget_credits ?? null, body.installation_budget_revision ?? null, body.runtime_tier ?? null, body.originator_user_id ?? null, credits, expiry,
    ...planGate.bindings,
    body.installation_budget_credits ?? null, credits, orgId, body.installation_id ?? "", orgId, body.installation_id ?? "",
    body.installation_budget_credits ?? 0).run();
  if (inserted.meta.changes === 0) {
    // Concurrent idempotent launches can both pass the initial read. If the other request
    // won the unique workflow insert, return its reservation instead of a false quota error.
    const raced = await c.env.PLATFORM_DB.prepare("SELECT id,status,credits,space_id,budget_key,project_id,installation_id,installation_budget_credits,installation_budget_revision,runtime_tier,originator_user_id FROM workflow_budget_reservations WHERE org_id = ? AND workflow_id = ?")
      .bind(orgId, workflowId).first<{ id: string; status: string; credits: number; space_id: string; budget_key: string; project_id: string | null;
        installation_id: string | null; installation_budget_credits: number | null; installation_budget_revision: number | null; runtime_tier: number | null; originator_user_id: string | null }>();
    if (raced) {
      if (raced.id !== id || raced.status !== "held" || raced.credits !== credits || raced.space_id !== body.space_id || raced.budget_key !== body.budget_key
        || raced.project_id !== (body.project_id ?? null) || raced.installation_id !== (body.installation_id ?? null)
        || raced.installation_budget_credits !== (body.installation_budget_credits ?? null)
        || raced.installation_budget_revision !== (body.installation_budget_revision ?? null) || raced.runtime_tier !== (body.runtime_tier ?? null)
        || raced.originator_user_id !== (body.originator_user_id ?? null))
        return c.json({ error_code: "reservation_scope_conflict" }, 409);
      return c.json({ reserved: true, reservation_id: raced.id, status: "held", credits }, 200);
    }
    const idCollision = await c.env.PLATFORM_DB.prepare("SELECT id FROM workflow_budget_reservations WHERE id = ?").bind(id).first<{ id: string }>();
    if (idCollision) return c.json({ error_code: "reservation_scope_conflict" }, 409);
    return c.json({ error_code: "infra_quota_exceeded", message: "Workflow budget is unavailable for this billing period",
      limit: admission ? admission.limits.monthlyCreditMicros! / 10_000 : quota.limit }, 402);
  }
  return c.json({ reserved: true, reservation_id: id, status: "held", credits,
    ...(body.installation_budget_credits !== undefined ? { installation_budget_credits: body.installation_budget_credits,
      installation_budget_revision: body.installation_budget_revision } : {}) }, 201);
});

app.post("/internal/workflows/budget/release", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const body = await c.req.json<{ reservation_id?: string }>();
  if (!body.reservation_id) return c.json({ error_code: "bad_request", message: "reservation_id is required" }, 400);
  const result = await c.env.PLATFORM_DB.prepare("UPDATE workflow_budget_reservations SET status = 'released', updated_at = datetime('now') WHERE id = ? AND org_id = ? AND status = 'held'")
    .bind(body.reservation_id, orgId).run();
  return c.json({ released: result.meta.changes > 0, reservation_id: body.reservation_id });
});

app.post("/internal/workflows/budget/settle", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const body = await c.req.json<{ reservation_id?: string; quantity?: number }>();
  if (!body.reservation_id) return c.json({ error_code: "bad_request", message: "reservation_id is required" }, 400);
  if (body.quantity !== undefined && (!Number.isSafeInteger(body.quantity) || body.quantity < 0)) return c.json({ error_code: "bad_request", message: "quantity must be a non-negative integer" }, 400);
  const eventHashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`workflow-budget:${orgId}:${body.reservation_id}:settle`));
  const eventHash = Array.from(new Uint8Array(eventHashBuffer)).map(byte => byte.toString(16).padStart(2, "0")).join("");
  const quantity = body.quantity ?? 0;
  const now = new Date().toISOString();
  const reservation = await c.env.PLATFORM_DB.prepare("SELECT space_id,workflow_id,credits,project_id,installation_id,runtime_tier,originator_user_id FROM workflow_budget_reservations WHERE id = ? AND org_id = ? AND status = 'held'")
    .bind(body.reservation_id, orgId).first<{ space_id: string; workflow_id: string; credits: number; project_id: string | null; installation_id: string | null; runtime_tier: number | null; originator_user_id: string | null }>();
  if (!reservation) {
    const prior = await c.env.PLATFORM_DB.prepare("SELECT r.status,u.quantity FROM workflow_budget_reservations r LEFT JOIN usage_events u ON u.org_id=r.org_id AND u.run_id=r.workflow_id AND u.event_type='infra_credits' WHERE r.id=? AND r.org_id=?")
      .bind(body.reservation_id, orgId).first<{ status: string; quantity: number | null }>();
    if (prior?.status === "settled") {
      if ((prior.quantity ?? 0) > 0) await afterPlanUsage(c.env, orgId, `workflow-run:${orgId}:${body.reservation_id}`);
      return c.json({ settled: true, reservation_id: body.reservation_id, charged: prior.quantity ?? 0, deduplicated: true });
    }
    return c.json({ settled: false, reservation_id: body.reservation_id });
  }
  const charged = Math.min(quantity, reservation.credits);
  const chargeMicros = charged * 10_000;
  const batch = await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare("UPDATE workflow_budget_reservations SET status = 'settled', updated_at = ? WHERE id = ? AND org_id = ? AND status = 'held'").bind(now, body.reservation_id, orgId),
    c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO usage_events
      (id,org_id,space_id,event_type,quantity,recorded_at,event_hash,schema_version,unit,rate_card_version,cost_credits,project_id,installation_id,run_id,runtime_tier,payer_kind,decision,charge_micros,price_status,payer_id,originator_user_id,trace_id)
      SELECT ?,?,?,'infra_credits',?,?,?,2,'credits',?,?,?,?,?,?,'plan_quota','charged',?,'priced',?,?,?
      WHERE EXISTS (SELECT 1 FROM workflow_budget_reservations WHERE id=? AND org_id=? AND status='settled')`)
      .bind(`workflow-run:${orgId}:${body.reservation_id}`, orgId, reservation.space_id, charged, now, eventHash,
        BILLING_CORE_RATE_CARD_VERSION, null, reservation.project_id, reservation.installation_id, reservation.workflow_id, reservation.runtime_tier, chargeMicros, orgId, reservation.originator_user_id, currentTrace()?.traceId ?? null, body.reservation_id, orgId),
  ]);
  if (charged > 0 && (batch[1]?.meta.changes ?? 0) > 0) {
    await recordUsageEvent(c.env.QUOTA_CACHE, orgId, "infra_credits");
    await tracedQueue(c.env.BILLING_EVENTS).send({
      type: "meter", org_id: orgId, space_id: reservation.space_id, event_type: "infra_credits", quantity: charged,
      event_id: `workflow-run:${orgId}:${body.reservation_id}`, payer_id: orgId, event_hash: eventHash, recorded_at: now, schema_version: 2, unit: "credits",
      rate_card_version: BILLING_CORE_RATE_CARD_VERSION, charge_micros: chargeMicros, price_status: "priced", run_id: reservation.workflow_id,
      ...(reservation.project_id ? { project_id: reservation.project_id } : {}),
      ...(reservation.installation_id ? { installation_id: reservation.installation_id } : {}),
      ...(reservation.runtime_tier !== null ? { runtime_tier: reservation.runtime_tier } : {}),
      ...(reservation.originator_user_id ? { originator_user_id: reservation.originator_user_id } : {}),
      payer_kind: "plan_quota", decision: "charged",
    });
  }
  if ((batch[0]?.meta.changes ?? 0) === 0 && (batch[1]?.meta.changes ?? 0) === 0) {
    const state = await c.env.PLATFORM_DB.prepare("SELECT status FROM workflow_budget_reservations WHERE id=? AND org_id=?")
      .bind(body.reservation_id, orgId).first<{ status: string }>();
    if (state?.status !== "settled") return c.json({ settled: false, reservation_id: body.reservation_id });
  }
  if (charged > 0) await afterPlanUsage(c.env, orgId, `workflow-run:${orgId}:${body.reservation_id}`);
  return c.json({ settled: true, reservation_id: body.reservation_id, charged, deduplicated: (batch[1]?.meta.changes ?? 0) === 0 });
});

// Provider operations share the existing monthly infra-credit allowance and usage ledger.
// Unlike short-lived workflow holds, an uncertain external effect has no automatic expiry.
function operatorKeyMatches(expected:string|undefined,provided:string){
  if(!expected||expected.length!==provided.length)return false;
  let difference=0;for(let index=0;index<expected.length;index++)difference|=expected.charCodeAt(index)^provided.charCodeAt(index);
  return difference===0;
}

app.post("/internal/managed-services/provider-cost-receipts/import",async c=>{
  if(!c.env.MANAGED_SERVICES_OPERATOR_SECRET)return c.json({error_code:"managed_service_operator_key_unavailable"},503);
  if(!operatorKeyMatches(c.env.MANAGED_SERVICES_OPERATOR_SECRET,c.req.header("x-managed-services-operator-key")??""))return c.json({error_code:"forbidden"},403);
  const actorId=c.req.header("x-managed-services-operator-id")??"";
  const body=await readBoundedRequestText(c.req.raw,256*1024).then(text=>JSON.parse(text) as {
    tenant_id?:string;space_id?:string;project_id?:string|null;receipts?:ManagedProviderCostReceiptInput[];
  }).catch(()=>null);
  if(!body||typeof body.tenant_id!=="string"||typeof body.space_id!=="string"||!Array.isArray(body.receipts))return c.json({error_code:"managed_provider_cost_receipts_invalid"},400);
  try{return c.json(await recordManagedProviderCostReceipts(c.env.PLATFORM_DB,{tenantId:body.tenant_id,spaceId:body.space_id,
    ...(body.project_id===undefined?{}:{projectId:body.project_id}),actorId,receipts:body.receipts}),201);}
  catch(error){const code=error instanceof Error&&error.message.startsWith("managed_provider_cost_")?error.message:"managed_provider_cost_receipt_failed";
    return c.json({error_code:code},code.includes("conflict")?409:400);}
});

app.post("/internal/managed-services/provider-cost-receipts/summary",async c=>{
  if(!c.env.MANAGED_SERVICES_OPERATOR_SECRET)return c.json({error_code:"managed_service_operator_key_unavailable"},503);
  if(!operatorKeyMatches(c.env.MANAGED_SERVICES_OPERATOR_SECRET,c.req.header("x-managed-services-operator-key")??""))return c.json({error_code:"forbidden"},403);
  const body=await readBoundedRequestText(c.req.raw,16*1024).then(text=>JSON.parse(text) as {
    tenant_id?:string;space_id?:string;provider?:string;service_id?:string;period_start?:string;period_end?:string;currency?:string;
  }).catch(()=>null);
  if(!body||typeof body.tenant_id!=="string"||typeof body.provider!=="string"||typeof body.period_start!=="string"
    ||typeof body.period_end!=="string"||typeof body.currency!=="string")return c.json({error_code:"managed_provider_cost_summary_invalid"},400);
  try{return c.json(await summarizeManagedProviderCostReceipts(c.env.PLATFORM_DB,{tenantId:body.tenant_id,
    ...(body.space_id?{spaceId:body.space_id}:{}),provider:body.provider,...(body.service_id?{serviceId:body.service_id}:{}),
    periodStart:body.period_start,periodEnd:body.period_end,currency:body.currency}));}
  catch(error){const code=error instanceof Error&&error.message.startsWith("managed_provider_cost_")?error.message:"managed_provider_cost_summary_failed";
    return c.json({error_code:code},400);}
});

app.post("/internal/managed-services/entitlements/verify",async c=>{
  if(!c.env.MANAGED_SERVICES_OPERATOR_SECRET)return c.json({error_code:"managed_service_operator_key_unavailable"},503);
  if(!operatorKeyMatches(c.env.MANAGED_SERVICES_OPERATOR_SECRET,c.req.header("x-managed-services-operator-key")??""))return c.json({error_code:"forbidden"},403);
  const body=await readBoundedRequestText(c.req.raw,64*1024).then(value=>JSON.parse(value) as {
    plan_tier?:string;provider?:string;service_id?:string;operation_name?:string;region?:string;price_version?:string;
    credits_per_operation?:number;max_credits_per_operation?:number;max_operations_per_period?:number|null;valid_until?:string;reason?:string;
  }).catch(()=>null);
  const actorId=c.req.header("x-managed-services-operator-id")??"";
  const allowedTiers=["free","growth","business","enterprise"];
  const now=new Date(),validUntil=Date.parse(body?.valid_until??"");
  if(!body||!allowedTiers.includes(body.plan_tier??"")||! /^[a-z][a-z0-9_-]{1,63}$/.test(body.provider??"")
    ||! /^[a-z][a-z0-9_.:-]{1,128}$/.test(body.service_id??"")||! /^[a-z][a-z0-9_.:-]{1,128}$/.test(body.operation_name??"")
    ||! /^[a-z0-9][a-z0-9-]{0,31}$/.test(body.region??"")||! /^[A-Za-z0-9._:-]{1,100}$/.test(body.price_version??"")
    ||(body.credits_per_operation!==undefined&&(!Number.isSafeInteger(body.credits_per_operation)||body.credits_per_operation<1||body.credits_per_operation>body.max_credits_per_operation!))
    ||(body.provider==="agentmail"&&body.service_id==="agentmail"&&["provision","renew"].includes(body.operation_name??"")&&body.credits_per_operation===undefined)
    ||!Number.isSafeInteger(body.max_credits_per_operation)||body.max_credits_per_operation!<1||body.max_credits_per_operation!>10_000_000
    ||(body.max_operations_per_period!==undefined&&body.max_operations_per_period!==null&&(!Number.isSafeInteger(body.max_operations_per_period)||body.max_operations_per_period<1||body.max_operations_per_period>100_000))
    ||!Number.isFinite(validUntil)||validUntil<=now.getTime()||validUntil>now.getTime()+180*86_400_000
    ||!actorId.match(/^[A-Za-z0-9._:@-]{1,160}$/)||!body.reason||body.reason.trim().length<10||body.reason.length>500){
    return c.json({error_code:"managed_service_entitlement_verification_invalid"},400);
  }
  const capability=await c.env.PLATFORM_DB.prepare(`SELECT version,operations_json,regions_json,account_modes_json,metering_json,status,valid_until
    FROM managed_service_capability_versions WHERE provider=? AND service_id=? ORDER BY version DESC LIMIT 1`)
    .bind(body.provider,body.service_id).first<{version:number;operations_json:string;regions_json:string;account_modes_json:string;metering_json:string;status:string;valid_until:string|null}>();
  if(!capability||capability.status!=="verified"||!capability.valid_until||capability.valid_until<=now.toISOString())return c.json({error_code:"managed_service_capability_unverified"},409);
  try{
    const operations=JSON.parse(capability.operations_json) as unknown[],regions=JSON.parse(capability.regions_json) as unknown[],modes=JSON.parse(capability.account_modes_json) as unknown[];
    const metering=JSON.parse(capability.metering_json) as Record<string,unknown>;
    if(!operations.includes(body.operation_name)||!regions.includes(body.region)||!modes.includes("naelao_managed")||metering.priceVersion!==body.price_version)
      return c.json({error_code:"managed_service_entitlement_evidence_mismatch"},409);
  }catch{return c.json({error_code:"managed_service_capability_invalid"},409);}
  const at=now.toISOString(),auditId=`msea_${crypto.randomUUID().replaceAll("-","")}`;
  const result=await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(`INSERT INTO managed_service_plan_entitlements(
      plan_tier,provider,service_id,capability_version,operation_name,region,price_version,max_credits_per_operation,max_operations_per_period,
      credits_per_operation,status,verified_by,verified_at,valid_until,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,'active',?,?,?, ?,?)
      ON CONFLICT(plan_tier,provider,service_id,operation_name,region) DO UPDATE SET capability_version=excluded.capability_version,
        price_version=excluded.price_version,max_credits_per_operation=excluded.max_credits_per_operation,max_operations_per_period=excluded.max_operations_per_period,
        credits_per_operation=excluded.credits_per_operation,
        status='active',verified_by=excluded.verified_by,verified_at=excluded.verified_at,valid_until=excluded.valid_until,updated_at=excluded.updated_at`)
      .bind(body.plan_tier,body.provider,body.service_id,capability.version,body.operation_name,body.region,body.price_version,body.max_credits_per_operation,
        body.max_operations_per_period??null,body.credits_per_operation??null,actorId,at,new Date(validUntil).toISOString(),at,at),
    c.env.PLATFORM_DB.prepare(`INSERT INTO managed_service_entitlement_audit(id,plan_tier,provider,service_id,operation_name,region,action,actor_id,reason,created_at)
      SELECT ?,?,?,?,?,?,'verified',?,?,? WHERE EXISTS(SELECT 1 FROM managed_service_plan_entitlements WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND region=? AND status='active' AND verified_at=?)`)
      .bind(auditId,body.plan_tier,body.provider,body.service_id,body.operation_name,body.region,actorId,body.reason.trim(),at,
        body.plan_tier,body.provider,body.service_id,body.operation_name,body.region,at),
  ]);
  if(!result[0]?.meta.changes||!result[1]?.meta.changes)return c.json({error_code:"managed_service_entitlement_verification_conflict"},409);
  return c.json({verified:true,planTier:body.plan_tier,provider:body.provider,serviceId:body.service_id,operation:body.operation_name,region:body.region,
    ...(body.credits_per_operation!==undefined?{creditsPerOperation:body.credits_per_operation}:{}),capabilityVersion:capability.version,validUntil:new Date(validUntil).toISOString()});
});

app.post("/internal/managed-services/entitlements/disable",async c=>{
  if(!c.env.MANAGED_SERVICES_OPERATOR_SECRET)return c.json({error_code:"managed_service_operator_key_unavailable"},503);
  if(!operatorKeyMatches(c.env.MANAGED_SERVICES_OPERATOR_SECRET,c.req.header("x-managed-services-operator-key")??""))return c.json({error_code:"forbidden"},403);
  const body=await readBoundedRequestText(c.req.raw,16*1024).then(value=>JSON.parse(value) as {plan_tier?:string;provider?:string;service_id?:string;operation_name?:string;region?:string;reason?:string}).catch(()=>null);
  const actorId=c.req.header("x-managed-services-operator-id")??"";
  if(!body||!body.plan_tier||!body.provider||!body.service_id||!body.operation_name||!body.region||!body.reason||body.reason.trim().length<10||body.reason.length>500||! /^[A-Za-z0-9._:@-]{1,160}$/.test(actorId))return c.json({error_code:"managed_service_entitlement_disable_invalid"},400);
  const key=[body.plan_tier,body.provider,body.service_id,body.operation_name,body.region];
  const prior=await c.env.PLATFORM_DB.prepare(`SELECT status FROM managed_service_plan_entitlements WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND region=?`)
    .bind(...key).first<{status:string}>();
  if(!prior)return c.json({error_code:"managed_service_entitlement_not_found"},404);
  if(prior.status==="disabled")return c.json({disabled:true,deduplicated:true});
  const at=new Date().toISOString(),auditId=`msea_${crypto.randomUUID().replaceAll("-","")}`;
  const result=await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(`UPDATE managed_service_plan_entitlements SET status='disabled',updated_at=? WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND region=? AND status IN ('draft','active')`)
      .bind(at,...key),
    c.env.PLATFORM_DB.prepare(`INSERT INTO managed_service_entitlement_audit(id,plan_tier,provider,service_id,operation_name,region,action,actor_id,reason,created_at)
      SELECT ?,?,?,?, ?,?,'disabled',?,?,? WHERE EXISTS(SELECT 1 FROM managed_service_plan_entitlements WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND region=? AND status='disabled' AND updated_at=?)`)
      .bind(auditId,...key,actorId,body.reason.trim(),at,...key,at),
  ]);
  if(!result[0]?.meta.changes||!result[1]?.meta.changes)return c.json({error_code:"managed_service_entitlement_disable_conflict"},409);
  return c.json({disabled:true});
});

app.post("/internal/managed-services/model-entitlements/verify",async c=>{
  if(!c.env.MANAGED_SERVICES_OPERATOR_SECRET)return c.json({error_code:"managed_service_operator_key_unavailable"},503);
  if(!operatorKeyMatches(c.env.MANAGED_SERVICES_OPERATOR_SECRET,c.req.header("x-managed-services-operator-key")??""))return c.json({error_code:"forbidden"},403);
  const body=await readBoundedRequestText(c.req.raw,64*1024).then(value=>JSON.parse(value) as {
    plan_tier?:string;provider?:string;service_id?:string;operation_name?:string;model_id?:string;region?:string;price_version?:string;
    credits_per_operation?:number;max_output_tokens?:number;max_credits_per_operation?:number;max_operations_per_period?:number|null;valid_until?:string;reason?:string;evidence?:unknown;
  }).catch(()=>null);
  const actorId=c.req.header("x-managed-services-operator-id")??"";
  const tiers=["free","growth","business","enterprise"],now=new Date(),until=Date.parse(body?.valid_until??"");
  const evidence=Array.isArray(body?.evidence)?body.evidence:[];
  const validEvidence=evidence.length>0&&evidence.length<=10&&evidence.every(candidate=>{
    if(!candidate||typeof candidate!=="object"||Array.isArray(candidate))return false;
    const item=candidate as Record<string,unknown>;
    if(typeof item.url!=="string"||typeof item.checkedAt!=="string")return false;
    try{const url=new URL(item.url),checked=Date.parse(item.checkedAt);return url.protocol==="https:"&&!url.username&&!url.password&&Number.isFinite(checked)&&checked<=now.getTime()+60_000
      &&(item.note===undefined||typeof item.note==="string"&&item.note.length<=500);}catch{return false;}
  });
  if(!body||!tiers.includes(body.plan_tier??"")||! /^[a-z][a-z0-9_-]{1,63}$/.test(body.provider??"")
    ||! /^[a-z][a-z0-9_.:-]{1,128}$/.test(body.service_id??"")||! /^[a-z][a-z0-9_.:-]{1,128}$/.test(body.operation_name??"")
    ||! /^@?[A-Za-z0-9][A-Za-z0-9@._:/-]{0,198}$/.test(body.model_id??"")||! /^[a-z0-9][a-z0-9-]{0,31}$/.test(body.region??"")
    ||! /^[A-Za-z0-9._:-]{1,100}$/.test(body.price_version??"")||!Number.isSafeInteger(body.credits_per_operation)
    ||body.credits_per_operation!<1||!Number.isSafeInteger(body.max_output_tokens)||body.max_output_tokens!<1||body.max_output_tokens!>4096
    ||!Number.isSafeInteger(body.max_credits_per_operation)||body.credits_per_operation!>body.max_credits_per_operation!
    ||body.max_credits_per_operation!<1||body.max_credits_per_operation!>10_000_000
    ||(body.max_operations_per_period!==undefined&&body.max_operations_per_period!==null&&(!Number.isSafeInteger(body.max_operations_per_period)||body.max_operations_per_period<1||body.max_operations_per_period>100_000))
    ||!Number.isFinite(until)||until<=now.getTime()||until>now.getTime()+180*86_400_000
    ||!validEvidence||! /^[A-Za-z0-9._:@-]{1,160}$/.test(actorId)||!body.reason||body.reason.trim().length<10||body.reason.length>500)
    return c.json({error_code:"managed_service_model_entitlement_verification_invalid"},400);
  const capability=await c.env.PLATFORM_DB.prepare(`SELECT version,operations_json,regions_json,account_modes_json,metering_json,status,valid_until
    FROM managed_service_capability_versions WHERE provider=? AND service_id=? ORDER BY version DESC LIMIT 1`)
    .bind(body.provider,body.service_id).first<{version:number;operations_json:string;regions_json:string;account_modes_json:string;metering_json:string;status:string;valid_until:string|null}>();
  if(!capability||capability.status!=="verified"||!capability.valid_until||capability.valid_until<=now.toISOString())return c.json({error_code:"managed_service_capability_unverified"},409);
  try{
    const operations=JSON.parse(capability.operations_json) as unknown[],regions=JSON.parse(capability.regions_json) as unknown[],modes=JSON.parse(capability.account_modes_json) as unknown[];
    const metering=JSON.parse(capability.metering_json) as Record<string,unknown>;
    if(!operations.includes(body.operation_name)||!regions.includes(body.region)||!modes.includes("naelao_managed")||metering.priceVersion!==body.price_version)
      return c.json({error_code:"managed_service_model_entitlement_evidence_mismatch"},409);
  }catch{return c.json({error_code:"managed_service_capability_invalid"},409);}
  if(until>Date.parse(capability.valid_until))return c.json({error_code:"managed_service_model_entitlement_outlives_capability"},400);
  const evidenceJson=JSON.stringify(evidence),evidenceSha256=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(evidenceJson)))].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  const at=now.toISOString(),auditId=`msmea_${crypto.randomUUID().replaceAll("-","")}`;
  const result=await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(`INSERT INTO managed_service_model_entitlements
      (plan_tier,provider,service_id,capability_version,operation_name,model_id,region,price_version,max_credits_per_operation,max_operations_per_period,
       credits_per_operation,max_output_tokens,evidence_json,evidence_sha256,status,verified_by,verified_at,valid_until,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?)
      ON CONFLICT(plan_tier,provider,service_id,operation_name,model_id,region) DO UPDATE SET capability_version=excluded.capability_version,
       price_version=excluded.price_version,max_credits_per_operation=excluded.max_credits_per_operation,max_operations_per_period=excluded.max_operations_per_period,
       credits_per_operation=excluded.credits_per_operation,max_output_tokens=excluded.max_output_tokens,
       evidence_json=excluded.evidence_json,evidence_sha256=excluded.evidence_sha256,status='active',verified_by=excluded.verified_by,
       verified_at=excluded.verified_at,valid_until=excluded.valid_until,updated_at=excluded.updated_at`)
      .bind(body.plan_tier,body.provider,body.service_id,capability.version,body.operation_name,body.model_id,body.region,body.price_version,
        body.max_credits_per_operation,body.max_operations_per_period??null,body.credits_per_operation,body.max_output_tokens,evidenceJson,evidenceSha256,actorId,at,new Date(until).toISOString(),at,at),
    c.env.PLATFORM_DB.prepare(`INSERT INTO managed_service_model_entitlement_audit
      (id,plan_tier,provider,service_id,operation_name,model_id,region,action,actor_id,reason,evidence_sha256,created_at)
      SELECT ?,?,?,?,?,?,?,'verified',?,?,?,? WHERE EXISTS(SELECT 1 FROM managed_service_model_entitlements
       WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND model_id=? AND region=? AND status='active' AND verified_at=?)`)
      .bind(auditId,body.plan_tier,body.provider,body.service_id,body.operation_name,body.model_id,body.region,actorId,body.reason.trim(),evidenceSha256,at,
        body.plan_tier,body.provider,body.service_id,body.operation_name,body.model_id,body.region,at),
  ]);
  if(!result[0]?.meta.changes||!result[1]?.meta.changes)return c.json({error_code:"managed_service_model_entitlement_verification_conflict"},409);
  return c.json({verified:true,planTier:body.plan_tier,provider:body.provider,serviceId:body.service_id,operation:body.operation_name,
    modelId:body.model_id,region:body.region,creditsPerOperation:body.credits_per_operation,maxOutputTokens:body.max_output_tokens,
    capabilityVersion:capability.version,evidenceSha256,validUntil:new Date(until).toISOString()});
});

app.post("/internal/managed-services/model-entitlements/disable",async c=>{
  if(!c.env.MANAGED_SERVICES_OPERATOR_SECRET)return c.json({error_code:"managed_service_operator_key_unavailable"},503);
  if(!operatorKeyMatches(c.env.MANAGED_SERVICES_OPERATOR_SECRET,c.req.header("x-managed-services-operator-key")??""))return c.json({error_code:"forbidden"},403);
  const body=await readBoundedRequestText(c.req.raw,16*1024).then(value=>JSON.parse(value) as {plan_tier?:string;provider?:string;service_id?:string;operation_name?:string;model_id?:string;region?:string;reason?:string}).catch(()=>null);
  const actorId=c.req.header("x-managed-services-operator-id")??"";
  if(!body||!body.plan_tier||!body.provider||!body.service_id||!body.operation_name||!body.model_id||!body.region||!body.reason
    ||body.reason.trim().length<10||body.reason.length>500||! /^[A-Za-z0-9._:@-]{1,160}$/.test(actorId))return c.json({error_code:"managed_service_model_entitlement_disable_invalid"},400);
  const key=[body.plan_tier,body.provider,body.service_id,body.operation_name,body.model_id,body.region];
  const prior=await c.env.PLATFORM_DB.prepare(`SELECT status FROM managed_service_model_entitlements WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND model_id=? AND region=?`)
    .bind(...key).first<{status:string}>();
  if(!prior)return c.json({error_code:"managed_service_model_entitlement_not_found"},404);
  if(prior.status==="disabled")return c.json({disabled:true,deduplicated:true});
  const at=new Date().toISOString(),auditId=`msmea_${crypto.randomUUID().replaceAll("-","")}`;
  const result=await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(`UPDATE managed_service_model_entitlements SET status='disabled',updated_at=?
      WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND model_id=? AND region=? AND status IN ('draft','active')`).bind(at,...key),
    c.env.PLATFORM_DB.prepare(`INSERT INTO managed_service_model_entitlement_audit
      (id,plan_tier,provider,service_id,operation_name,model_id,region,action,actor_id,reason,created_at)
      SELECT ?,?,?,?,?,?,?,'disabled',?,?,? WHERE EXISTS(SELECT 1 FROM managed_service_model_entitlements
       WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND model_id=? AND region=? AND status='disabled' AND updated_at=?)`)
      .bind(auditId,...key,actorId,body.reason.trim(),at,...key,at),
  ]);
  if(!result[0]?.meta.changes||!result[1]?.meta.changes)return c.json({error_code:"managed_service_model_entitlement_disable_conflict"},409);
  return c.json({disabled:true});
});

// MS-39: the refusal shape with MANAGED_LIMITS_COMPOSED_ENABLED on. `limit_kind` names the limit that bound.
function budgetExceeded(c: { json: (body: unknown, status: 402) => Response }, bound: BindingLimit, periodDays: number): Response {
  return c.json({ error_code: "budget_exceeded", limit_kind: bound.limit_kind, remaining_credits: bound.remaining_credits,
    ...(bound.limit_kind === "mandate_period" ? { period_days: periodDays } : {}) }, 402);
}

app.post("/internal/managed-services/credits/reserve", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{
    reservation_id?: string; operation_id?: string; space_id?: string; project_id?: string | null; requester_user_id?: string;
    provider?: string; service_id?: string; operation_name?: string; model_id?: string; quote_id?: string; region?: string; payer_type?: string; payer_id?: string; agentport_agent_id?: string; payer_mandate_id?:string;
    credits?: number; price_version?: string; expires_in_seconds?: number; composed_limits?: unknown;
  }>().catch(() => null);
  const composed = c.env.MANAGED_LIMITS_COMPOSED_ENABLED === "true";
  const reservationId = body?.reservation_id ?? "", operationId = body?.operation_id ?? "";
  const credits = body?.credits ?? 0, expiresIn = body?.expires_in_seconds ?? 172800;
  // MS-29: with MANAGED_OFFERINGS_ENABLED, admission and the quote requirement come from offering data (MS-28
  // admission, fail closed); otherwise the original rules apply unchanged. Admission runs only for a request whose
  // routing fields are well-formed, so malformed requests still get the ordinary 400 below.
  let quoteRules = legacyReserveQuoteRules(body);
  let heldReplay = false;
  // An idempotent replay of an existing reservation (same id, operation and scope) returns it before admission runs, so a
  // crash-retry is not refused only because the offering was disabled in between. Expired holds fall through to admission.
  if (c.env.MANAGED_OFFERINGS_ENABLED === "true" && orgId && /^[A-Za-z0-9._:-]{1,200}$/.test(reservationId) && /^[A-Za-z0-9._:-]{1,200}$/.test(operationId)
    && typeof body?.space_id === "string" && typeof body?.provider === "string" && typeof body?.service_id === "string" && typeof body?.operation_name === "string"
    && body.payer_type === "organization" && body.payer_id === orgId && Number.isSafeInteger(credits)) {
    const replay = await c.env.PLATFORM_DB.prepare(`SELECT id,status,credits,expires_at FROM managed_service_credit_reservations
      WHERE org_id=? AND operation_id=? AND id=? AND space_id=? AND provider=? AND service_id=? AND operation_name=? AND payer_type=? AND payer_id=? AND credits=?
        AND originator_user_id IS ?
        AND status IN ('held','settled','uncertain')`)
      .bind(orgId, operationId, reservationId, body.space_id, body.provider, body.service_id, body.operation_name, body.payer_type, body.payer_id, credits, body.requester_user_id ?? null)
      .first<{ id: string; status: string; credits: number; expires_at: string | null }>();
    if (replay && replay.status !== "held") return c.json({ reserved: true, reservation_id: replay.id, status: replay.status, credits, deduplicated: true });
    // A live hold is still rechecked below against the mandate, entitlement, capability and quota (as flag off); only offering
    // admission is skipped, and a supplied quote is validated as required.
    if (replay && (!replay.expires_at || Date.parse(replay.expires_at) > Date.now())) {
      heldReplay = true;
      quoteRules = offeringReserveRules(body?.quote_id ? "always" : "none", body?.operation_name ?? "");
    }
  }
  if (c.env.MANAGED_OFFERINGS_ENABLED === "true" && !heldReplay
    && orgId && /^[a-z][a-z0-9_-]{1,63}$/.test(body?.provider ?? "") && /^[a-z][a-z0-9_.:-]{1,128}$/.test(body?.service_id ?? "")
    && /^[a-z][a-z0-9_.:-]{1,128}$/.test(body?.operation_name ?? "") && /^[a-z0-9][a-z0-9-]{0,31}$/.test(body?.region ?? "")) {
    const admission = await resolveOfferingReserveRules(c.env.PLATFORM_DB, {
      tenantId: orgId, provider: body!.provider!, serviceId: body!.service_id!, operationName: body!.operation_name!, region: body!.region!,
    });
    if (!admission.ok) return c.json({ error_code: admission.error_code }, 403);
    quoteRules = admission.rules;
  }
  const operationRequiresQuote = quoteRules.quoteRequired;
  if (!orgId || !/^[A-Za-z0-9._:-]{1,200}$/.test(reservationId) || !/^[A-Za-z0-9._:-]{1,200}$/.test(operationId)
    || typeof body?.space_id !== "string" || body.space_id.length < 1 || body.space_id.length > 160
    || (body.project_id !== undefined && body.project_id !== null && (typeof body.project_id !== "string" || body.project_id.length > 128))
    || !/^[a-z][a-z0-9_-]{1,63}$/.test(body.provider ?? "") || !/^[a-z][a-z0-9_.:-]{1,128}$/.test(body.service_id ?? "")
    || !/^[a-z][a-z0-9_.:-]{1,128}$/.test(body.operation_name ?? "")
    || (body.model_id !== undefined && !/^@?[A-Za-z0-9][A-Za-z0-9@._:/-]{0,198}$/.test(body.model_id))
    || (body.quote_id !== undefined && !/^msq_[A-Fa-f0-9]{32}$/.test(body.quote_id))
    || (operationRequiresQuote && body.quote_id === undefined)
    || (body.requester_user_id !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(body.requester_user_id))
    || (operationRequiresQuote && (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(body.requester_user_id ?? "")))
    || (body.agentport_agent_id !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(body.agentport_agent_id))
    || (body.payer_mandate_id !== undefined && !/^[A-Za-z0-9._:-]{1,200}$/.test(body.payer_mandate_id))
    || body.payer_type !== "organization" || body.payer_id !== orgId
    || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(body.region ?? "")
    || !Number.isSafeInteger(credits) || credits < 1 || credits > 10_000_000
    || !/^[A-Za-z0-9._:-]{1,100}$/.test(body.price_version ?? "")
    || !Number.isSafeInteger(expiresIn) || expiresIn < 60 || expiresIn > 91 * 86400) return c.json({ error_code: "bad_request" }, 400);
  // MS-39: externally owned limits (per-install, per-goal, Project spend, grant maxSpend) arrive as caller-computed headroom.
  const parsedLimits = composed ? parseExternalLimits(body.composed_limits) : { ok: true as const, limits: [] as ExternalLimit[] };
  if (!parsedLimits.ok) return c.json({ error_code: "bad_request" }, 400);
  const externalLimits = parsedLimits.limits;
  const composedLimitsJson = composed ? JSON.stringify(externalLimits) : null;
  const existing = await c.env.PLATFORM_DB.prepare(`SELECT id,space_id,project_id,provider,service_id,operation_name,model_id,quote_id,region,payer_type,payer_id,agentport_agent_id,payer_mandate_id,credits,price_version,status,expires_at,originator_user_id
    FROM managed_service_credit_reservations WHERE org_id=? AND operation_id=?`).bind(orgId, operationId)
    .first<{ id:string;space_id:string;project_id:string|null;provider:string;service_id:string;operation_name:string;model_id:string|null;quote_id:string|null;region:string;payer_type:string;payer_id:string;agentport_agent_id:string|null;payer_mandate_id:string|null;credits:number;price_version:string;status:string;expires_at:string|null;originator_user_id:string|null }>();
  let existingHeld = false;
  if (existing) {
    const priorMandate = existing.payer_mandate_id
      ? await c.env.PLATFORM_DB.prepare(`SELECT id,status,expires_at FROM managed_service_payer_mandates
          WHERE id=? AND tenant_id=? AND payer_type=? AND payer_id=? AND agentport_agent_id IS ? LIMIT 1`)
          .bind(existing.payer_mandate_id,orgId,body.payer_type,body.payer_id,body.agentport_agent_id ?? null)
          .first<{id:string;status:string;expires_at:string|null}>()
      : null;
    const same = existing.id === reservationId && existing.space_id === body.space_id && existing.project_id === (body.project_id ?? null)
      && existing.provider === body.provider && existing.service_id === body.service_id && existing.operation_name === body.operation_name
      && existing.model_id === (body.model_id ?? null)
      && existing.quote_id === (body.quote_id ?? null)
      && existing.region === body.region
      && existing.payer_type === body.payer_type && existing.payer_id === body.payer_id
      && existing.agentport_agent_id === (body.agentport_agent_id ?? null)
      && existing.originator_user_id === (body.requester_user_id ?? null)
      && (body.payer_mandate_id === undefined || existing.payer_mandate_id === body.payer_mandate_id)
      && priorMandate?.id === existing.payer_mandate_id
      && existing.credits === credits && existing.price_version === body.price_version;
    if (!same) return c.json({ error_code: existing.status === "settled" ? "reservation_already_settled" : "reservation_identity_conflict" }, 409);
    // A retry after the caller lost the settlement response must be able to resume the
    // operation. Returning the already-settled reservation is safe: settle is idempotent
    // and the usage event has a stable ID.
    if (existing.status === "settled" || existing.status === "uncertain")
      return c.json({ reserved:true,reservation_id:existing.id,status:existing.status,credits,deduplicated:true });
    if (existing.status !== "held") return c.json({ error_code:"reservation_identity_conflict" },409);
    existingHeld = true;
  }
  const operationScope=`${body.provider}:${body.service_id}:${body.operation_name}`;
  const mandate=body.payer_mandate_id
    ? await c.env.PLATFORM_DB.prepare(`SELECT id,agentport_agent_id,max_credits_per_operation,max_credits_per_period,period_days,auto_renew FROM managed_service_payer_mandates
        WHERE id=? AND tenant_id=? AND payer_type=? AND payer_id=? AND status='active' AND (expires_at IS NULL OR expires_at>?)
          AND agentport_agent_id IS ? AND EXISTS(SELECT 1 FROM json_each(operation_scopes_json) WHERE value=?) LIMIT 1`)
        .bind(body.payer_mandate_id,orgId,body.payer_type,body.payer_id,new Date().toISOString(),body.agentport_agent_id ?? null,operationScope)
        .first<{id:string;agentport_agent_id:string|null;max_credits_per_operation:number;max_credits_per_period:number|null;period_days:number;auto_renew:number}>()
    : await c.env.PLATFORM_DB.prepare(`SELECT id,agentport_agent_id,max_credits_per_operation,max_credits_per_period,period_days,auto_renew FROM managed_service_payer_mandates
        WHERE tenant_id=? AND payer_type=? AND payer_id=? AND status='active' AND (expires_at IS NULL OR expires_at>?)
          AND agentport_agent_id IS ? AND EXISTS(SELECT 1 FROM json_each(operation_scopes_json) WHERE value=?) LIMIT 1`)
        .bind(orgId,body.payer_type,body.payer_id,new Date().toISOString(),body.agentport_agent_id ?? null,operationScope)
        .first<{id:string;agentport_agent_id:string|null;max_credits_per_operation:number;max_credits_per_period:number|null;period_days:number;auto_renew:number}>();
  if(!mandate)return c.json({error_code:"payer_mandate_required"},403);
  if(existingHeld && existing?.payer_mandate_id !== mandate.id)return c.json({error_code:"payer_mandate_changed"},403);
  if(credits>mandate.max_credits_per_operation)return composed
    ?c.json({error_code:"budget_exceeded",limit_kind:"mandate_per_operation",remaining_credits:mandate.max_credits_per_operation,legacy_error_code:"payer_mandate_limit_exceeded"},402)
    :c.json({error_code:"payer_mandate_limit_exceeded"},402);
  if(body.operation_name==="renew"&&mandate.auto_renew!==1)return c.json({error_code:"payer_mandate_auto_renew_required"},403);
  if(existingHeld && mandate.max_credits_per_period!==null){
    const scopedSpend=await c.env.PLATFORM_DB.prepare(`SELECT COALESCE(SUM(CASE WHEN status='settled' THEN COALESCE(settled_credits,credits) ELSE credits END),0) AS credits
      FROM managed_service_credit_reservations WHERE org_id=? AND agentport_agent_id IS ? AND payer_mandate_id=? AND operation_id<>?
        AND created_at>=datetime('now','-' || ? || ' days')
        AND (status IN ('settled','uncertain') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))`)
      .bind(orgId,body.agentport_agent_id??null,mandate.id,operationId,mandate.period_days).first<{credits:number}>();
    if((scopedSpend?.credits??0)+credits>mandate.max_credits_per_period)
      return composed
        ?c.json({error_code:"budget_exceeded",limit_kind:"mandate_period",remaining_credits:Math.max(0,mandate.max_credits_per_period-(scopedSpend?.credits??0)),period_days:mandate.period_days,legacy_error_code:"payer_mandate_period_limit_exceeded"},402)
        :c.json({error_code:"payer_mandate_period_limit_exceeded",period_days:mandate.period_days},402);
  }
  const planTier = await planOf(c.env.PLATFORM_DB, orgId, await spacePerson(c.env.PLATFORM_DB, orgId, body.space_id));
  const entitlement = body.model_id
    ? await c.env.PLATFORM_DB.prepare(`SELECT capability_version,price_version,max_credits_per_operation,max_operations_per_period,credits_per_operation,valid_until
        FROM managed_service_model_entitlements WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND model_id=? AND region=?
          AND status='active' AND verified_by IS NOT NULL AND verified_at IS NOT NULL AND valid_until>? LIMIT 1`)
        .bind(planTier,body.provider,body.service_id,body.operation_name,body.model_id,body.region,new Date().toISOString())
        .first<{capability_version:number;price_version:string;max_credits_per_operation:number;max_operations_per_period:number|null;credits_per_operation:number|null;valid_until:string}>()
    : await c.env.PLATFORM_DB.prepare(`SELECT capability_version,price_version,max_credits_per_operation,max_operations_per_period,credits_per_operation,valid_until
        FROM managed_service_plan_entitlements WHERE plan_tier=? AND provider=? AND service_id=? AND operation_name=? AND region=?
          AND status='active' AND verified_by IS NOT NULL AND verified_at IS NOT NULL AND valid_until>? LIMIT 1`)
        .bind(planTier,body.provider,body.service_id,body.operation_name,body.region,new Date().toISOString())
        .first<{capability_version:number;price_version:string;max_credits_per_operation:number;max_operations_per_period:number|null;credits_per_operation:number|null;valid_until:string}>();
  if(!entitlement)return c.json({error_code:"managed_service_not_entitled"},403);
  let acceptedPinnedQuote=false;
  let acceptedPinnedCapabilityVersion:number|null=null;
  if(operationRequiresQuote&&body.quote_id&&body.requester_user_id){
    const pinned=await c.env.PLATFORM_DB.prepare(`SELECT q.capability_version FROM managed_service_operation_quotes q
      JOIN managed_service_operations o ON o.operation_id=q.operation_id AND o.tenant_id=q.tenant_id
      WHERE q.quote_id=? AND q.tenant_id=? AND q.space_id=? AND q.project_id IS ? AND q.requester_user_id=? AND q.plan_tier=?
        AND q.provider=? AND q.service_id=? AND q.operation_name=? AND q.model_id IS ? AND q.region=?
        AND q.price_version=? AND q.credits=? AND q.status='consumed' AND q.operation_id=?
        AND o.quote_id=q.quote_id AND ${quoteRules.pinnedQuoteBindingSql} AND o.status='running'
        AND o.provider=q.provider AND o.service_id=q.service_id AND o.operation_name=q.operation_name AND o.model_id IS q.model_id AND o.region=q.region
        AND o.capability_version=q.capability_version`).bind(body.quote_id,orgId,body.space_id,body.project_id??null,body.requester_user_id,
          planTier,body.provider,body.service_id,body.operation_name,body.model_id??null,body.region,body.price_version,credits,operationId)
      .first<{capability_version:number}>();
    acceptedPinnedQuote=!!pinned;
    acceptedPinnedCapabilityVersion=pinned?.capability_version??null;
  }
  // A consumed quote remains the price authority for that exact running operation after
  // repricing, but altered/unbound requests must still match the active price.
  if(entitlement.price_version!==body.price_version&&(!operationRequiresQuote||!acceptedPinnedQuote))
    return c.json({error_code:"managed_service_price_version_conflict"},409);
  const modelCreditsPerOperation:number|null="credits_per_operation" in entitlement&&typeof entitlement.credits_per_operation==="number"?entitlement.credits_per_operation:null;
  if(body.model_id&&(!Number.isSafeInteger(modelCreditsPerOperation)||modelCreditsPerOperation!<1))
    return c.json({error_code:"managed_service_model_price_unconfigured"},403);
  if(body.model_id&&credits!==modelCreditsPerOperation&&!acceptedPinnedQuote)
    return c.json({error_code:"managed_service_model_price_conflict"},409);
  if(quoteRules.exactPriceWithoutModel&&credits!==modelCreditsPerOperation&&!acceptedPinnedQuote)
    return c.json({error_code:"managed_service_price_conflict"},409);
  if(credits>entitlement.max_credits_per_operation)return composed
    ?c.json({error_code:"budget_exceeded",limit_kind:"entitlement_per_operation",remaining_credits:entitlement.max_credits_per_operation,legacy_error_code:"managed_service_entitlement_limit_exceeded"},402)
    :c.json({error_code:"managed_service_entitlement_limit_exceeded"},402);
  const admittedCapabilityVersion=acceptedPinnedCapabilityVersion??entitlement.capability_version;
  const capability=await c.env.PLATFORM_DB.prepare(`SELECT operations_json,regions_json,account_modes_json,status,valid_until FROM managed_service_capability_versions
    WHERE provider=? AND service_id=? AND version=?`).bind(body.provider,body.service_id,admittedCapabilityVersion)
    .first<{operations_json:string;regions_json:string;account_modes_json:string;status:string;valid_until:string|null}>();
  if(!capability||capability.status!=="verified"||!capability.valid_until||capability.valid_until<=new Date().toISOString())return c.json({error_code:"managed_service_capability_unverified"},403);
  try {
    if(!(JSON.parse(capability.operations_json) as unknown[]).includes(body.operation_name)
      ||!(JSON.parse(capability.regions_json) as unknown[]).includes(body.region)
      ||!(JSON.parse(capability.account_modes_json) as unknown[]).includes("naelao_managed"))return c.json({error_code:"managed_service_capability_unverified"},403);
  } catch { return c.json({error_code:"managed_service_capability_unverified"},403); }
  if(!existing&&entitlement.max_operations_per_period!==null){
    const count=await c.env.PLATFORM_DB.prepare(`SELECT COUNT(*) AS count FROM managed_service_credit_reservations WHERE org_id=? AND provider=? AND service_id=? AND operation_name=?
      AND ((? IS NULL AND model_id IS NULL) OR model_id=?) AND region=?
      AND operation_id<>?
      AND created_at>=datetime('now','start of month') AND (status IN ('uncertain','settled') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))`)
      .bind(orgId,body.provider,body.service_id,body.operation_name,body.model_id??null,body.model_id??null,body.region,operationId).first<{count:number}>();
    if((count?.count??0)>=entitlement.max_operations_per_period)return c.json({error_code:"managed_service_entitlement_period_limit"},402);
  }
  const operation=await c.env.PLATFORM_DB.prepare(`SELECT space_id,project_id,provider,service_id,operation_name,model_id,quote_id,capability_version,region,request_sha256,status
    FROM managed_service_operations WHERE operation_id=? AND tenant_id=? LIMIT 1`)
    .bind(operationId,orgId).first<{space_id:string;project_id:string|null;provider:string;service_id:string;operation_name:string;model_id:string|null;quote_id:string|null;capability_version:number|null;region:string|null;request_sha256:string;status:string}>();
  if(!operation||operation.space_id!==body.space_id||operation.project_id!==(body.project_id??null)
    ||operation.provider!==body.provider||operation.service_id!==body.service_id||operation.operation_name!==body.operation_name
    ||operation.model_id!==(body.model_id??null)||operation.quote_id!==(body.quote_id??null)
    ||operation.region!==body.region||operation.capability_version!==admittedCapabilityVersion||operation.status!=="running")
    return c.json({error_code:"managed_service_operation_not_admitted"},409);
  if (operationRequiresQuote) {
    const quote = await c.env.PLATFORM_DB.prepare(`SELECT tenant_id,space_id,project_id,requester_user_id,plan_tier,provider,
        service_id,operation_name,model_id,region,capability_version,price_version,credits,request_sha256,status,operation_id
      FROM managed_service_operation_quotes WHERE quote_id=? LIMIT 1`)
      .bind(body.quote_id).first<{tenant_id:string;space_id:string;project_id:string|null;requester_user_id:string;plan_tier:string;
        provider:string;service_id:string;operation_name:string;model_id:string|null;region:string;capability_version:number;
        price_version:string;credits:number;request_sha256:string|null;status:string;operation_id:string|null}>();
    if (!quote || quote.status!=="consumed" || quote.operation_id!==operationId || quote.tenant_id!==orgId
      || quote.space_id!==body.space_id || quote.project_id!==(body.project_id??null) || quote.requester_user_id!==body.requester_user_id || quote.plan_tier!==planTier
      || quote.provider!==body.provider || quote.service_id!==body.service_id || quote.operation_name!==body.operation_name
      || quote.model_id!==(body.model_id??null) || quote.region!==body.region || quote.capability_version!==admittedCapabilityVersion
      || quote.price_version!==body.price_version || quote.credits!==credits
      || (quoteRules.quoteRequestHashRequired&&(!quote.request_sha256||quote.request_sha256!==operation.request_sha256))
      || (quoteRules.quoteRequestHashMustMatchWhenPresent&&quote.request_sha256!==null&&quote.request_sha256!==operation.request_sha256))
      return c.json({error_code:"managed_service_operation_quote_required"},409);
  }
  const quota = await checkQuota(c.env.QUOTA_CACHE, c.env.PLATFORM_DB, orgId, "infra_credits", planTier);
  // New pricing: paid provider calls come out of the plan's credits too, not the separate allowance.
  const admission = newPricing(c.env) ? await computeAdmission(c.env, orgId, planTier, body.requester_user_id, credits * 10_000) : null;
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  const allowance = (excludeOperation: boolean): { sql: string; bindings: Array<string | number> } => admission ? { sql: admission.predicate, bindings: admission.bindings } : {
    sql: `? +
      (SELECT COALESCE(SUM(quantity),0) FROM usage_events WHERE org_id=? AND event_type='infra_credits' AND recorded_at>=datetime('now','start of month') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown'))) +
      (SELECT COALESCE(SUM(credits),0) FROM workflow_budget_reservations WHERE org_id=? AND status='held' AND julianday(expires_at)>julianday('now')) +
      (SELECT COALESCE(SUM(credits),0) FROM managed_service_credit_reservations WHERE org_id=?${excludeOperation ? " AND operation_id<>?" : ""} AND (status='uncertain' OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))) <= ?`,
    bindings: [credits, orgId, orgId, orgId, ...(excludeOperation ? [operationId] : []), quota.limit],
  };
  const planGate = allowance(true), insertGate = allowance(false);
  if (existingHeld) {
    if (!existing) return c.json({error_code:"reservation_identity_conflict"},409);
    if (!existing.expires_at || Date.parse(existing.expires_at) > Date.now())
      return c.json({reserved:true,reservation_id:existing.id,status:"held",credits,deduplicated:true});
    const renewalLimits = externalLimitAdmission(externalLimits, orgId, credits, operationId);
    const renewed = await c.env.PLATFORM_DB.prepare(`UPDATE managed_service_credit_reservations SET expires_at=?,updated_at=?${composed?",composed_limits_json=?":""}
      WHERE id=? AND org_id=? AND operation_id=? AND status='held' AND expires_at<=?
        AND (? IS NULL OR COALESCE((SELECT SUM(CASE WHEN status='settled' THEN COALESCE(settled_credits,credits) ELSE credits END)
          FROM managed_service_credit_reservations WHERE org_id=? AND agentport_agent_id IS ? AND payer_mandate_id=? AND operation_id<>?
            AND created_at>=datetime('now','-' || ? || ' days')
            AND (status IN ('settled','uncertain') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))),0) + ? <= ?)
        AND (? IS NULL OR (SELECT COUNT(*) FROM managed_service_credit_reservations WHERE org_id=? AND provider=? AND service_id=? AND operation_name=?
          AND ((? IS NULL AND model_id IS NULL) OR model_id=?) AND region=? AND operation_id<>?
          AND created_at>=datetime('now','start of month') AND (status IN ('uncertain','settled') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))) < ?)
        AND ${planGate.sql}${renewalLimits.sql}`)
      .bind(expiresAt,new Date().toISOString(),...(composed?[composedLimitsJson]:[]),existing.id,orgId,operationId,new Date().toISOString(),mandate.max_credits_per_period,orgId,
        body.agentport_agent_id??null,mandate.id,operationId,mandate.period_days,credits,mandate.max_credits_per_period,
        entitlement.max_operations_per_period,orgId,body.provider,body.service_id,body.operation_name,body.model_id??null,body.model_id??null,
        body.region,operationId,entitlement.max_operations_per_period,
        ...planGate.bindings,...renewalLimits.binds).run();
    if (renewed.meta.changes) return c.json({reserved:true,reservation_id:existing.id,status:"held",credits,deduplicated:true});
    if (composed) {
      const bound = await diagnoseBindingLimit({ db: c.env.PLATFORM_DB, orgId, credits, excludeOperationId: operationId, mandate, planLimit: quota.limit, external: externalLimits });
      if (bound) return budgetExceeded(c, bound, mandate.period_days);
    }
    if (mandate.max_credits_per_period !== null) {
      const scopedSpend = await c.env.PLATFORM_DB.prepare(`SELECT COALESCE(SUM(CASE WHEN status='settled' THEN COALESCE(settled_credits,credits) ELSE credits END),0) AS credits
        FROM managed_service_credit_reservations WHERE org_id=? AND agentport_agent_id IS ? AND payer_mandate_id=? AND operation_id<>?
          AND created_at>=datetime('now','-' || ? || ' days')
          AND (status IN ('settled','uncertain') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))`)
        .bind(orgId,body.agentport_agent_id??null,mandate.id,operationId,mandate.period_days).first<{credits:number}>();
      if ((scopedSpend?.credits ?? 0) + credits > mandate.max_credits_per_period)
        return c.json({error_code:"payer_mandate_period_limit_exceeded",period_days:mandate.period_days},402);
    }
    return c.json({error_code:"infra_quota_exceeded",message:"Managed service credit allowance is unavailable",limit:quota.limit},402);
  }
  const insertLimits = externalLimitAdmission(externalLimits, orgId, credits);
  const inserted = await c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_credit_reservations
    (id,org_id,space_id,project_id,region,operation_id,provider,service_id,operation_name,model_id,payer_type,payer_id,credits,price_version,agentport_agent_id,payer_mandate_id,quote_id,originator_user_id,status,expires_at,created_at,updated_at${composed?",composed_limits_json":""})
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'held',?,?,?${composed?",?":""}
    WHERE (? IS NULL OR COALESCE((SELECT SUM(CASE WHEN status='settled' THEN COALESCE(settled_credits,credits) ELSE credits END)
      FROM managed_service_credit_reservations WHERE org_id=? AND agentport_agent_id IS ? AND payer_mandate_id=?
        AND created_at>=datetime('now','-' || ? || ' days')
        AND (status IN ('settled','uncertain') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))),0) + ? <= ?)
      AND (? IS NULL OR (SELECT COUNT(*) FROM managed_service_credit_reservations WHERE org_id=? AND provider=? AND service_id=? AND operation_name=?
        AND ((? IS NULL AND model_id IS NULL) OR model_id=?) AND region=? AND operation_id<>?
        AND created_at>=datetime('now','start of month') AND (status IN ('uncertain','settled') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))) < ?)
      AND ${insertGate.sql}${insertLimits.sql}`)
    .bind(reservationId,orgId,body.space_id,body.project_id??null,body.region,operationId,body.provider,body.service_id,body.operation_name,body.model_id??null,
      body.payer_type,body.payer_id,credits,body.price_version,body.agentport_agent_id??null,mandate.id,body.quote_id??null,body.requester_user_id??null,expiresAt,new Date().toISOString(),new Date().toISOString(),...(composed?[composedLimitsJson]:[]),
      mandate.max_credits_per_period,orgId,body.agentport_agent_id??null,mandate.id,mandate.period_days,credits,mandate.max_credits_per_period,
      entitlement.max_operations_per_period,orgId,body.provider,body.service_id,body.operation_name,body.model_id??null,body.model_id??null,
      body.region,operationId,entitlement.max_operations_per_period,
      ...insertGate.bindings,...insertLimits.binds).run();
  if (!inserted.meta.changes) {
    const raced = await c.env.PLATFORM_DB.prepare(`SELECT id,status,credits,space_id,project_id,region,provider,service_id,operation_name,model_id,payer_type,payer_id,agentport_agent_id,payer_mandate_id,price_version,quote_id,originator_user_id
      FROM managed_service_credit_reservations WHERE org_id=? AND operation_id=?`)
      .bind(orgId,operationId).first<{id:string;status:string;credits:number;space_id:string;project_id:string|null;region:string;provider:string;service_id:string;operation_name:string;model_id:string|null;payer_type:string;payer_id:string;agentport_agent_id:string|null;payer_mandate_id:string|null;price_version:string;quote_id:string|null;originator_user_id:string|null}>();
    if (raced) {
      const same=raced.id===reservationId&&raced.space_id===body.space_id&&raced.project_id===(body.project_id??null)&&raced.region===body.region
        &&raced.provider===body.provider&&raced.service_id===body.service_id&&raced.operation_name===body.operation_name&&raced.model_id===(body.model_id??null)
        &&raced.payer_type===body.payer_type&&raced.payer_id===body.payer_id
        &&raced.agentport_agent_id===(body.agentport_agent_id??null)&&raced.payer_mandate_id===mandate.id&&raced.originator_user_id===(body.requester_user_id??null)
        &&raced.credits===credits&&raced.price_version===body.price_version&&raced.quote_id===(body.quote_id??null);
      return same&&["held","uncertain","settled"].includes(raced.status)
        ? c.json({reserved:true,reservation_id:raced.id,status:raced.status,credits,deduplicated:true})
        : c.json({error_code:"reservation_identity_conflict"},409);
    }
    if (composed) {
      const bound = await diagnoseBindingLimit({ db: c.env.PLATFORM_DB, orgId, credits, mandate, planLimit: quota.limit, external: externalLimits });
      if (bound) return budgetExceeded(c, bound, mandate.period_days);
    }
    if (mandate.max_credits_per_period !== null) {
      const scopedSpend = await c.env.PLATFORM_DB.prepare(`SELECT COALESCE(SUM(CASE WHEN status='settled' THEN COALESCE(settled_credits,credits) ELSE credits END),0) AS credits
        FROM managed_service_credit_reservations WHERE org_id=? AND agentport_agent_id IS ? AND payer_mandate_id=?
          AND created_at>=datetime('now','-' || ? || ' days')
          AND (status IN ('settled','uncertain') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))`)
        .bind(orgId,body.agentport_agent_id ?? null,mandate.id,mandate.period_days).first<{credits:number}>();
      if ((scopedSpend?.credits ?? 0) + credits > mandate.max_credits_per_period)
        return c.json({error_code:"payer_mandate_period_limit_exceeded",period_days:mandate.period_days},402);
    }
    if (entitlement.max_operations_per_period !== null) {
      const count = await c.env.PLATFORM_DB.prepare(`SELECT COUNT(*) AS count FROM managed_service_credit_reservations WHERE org_id=? AND provider=? AND service_id=? AND operation_name=?
        AND ((? IS NULL AND model_id IS NULL) OR model_id=?) AND region=? AND created_at>=datetime('now','start of month')
        AND (status IN ('uncertain','settled') OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))`)
        .bind(orgId,body.provider,body.service_id,body.operation_name,body.model_id??null,body.model_id??null,body.region).first<{count:number}>();
      if ((count?.count ?? 0) >= entitlement.max_operations_per_period)
        return c.json({error_code:"managed_service_entitlement_period_limit"},402);
    }
    return c.json({error_code:"infra_quota_exceeded",message:"Managed service credit allowance is unavailable",limit:quota.limit},402);
  }
  if (c.env.SPACES_WORKER) {
    c.executionCtx.waitUntil(recordPlanCreditWindowShadow(c.env, orgId, body.space_id, reservationId, operationId,
      credits * 10_000).catch((error) => console.warn(JSON.stringify({ event: "plan_credit_window_shadow_failed", tenant_id: orgId,
        space_id: body.space_id, reason: errorLabel(error) }))));
  }
  return c.json({reserved:true,reservation_id:reservationId,status:"held",credits},201);
});

app.post("/internal/managed-services/credits/uncertain", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{reservation_id?:string}>().catch(()=>null);
  if (!orgId || !body?.reservation_id || body.reservation_id.length > 200) return c.json({error_code:"bad_request"},400);
  const updated = await c.env.PLATFORM_DB.prepare(`UPDATE managed_service_credit_reservations
    SET status='uncertain',expires_at=NULL,updated_at=? WHERE id=? AND org_id=? AND status='held'`)
    .bind(new Date().toISOString(),body.reservation_id,orgId).run();
  if (updated.meta.changes) return c.json({uncertain:true,reservation_id:body.reservation_id});
  const row = await c.env.PLATFORM_DB.prepare("SELECT status FROM managed_service_credit_reservations WHERE id=? AND org_id=?")
    .bind(body.reservation_id,orgId).first<{status:string}>();
  return row?.status==="uncertain" ? c.json({uncertain:true,reservation_id:body.reservation_id,deduplicated:true})
    : row?.status==="settled" ? c.json({uncertain:false,reservation_id:body.reservation_id,settled:true})
      : c.json({error_code:"reservation_not_held"},409);
});

app.post("/internal/managed-services/credits/release", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{reservation_id?:string;outcome?:"no_effect"}>().catch(()=>null);
  if (!orgId || !body?.reservation_id || body.reservation_id.length > 200) return c.json({error_code:"bad_request"},400);
  const allowed = body.outcome === "no_effect" ? ["held","uncertain"] : ["held"];
  const placeholders = allowed.map(()=>"?").join(",");
  const released = await c.env.PLATFORM_DB.prepare(`UPDATE managed_service_credit_reservations SET status='released',expires_at=NULL,updated_at=?
    WHERE id=? AND org_id=? AND status IN (${placeholders})`)
    .bind(new Date().toISOString(),body.reservation_id,orgId,...allowed).run();
  if (released.meta.changes) return c.json({released:true,reservation_id:body.reservation_id});
  const prior = await c.env.PLATFORM_DB.prepare("SELECT status FROM managed_service_credit_reservations WHERE id=? AND org_id=?")
    .bind(body.reservation_id,orgId).first<{status:string}>();
  return prior?.status==="released" ? c.json({released:true,reservation_id:body.reservation_id,deduplicated:true})
    : c.json({error_code:prior?.status==="uncertain"?"uncertain_outcome_requires_resolution":"reservation_not_held"},409);
});

app.post("/internal/managed-services/credits/settle", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const body = await c.req.json<{reservation_id?:string;credits?:number}>().catch(()=>null);
  if (!orgId || !body?.reservation_id || body.reservation_id.length>200 || !Number.isSafeInteger(body.credits) || (body.credits??-1)<0)
    return c.json({error_code:"bad_request"},400);
  const reservation = await c.env.PLATFORM_DB.prepare(`SELECT * FROM managed_service_credit_reservations WHERE id=? AND org_id=?`)
    .bind(body.reservation_id,orgId).first<{space_id:string;project_id:string|null;operation_id:string;provider:string;service_id:string;operation_name:string;model_id:string|null;credits:number;price_version:string;status:string;settled_credits:number|null;payer_id:string;originator_user_id:string|null}>();
  if (!reservation) return c.json({error_code:"reservation_not_found"},404);
  if (reservation.model_id && body.credits !== reservation.credits) return c.json({error_code:"managed_service_model_price_conflict"},409);
  if (reservation.status==="settled") {
    if (reservation.settled_credits!==body.credits) return c.json({error_code:"settlement_identity_conflict"},409);
    if (body.credits>0) await afterPlanUsage(c.env, orgId, `managed-service:${orgId}:${body.reservation_id}`);
    return c.json({settled:true,reservation_id:body.reservation_id,credits:body.credits,deduplicated:true});
  }
  if (!["held","uncertain"].includes(reservation.status) || body.credits!>reservation.credits)
    return c.json({error_code:"reservation_not_settleable"},409);
  const now=new Date().toISOString();
  const eventId=`managed-service:${orgId}:${body.reservation_id}`;
  const eventHash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(eventId)))].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  const statements=[c.env.PLATFORM_DB.prepare(`UPDATE managed_service_credit_reservations SET status='settled',settled_credits=?,expires_at=NULL,settled_at=?,updated_at=?
    WHERE id=? AND org_id=? AND status IN ('held','uncertain') AND credits>=?`).bind(body.credits,now,now,body.reservation_id,orgId,body.credits)];
  if (body.credits!>0) {
    statements.push(c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO usage_events
    (id,org_id,space_id,event_type,quantity,recorded_at,event_hash,schema_version,unit,rate_card_version,cost_credits,project_id,run_id,provider,model_id,payer_kind,decision,charge_micros,price_status,payer_id,originator_user_id,trace_id)
    SELECT ?,?,?,'infra_credits',?,?,?,2,'credits',?,?,?,?,?,?,'plan_quota','charged',?,'priced',?,?,?
    WHERE EXISTS(SELECT 1 FROM managed_service_credit_reservations WHERE id=? AND org_id=? AND status='settled' AND settled_credits=?)`)
    .bind(eventId,orgId,reservation.space_id,body.credits,now,eventHash,reservation.price_version,null,reservation.project_id,reservation.operation_id,reservation.provider,reservation.model_id,body.credits!*10_000,reservation.payer_id,reservation.originator_user_id,currentTrace()?.traceId ?? null,body.reservation_id,orgId,body.credits));
    statements.push(c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_meter_outbox(event_id,org_id,payload_json,status,next_attempt_at,created_at,updated_at)
      SELECT id,org_id,json_object('type','meter','org_id',org_id,'space_id',space_id,'event_type',event_type,'quantity',quantity,
        'event_id',id,'event_hash',event_hash,'recorded_at',recorded_at,'schema_version',schema_version,'unit',unit,
      'rate_card_version',rate_card_version,'charge_micros',charge_micros,'price_status',price_status,'run_id',run_id,'provider',provider,'model_id',model_id,
        'project_id',project_id,'payer_kind',payer_kind,'decision',decision,'payer_id',payer_id,'originator_user_id',originator_user_id),'pending',?,?,?
      FROM usage_events WHERE id=? AND org_id=? AND event_type='infra_credits'`)
      .bind(now,now,now,eventId,orgId));
  }
  const batch=await c.env.PLATFORM_DB.batch(statements);
  if (body.credits!>0 && (batch[1]?.meta.changes??0)>0) {
    await recordUsageEvent(c.env.QUOTA_CACHE,orgId,"infra_credits");
  }
  const final=await c.env.PLATFORM_DB.prepare("SELECT status,settled_credits FROM managed_service_credit_reservations WHERE id=? AND org_id=?")
    .bind(body.reservation_id,orgId).first<{status:string;settled_credits:number|null}>();
  if(final?.status!=="settled" || final.settled_credits!==body.credits) return c.json({error_code:"settlement_identity_conflict"},409);
  if(body.credits!>0) await afterPlanUsage(c.env, orgId, eventId);
  if(body.credits!>0) await dispatchManagedServiceMeterOutbox(c.env).catch(()=>undefined);
  return c.json({settled:true,reservation_id:body.reservation_id,credits:body.credits,deduplicated:(batch[1]?.meta.changes??0)===0});
});

/**
 * The org's plan tier, from the SAME authority everything else enforces against.
 *
 * `orgs.plan_tier` is what EntitlementsChecker.getTenantTier reads and what gates free-tier
 * templates; `subscriptions.plan_tier` is written by the billing webhook. These two routes read
 * only the latter, so an org whose tier was set on `orgs` alone — which is exactly what the docs
 * tell an operator to do for their own account — kept getting free-tier quotas and hit a 100k
 * token wall while showing as enterprise everywhere else. Item 45 fixed this same split-brain on
 * the write side (the webhook now writes both); this fixes the read side that was still missed.
 *
 * orgs wins, subscriptions is the fallback, and an unknown org resolves to "free" — the most
 * restrictive tier, failing closed, matching resolveOrgPlanTier's own posture.
 */
async function resolvePlanTier(db: D1Database, orgId: string): Promise<string> {
  try {
    const org = await db.prepare("SELECT plan_tier FROM orgs WHERE id = ?").bind(orgId).first<{ plan_tier: string }>();
    if (org?.plan_tier) return org.plan_tier;
  } catch {
    // Fall through to the subscription row rather than failing the whole check.
  }
  try {
    const sub = await db.prepare("SELECT plan_tier FROM subscriptions WHERE org_id = ?").bind(orgId).first<{ plan_tier: string }>();
    return sub?.plan_tier ?? "free";
  } catch {
    return "free";
  }
}

/** Phase 4 (money): `orgs.allow_quota_overage` — see migration 0072's own comment for what this
 *  is and, just as importantly, what it deliberately is not (not metered billing). Fails to
 *  `false` (the stricter, hard-gated default) on any read error, same posture as resolvePlanTier
 *  falling to "free" — an outage must never silently grant overage. */
/** A scheduled run fired by the clock names no person. It counts against the schedule's owner. */
export async function attributeScheduledRun(db: D1Database, orgId: string, body: { run_id?: unknown; originator_user_id?: string | undefined; user_id?: string | undefined }): Promise<void> {
  if (body.originator_user_id || body.user_id || typeof body.run_id !== "string") return;
  const job = /^scheduled-job:([0-9a-f-]{36}):/.exec(body.run_id)?.[1];
  if (!job) return;
  // A schedule with no named owner is its creator's: it was counted against the organisation before.
  const row = await db.prepare("SELECT COALESCE(owner_user_id,created_by_user_id) AS owner_user_id FROM scheduled_jobs WHERE id=? AND tenant_id=?").bind(job, orgId)
    .first<{ owner_user_id: string | null }>().catch(() => null);
  if (row?.owner_user_id) body.originator_user_id = row.owner_user_id;
}

const newPricing = (env: BillingEnv) => env.CREDIT_LIMITS_ENABLED === "true" && env.NEW_PRICING_ENABLED === "true";

/** Every recorded plan use ends here: the wallet journal, then bought credits for what went past a window. */
async function afterPlanUsage(env: BillingEnv, orgId: string, usageEventId: string): Promise<void> {
  await journalFinalPlanQuotaUsageEvent(env.PLATFORM_DB, orgId, usageEventId);
  if (newPricing(env)) await drawCredits(env.PLATFORM_DB, orgId, usageEventId, await resolvePlanTier(env.PLATFORM_DB, orgId));
}

/** Use with no named person (a cloud computer, a search) counts for the signed-up person whose Space it ran in. */
export async function attributeSpaceOwner(db: D1Database, orgId: string, spaceId: unknown, body: { originator_user_id?: string | undefined; user_id?: string | undefined }): Promise<void> {
  if (body.originator_user_id || body.user_id || typeof spaceId !== "string") return;
  const row = await db.prepare(`SELECT s.created_by AS id FROM spaces s JOIN product_end_users e ON e.end_user_id=s.created_by
      JOIN products p ON p.id=e.product_space_id WHERE s.id=? AND s.tenant_id=? AND p.tenant_id=? LIMIT 1`)
    .bind(spaceId, orgId, orgId).first<{ id: string }>();
  if (row?.id) body.originator_user_id = row.id;
}

/** May more be used now? Whole credits of the fullest window, and when it refills. Opens no window. */
async function windowCheck(env: BillingEnv, orgId: string, planTier: string, originatorUserId: string | null) {
  const db = env.PLATFORM_DB;
  const scope = await quotaScope(db, orgId, originatorUserId);
  const limits = await creditLimitsFor(db, orgId, planTier, true, scope, { open: false });
  const overage = overageFor(await resolveAllowOverage(db, orgId), scope, true, env.QUOTA_OVERAGE_PEOPLE);
  const windows = await getWindowUse(db, orgId, limits, scope);
  const full = fullWindow(windows, 0, limits.creditRoomMicros);
  const shown = full ?? windows.reduce((a, b) => b.usedMicros / b.openMicros > a.usedMicros / a.openMicros ? b : a);
  return { allowed: overage || !full, current: Math.ceil(shown.usedMicros / 10_000), limit: shown.openMicros / 10_000,
    window: shown.kind, resets_at: shown.resetsAt, ...(full && !overage ? { message: windowUsedUpMessage(full.kind) } : {}) };
}

/** The plan-usage condition cloud computer time and paid provider calls are admitted by, under the new pricing. */
async function computeAdmission(env: BillingEnv, orgId: string, planTier: string, originatorUserId: string | null | undefined, requestMicros: number, runId?: string) {
  const db = env.PLATFORM_DB;
  const scope = await quotaScope(db, orgId, originatorUserId);
  const limits = await creditLimitsFor(db, orgId, planTier, true, scope, { open: true, runId });
  const overage = overageFor(await resolveAllowOverage(db, orgId), scope, true, env.QUOTA_OVERAGE_PEOPLE);
  return { ...llmReservationAdmission(orgId, 0, limits, overage, false, scope, requestMicros), scope, limits, overage };
}

/** The signed-up person whose Space this is, else nobody (the organisation's own Space, or no Space named). */
async function spacePerson(db: D1Database, orgId: string, spaceId: unknown): Promise<string | null> {
  const who: { originator_user_id?: string } = {};
  await attributeSpaceOwner(db, orgId, spaceId, who);
  return who.originator_user_id ?? null;
}

/** That person's own plan, else the organisation's. */
const planOf = (db: D1Database, orgId: string, person: string | null) => person ? personPlanTier(db, orgId, person) : resolvePlanTier(db, orgId);

async function resolveAllowOverage(db: D1Database, orgId: string): Promise<boolean> {
  try {
    const org = await db.prepare("SELECT allow_quota_overage FROM orgs WHERE id = ?").bind(orgId).first<{ allow_quota_overage: number }>();
    return (org?.allow_quota_overage ?? 0) === 1;
  } catch {
    return false;
  }
}

// ── GET /internal/usage/llm-tokens/check ─────────────────────────────────────
// P0-3: NaelaoAgentDO's pre-run gate for a builder (owner/admin/editor/viewer) chatting with
// their own Space Assistant (never a project-scoped run, never a signed-in product end user —
// those have their own separate credit gates). Internal-only, HMAC-gated like every
// sibling /internal/* route in this file; the org to check is the verified x-naelao-tenant-id
// header, same posture as /billing/usage above.
// Phase 4 (money): now checks day/week ceilings too (checkWindowedQuota), not just the monthly
// one — and honors the org's own allow_quota_overage toggle, which turns a real breach into a
// soft `overage: true` pass instead of a block. Response shape is additive (adds `window`/
// `overage`) so this stays backward-compatible with the pre-existing {allowed, current, limit}
// contract the caller already reads.
app.use("/internal/usage/llm-tokens/check", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/llm-tokens/check", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);

  // For the person whose Space asks (`space_id`), else the organisation.
  const person = await spacePerson(c.env.PLATFORM_DB, orgId, c.req.query("space_id"));
  const [planTier, allowOverage] = await Promise.all([
    planOf(c.env.PLATFORM_DB, orgId, person),
    resolveAllowOverage(c.env.PLATFORM_DB, orgId),
  ]);

  if (newPricing(c.env)) return c.json({ ...await windowCheck(c.env, orgId, planTier, person), plan_tier: planTier });
  const quota = await checkWindowedQuota(c.env.QUOTA_CACHE, c.env.PLATFORM_DB, orgId, "llm_tokens", planTier, allowOverage, c.env.CREDIT_LIMITS_ENABLED === "true");
  return c.json({ ...quota, plan_tier: planTier });
});

// ── GET /internal/usage/infra-credits/check ──────────────────────────────────
// §A1.26: the infra-usage counterpart to /internal/usage/llm-tokens/check above — same scoping
// (a builder chatting with their own Space Assistant; project/end-user runs have their own
// separate credit and spend-cap gates), same HMAC gate, same shape.
app.use("/internal/usage/infra-credits/check", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/infra-credits/check", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);

  // For the person whose Space asks (`space_id`), else the organisation.
  const person = await spacePerson(c.env.PLATFORM_DB, orgId, c.req.query("space_id"));
  const planTier = await planOf(c.env.PLATFORM_DB, orgId, person);

  if (newPricing(c.env)) return c.json({ ...await windowCheck(c.env, orgId, planTier, person), plan_tier: planTier, new_pricing: true });

  const quota = await checkQuota(c.env.QUOTA_CACHE, c.env.PLATFORM_DB, orgId, "infra_credits", planTier);
  return c.json({ ...quota, plan_tier: planTier });
});

// D10.M11.6: what the usage screen shows. A share and a refill time for each window, never another account's.
app.use("/internal/usage/windows", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/windows", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  if (!newPricing(c.env)) return c.json({ available: false });
  const db = c.env.PLATFORM_DB;
  const scope = await quotaScope(db, orgId, c.req.query("user_id") ?? "");
  const limits = await creditLimitsFor(db, orgId, await resolvePlanTier(db, orgId), true, scope, { open: false });
  // An account allowed over its limits is not stopped, so it is not warned either.
  const unlimited = overageFor(await resolveAllowOverage(db, orgId), scope, true, c.env.QUOTA_OVERAGE_PEOPLE);
  const windows = await getWindowUse(db, orgId, limits, scope);
  return c.json({ available: true, unlimited, credits_cover: (limits.creditRoomMicros ?? 0) > 0,
    windows: windows.map((window) => ({ kind: window.kind, resets_at: window.resetsAt,
      used_percent: window.openMicros > 0 ? Math.min(100, Math.floor(window.usedMicros * 100 / window.openMicros)) : 100 })) });
});

// D10.M11.9: may this account (for people: this Space) have one more? Asked before something new is made.
app.use("/internal/usage/plan-limit", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/plan-limit", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.query("space_id") ?? "";
  const what = c.req.query("what") ?? "";
  // Mail, and an API key with no Space, belong to the organization.
  const orgWide = what === "mail_daily" || what === "mail_inboxes" || (what === "api_calls" && !spaceId);
  if ((!spaceId && !orgWide) || spaceId.length > 160 || !isPlanLimitKind(what)) return c.json({ error_code: "bad_request" }, 400);
  if (!newPricing(c.env)) return c.json({ applies: false });
  const db = c.env.PLATFORM_DB;
  const who: { originator_user_id?: string } = {};
  if (!orgWide) await attributeSpaceOwner(db, orgId, spaceId, who);
  const scope = await quotaScope(db, orgId, who.originator_user_id);
  const person = scope && "person" in scope ? scope.person : null;
  if (overageFor(await resolveAllowOverage(db, orgId), scope, true, c.env.QUOTA_OVERAGE_PEOPLE)) return c.json({ applies: false });
  const tier = person ? await personPlanTier(db, orgId, person) : await resolvePlanTier(db, orgId);
  const limit = planLimit(what, tier);
  const used = await planLimitUsed(db, what, orgId, person, spaceId);
  return c.json({ applies: true, allowed: used < limit, used, limit, message: planLimitMessage(what, tier), account: person ?? "org" });
});

// D10.M11.9: may this account upload more files? Asked by the upload routes with the Space being written to.
app.use("/internal/usage/storage/check", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/storage/check", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.query("space_id") ?? "";
  if (!spaceId || spaceId.length > 160) return c.json({ error_code: "bad_request" }, 400);
  if (!newPricing(c.env)) return c.json({ allowed: true, new_pricing: false });

  const db = c.env.PLATFORM_DB;
  const who: { originator_user_id?: string } = {};
  await attributeSpaceOwner(db, orgId, spaceId, who);
  const scope = await quotaScope(db, orgId, who.originator_user_id);
  const person = scope && "person" in scope ? scope.person : null;
  const tier = person ? await personPlanTier(db, orgId, person) : await resolvePlanTier(db, orgId);
  const limit = PLAN_STORAGE_BYTES[tier] ?? PLAN_STORAGE_BYTES.free!;
  // Remembered briefly: listing storage is not free, and a deletion must soon free room again.
  const key = `storage:${orgId}:${person ?? "org"}`;
  let used = Number(await c.env.QUOTA_CACHE.get(key, "text") ?? Number.NaN);
  if (!Number.isFinite(used)) {
    const spaces = await db.prepare(person
      ? "SELECT id FROM spaces WHERE tenant_id=? AND created_by=? AND status!='deleted' LIMIT 1000"
      : `SELECT id FROM spaces WHERE tenant_id=? AND status!='deleted' AND (created_by IS NULL OR created_by NOT IN (SELECT e.end_user_id FROM product_end_users e JOIN products p ON p.id=e.product_space_id WHERE p.tenant_id=?)) LIMIT 1000`)
      .bind(orgId, person ?? orgId).all<{ id: string }>();
    used = await storedBytes(c.env, orgId, spaces.results.map(row => row.id), limit);
    await c.env.QUOTA_CACHE.put(key, String(used), { expirationTtl: used >= limit ? 60 : 600 }).catch(() => {});
  }
  const overage = overageFor(await resolveAllowOverage(db, orgId), scope, true, c.env.QUOTA_OVERAGE_PEOPLE);
  return c.json({ allowed: overage || used < limit, used_bytes: used, limit_bytes: limit, new_pricing: true });
});

// ── GET /internal/usage/llm-tokens/summary ───────────────────────────────────
// §A1.27: day/week/month usage for the context-window usage UI (apps/shell) — distinct from
// /internal/usage/llm-tokens/check above, which is a single monthly allowed/blocked gate decision
// for enforceRunGates. This is a display-only summary across three windows, uncached (reads the
// D1 aggregate directly — see getUsageSummary's own comment on why that's the right tradeoff for
// a UI number instead of a gate check).
app.use("/internal/usage/llm-tokens/summary", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/llm-tokens/summary", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!orgId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);

  const planTier = await resolvePlanTier(c.env.PLATFORM_DB, orgId);

  const summary = await getUsageSummary(c.env.PLATFORM_DB, orgId, "llm_tokens", planTier);
  return c.json({ ...summary, plan_tier: planTier });
});

// Owner/admin display summary for a single Project. The Spaces Worker performs project membership
// authorization before calling this service; HMAC authentication binds the tenant here.
app.use("/internal/usage/summary", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/summary", (c) => usageSummaryHandler(c as never));
app.use("/internal/usage/project-summary", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/project-summary", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const spaceId = c.req.query("space_id") ?? "";
  const projectId = c.req.query("project_id") ?? "";
  const days = Number(c.req.query("days") ?? "30");
  if (!orgId || !spaceId || spaceId.length > 128 || !projectId || projectId.length > 128 || ![1, 7, 30, 90].includes(days)) {
    return c.json({ error_code: "bad_request" }, 400);
  }
  const totals = await c.env.PLATFORM_DB.prepare(`SELECT COUNT(*) AS event_count,
      COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END),0) AS cost_credits,
      SUM(CASE WHEN price_status IN ('unpriced','missing') OR (price_status IS NULL AND charge_micros IS NULL AND cost_credits IS NULL) THEN 1 ELSE 0 END) AS unpriced_event_count
    FROM usage_events WHERE org_id=? AND space_id=? AND project_id=? AND recorded_at>=datetime('now',?)`)
    .bind(orgId, spaceId, projectId, `-${days} days`).first<{
      event_count: number; cost_credits: number; unpriced_event_count: number;
    }>();
  const rows = await c.env.PLATFORM_DB.prepare(`SELECT event_type,COALESCE(unit,'units') AS unit,
      CASE WHEN payer_kind IS NULL AND schema_version>=2 THEN 'unassigned'
        WHEN payer_kind IS NULL THEN 'legacy' ELSE payer_kind END AS payer_kind,
      installation_id,provider,connector_provider,
      COUNT(*) AS event_count,COALESCE(SUM(quantity),0) AS quantity,
      SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END) AS cost_credits,
      SUM(CASE WHEN price_status IN ('unpriced','missing') OR (price_status IS NULL AND charge_micros IS NULL AND cost_credits IS NULL) THEN 1 ELSE 0 END) AS unpriced_event_count
    FROM usage_events WHERE org_id=? AND space_id=? AND project_id=? AND recorded_at>=datetime('now',?)
    GROUP BY event_type,unit,CASE WHEN payer_kind IS NULL AND schema_version>=2 THEN 'unassigned'
      WHEN payer_kind IS NULL THEN 'legacy' ELSE payer_kind END,installation_id,provider,connector_provider
    ORDER BY COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END),-1) DESC,event_type LIMIT 200`)
    .bind(orgId, spaceId, projectId, `-${days} days`).all<{
      event_type: string; unit: string; payer_kind: string; installation_id: string | null;
      provider: string | null; connector_provider: string | null; event_count: number; quantity: number;
      cost_credits: number | null; unpriced_event_count: number;
    }>();
  const breakdown = rows.results;
  return c.json({
    project_id: projectId, space_id: spaceId, days,
    cost_credits: totals?.cost_credits ?? 0,
    event_count: totals?.event_count ?? 0,
    unpriced_event_count: totals?.unpriced_event_count ?? 0,
    breakdown,
  });
});

// Owner-facing delegated-worker usage detail. Callers must first authorize the exact Project;
// this HMAC-only endpoint returns internal credits by worker ID and never claims provider USD.
app.use("/internal/usage/worker-summary", requireInternalHmac((c) => (c as unknown as { env: BillingEnv }).env.PLATFORM_SECRET));
app.get("/internal/usage/worker-summary", async (c) => {
  const orgId = c.req.header("x-naelao-tenant-id") ?? "";
  const spaceId = c.req.query("space_id") ?? "";
  const projectId = c.req.query("project_id") ?? "";
  const workerIds = c.req.queries("worker_id") ?? [];
  if (!orgId || !spaceId || spaceId.length > 128 || projectId.length > 128
    || workerIds.length < 1 || workerIds.length > 50
    || workerIds.some((id) => !/^[A-Za-z0-9._:-]{1,160}$/.test(id))) return c.json({ error_code: "bad_request" }, 400);
  const uniqueWorkerIds = [...new Set(workerIds)];
  const clauses: string[] = [];
  const filterBindings: unknown[] = [];
  const caseBindings: unknown[] = [];
  const labels: string[] = [];
  for (const id of uniqueWorkerIds) {
    // The worker ID is a literal prefix. Escape SQL LIKE metacharacters (especially `_`, which
    // appears in planner task IDs) so usage from a neighboring task cannot be attributed here.
    const attemptPattern = `${id.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}:attempt:%`;
    clauses.push("(run_id=? OR run_id LIKE ? ESCAPE '!')");
    filterBindings.push(id, attemptPattern);
    labels.push("WHEN run_id=? THEN ? WHEN run_id LIKE ? ESCAPE '!' THEN ?");
    caseBindings.push(id, id, attemptPattern, id);
  }
  const projectFilter = projectId ? "project_id=?" : "project_id IS NULL";
  const rows = await c.env.PLATFORM_DB.prepare(`SELECT CASE ${labels.join(" ")} END AS worker_id,
      COUNT(*) AS event_count,COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END),0) AS cost_credits,
      SUM(CASE WHEN price_status IN ('unpriced','missing') OR (price_status IS NULL AND charge_micros IS NULL AND cost_credits IS NULL) THEN 1 ELSE 0 END) AS unpriced_event_count
    FROM usage_events WHERE org_id=? AND space_id=? AND ${projectFilter} AND (${clauses.join(" OR ")})
    GROUP BY worker_id`)
    .bind(...caseBindings, orgId, spaceId, ...(projectId ? [projectId] : []), ...filterBindings).all<{
      worker_id: string; event_count: number; cost_credits: number; unpriced_event_count: number;
    }>();
  return c.json({ space_id: spaceId, project_id: projectId || null, scope: projectId ? "project" : "space",
    currency: "internal_credits", provider_invoice: false,
    workers: rows.results.map((row) => ({ worker_id: row.worker_id, event_count: row.event_count,
      cost_credits: row.cost_credits, unpriced_event_count: row.unpriced_event_count,
      status: row.unpriced_event_count > 0 ? "partially_unpriced" : "reported" })) });
});

// ── POST /webhooks/lemon-squeezy ─────────────────────────────────────────────
// Primary billing provider (spec Appendix H). Unauthenticated — LS calls this directly.
// On payment/subscription events, wakes the Space Assistant agent via NaelaoAgentDO.
app.post("/webhooks/lemon-squeezy", async (c) => {
  return handleLemonSqueezyWebhook(c.req.raw, {
    ...(c.env.LEMON_SQUEEZY_WEBHOOK_SECRET ? { LEMON_SQUEEZY_WEBHOOK_SECRET: c.env.LEMON_SQUEEZY_WEBHOOK_SECRET } : {}),
    ...(c.env.LEMON_SQUEEZY_API_KEY ? { LEMON_SQUEEZY_API_KEY: c.env.LEMON_SQUEEZY_API_KEY } : {}),
    ...(c.env.LEMON_SQUEEZY_STORE_ID ? { LEMON_SQUEEZY_STORE_ID: c.env.LEMON_SQUEEZY_STORE_ID } : {}),
    PLATFORM_DB: c.env.PLATFORM_DB,
    PLATFORM_SECRET: c.env.PLATFORM_SECRET,
    // Platform-plan upserts invalidate the org's quota cache so a paid upgrade unlocks
    // entitlements immediately, not after the KV TTL.
    QUOTA_CACHE: c.env.QUOTA_CACHE,
  });
});

// ── POST /webhooks/whop-platform-plan ──────────────────────────────────────────
// Naelao's Whop company webhook (organization and Product-user subscriptions). Unauthenticated
// route; the Standard Webhooks signature (verified against
// WHOP_PLATFORM_PLAN_WEBHOOK_SECRET) is the auth, same posture as every other webhook here.
app.post("/webhooks/whop-platform-plan", async (c) => {
  let rawBody: string;
  try { rawBody = await readBoundedRequestText(c.req.raw, 1024 * 1024); }
  catch { return c.json({ error_code: "payload_too_large" }, 413); }
  const { verifyWhopPlatformPlanWebhook, parseWhopPlatformPlanEvent } = await import("@naelao/billing-core");
  if (!c.env.WHOP_PLATFORM_PLAN_WEBHOOK_SECRET || !(await verifyWhopPlatformPlanWebhook(rawBody, c.req.raw.headers, c.env.WHOP_PLATFORM_PLAN_WEBHOOK_SECRET))) {
    return c.json({ error_code: "invalid_signature", message: "Whop webhook signature verification failed" }, 401);
  }
  let event;
  try {
    event = parseWhopPlatformPlanEvent(rawBody);
  } catch (err) {
    console.warn(`[billing/whop-platform-plan] failed to parse event body: ${errorLabel(err)}`);
    return c.json({ ok: true, skipped: true, reason: "unparseable body" });
  }
  const env = {
    PLATFORM_DB: c.env.PLATFORM_DB,
    PLATFORM_SECRET: c.env.PLATFORM_SECRET,
    QUOTA_CACHE: c.env.QUOTA_CACHE,
  };
  // Signed, and the same on every redelivery.
  const eventKey = c.req.header("webhook-id")!;
  const run = await withReceipt(webhookReceipt("whop", eventKey, event.type, env.PLATFORM_DB), async () => {
    // A top-up is not a plan payment: it adds credits and must not touch the subscription.
    const value = event.metadata.kind === "credit_topup"
      ? await recordCreditTopup(event, env.PLATFORM_DB, c.env)
      : event.metadata.kind === "product_user_plan"
        ? await recordProductUserPlanSubscription(event, env)
        : await recordPlatformPlanSubscription(event, env);
    await recordBillingEvent(env.PLATFORM_DB, event);
    return { value };
  });
  return c.json(run.duplicate ? { ok: true, duplicate: true } : { ok: true, handled: run.value });
});

// ── Error handler ─────────────────────────────────────────────────────────────
app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));
app.notFound((c) => c.json({
  error_code: "not_found",
  message: "Route not found",
  request_id: c.get("requestId"),
}, 404));

// ── Queue message type ────────────────────────────────────────────────────────
interface BillingQueueMessage {
  type: string;
  org_id?: string;
  invoice_id?: string;
  event_type?: string;
  quantity?: number;
  event_id?: string;
  [key: string]: unknown;
}

// ── Queue consumer ────────────────────────────────────────────────────────────
// Handles messages from the BILLING_EVENTS queue
async function handleQueue(
  batch: MessageBatch<BillingQueueMessage>,
  _env: BillingEnv
): Promise<void> {
  for (const message of batch.messages) await runWithTrace(entryTrace(message.body), async () => {
    const msg = message.body;

    try {
      switch (msg.type) {
        case "dunning": {
          if (!isDunningEventMessage(msg)) {
            throw new Error("billing_dunning_message_invalid");
          }
          await tracedQueue(_env.DUNNING_EVENTS).send(msg);
          message.ack();
          break;
        }

        case "meter": {
          if (typeof msg.event_id !== "string" || !msg.event_id || typeof msg.org_id !== "string" || !msg.org_id) {
            throw new Error("billing_meter_event_identity_missing");
          }
          let canonicalEventId = msg.event_id;
          let canonical = await _env.PLATFORM_DB.prepare("SELECT 1 AS present FROM usage_events WHERE id=? AND org_id=?")
            .bind(canonicalEventId, msg.org_id).first<{ present: number }>();
          // Older workflow-budget meter messages used reservation_id while the ledger row has
          // the stable workflow-run prefix. Accept those already in-flight messages safely.
          if (!canonical && msg.event_type === "infra_credits") {
            const legacyWorkflowId = `workflow-run:${msg.org_id}:${msg.event_id}`;
            canonical = await _env.PLATFORM_DB.prepare("SELECT 1 AS present FROM usage_events WHERE id=? AND org_id=?")
              .bind(legacyWorkflowId, msg.org_id).first<{ present: number }>();
            if (canonical) canonicalEventId = legacyWorkflowId;
          }
          if (!canonical) throw new Error("billing_meter_event_not_found");
          const inserted = await _env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_meter_deliveries(event_id,org_id,delivered_at)
            VALUES(?,?,?)`).bind(canonicalEventId,msg.org_id,new Date().toISOString()).run();
          if (!inserted.meta.changes) { message.ack(); break; }
          // G-D07: usage-metering stub. Vendor cutover note: this used to be a planned Stripe
          // Billing Meters call; with Lemon Squeezy as the only provider, usage-based add-on
          // billing (if ever needed beyond plan tiers) would go through LS usage records
          // instead. Today real enforcement runs on @naelao/entitlements' D1 aggregates, so
          // this remains a log-only intent record.
          console.log(
            `[billing/meter] org=${msg.org_id} event=${msg.event_type} qty=${msg.quantity} id=${canonicalEventId} — metering intent logged`
          );
          message.ack();
          break;
        }

        default:
          // The billing queue has a configured DLQ; unknown or misrouted messages must reach it
          // after bounded retries instead of disappearing behind an acknowledgement.
          console.warn(`[billing/queue] unknown message type: ${msg.type} — retrying to configured DLQ`);
          message.retry();
      }
    } catch (err) {
      console.error(
        `[billing/queue] error processing message type=${msg.type}:`,
        errorLabel(err)
      );
      // Retry on error by NOT calling ack — CF Queues will retry up to max_retries
      message.retry();
    }
  });
}

export default traceHandlers({
  async fetch(request: Request, env: BillingEnv, ctx: ExecutionContext): Promise<Response> {
    if (!request.body || request.method === "GET" || request.method === "HEAD") return app.fetch(request, env, ctx);
    try {
      const bytes = await readBoundedRequestBytes(request, 4 * 1024 * 1024);
      return app.fetch(new Request(request, { body: bytes }), env, ctx);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError)
        return Response.json({ error_code: "request_body_too_large" }, { status: 413 });
      return errorResponse(error, "unknown");
    }
  },
  async scheduled(event: ScheduledController, env: BillingEnv, ctx: ExecutionContext) {
    const dailyWalletClose = event.cron === "0 0 * * *"
      ? runCreditWalletDayCloseSchedule(env.PLATFORM_DB, event.scheduledTime, env.CREDIT_WALLET_ENABLED === "true")
        .then((report) => console.info("billing_credit_wallet_day_close", report))
        .catch((error: unknown) => console.error("billing_credit_wallet_day_close_failed", errorLabel(error)))
      : Promise.resolve();
    const expiredGroupPools = expireGroupCreditPools(env.PLATFORM_DB, new Date(event.scheduledTime).toISOString())
      .then((report) => console.info("billing_group_pool_expiry", report))
      .catch((error: unknown) => console.error("billing_group_pool_expiry_failed", errorLabel(error)));
    ctx.waitUntil(Promise.allSettled([
      reconcileDeveloperPayouts(env, Date.now(), event.cron === "0 0 * * *"),
      dispatchManagedServiceMeterOutbox(env),
      dispatchDunningOutbox(env),
      runOpenRouterReconciliationSchedule({ db: env.PLATFORM_DB, cron: event.cron, scheduledTime: event.scheduledTime })
        .catch((error: unknown) => console.error("billing_openrouter_reconciliation_failed", errorLabel(error))),
      expireLlmTokenReservations(env.PLATFORM_DB),
      expiredGroupPools,
      dailyWalletClose,
      // 11.G1: hourly, tell Spaces that crossed a credit threshold.
      event.cron === "15 * * * *"
        ? runSpaceCreditAlerts(env, new Date(event.scheduledTime)).catch((error: unknown) => console.error("billing_space_credit_alerts_failed", errorLabel(error)))
        : Promise.resolve(),
    ]));
  },
  queue: handleQueue as unknown as ExportedHandlerQueueHandler<BillingEnv>,
}) satisfies ExportedHandler<BillingEnv>;
