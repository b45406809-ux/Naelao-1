import { afterEach, describe, expect, it, vi } from "vitest";
import { createWhopPlatformPlanCheckout, parseWhopPlatformPlanEvent, verifyWhopPlatformPlanWebhook } from "./whop-platform-plan.js";

const SECRET = "ws_test_secret";
const BODY = '{"type":"payment.succeeded"}';
const now = () => Math.floor(Date.now() / 1000);
const hmac = async (secret: string, text: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
};
const sign = async (body: string, ts = now(), secret = SECRET, id = "msg_1") => new Headers({
  "webhook-id": id,
  "webhook-timestamp": String(ts),
  "webhook-signature": `v1,${btoa(String.fromCharCode(...await hmac(secret, `${id}.${ts}.${body}`)))}`,
});

describe("Whop v1 checkout", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (url: string) => {
    const network = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: "ch_1", purchase_url: url }));
    vi.stubGlobal("fetch", network);
    return network;
  };

  it("creates a checkout configuration on the production v1 API by default", async () => {
    const network = stub("https://whop.com/checkout/ch_1");
    const metadata = { kind: "platform_plan", org_id: "org-a", plan: "growth" };
    expect(await createWhopPlatformPlanCheckout("key", { planId: "plan_1", redirectUrl: "https://app.example/ok", metadata }))
      .toEqual({ checkout_url: "https://whop.com/checkout/ch_1" });
    const [url, init] = network.mock.calls[0]!;
    expect(url).toBe("https://api.whop.com/api/v1/checkout_configurations");
    expect(init.headers).toMatchObject({ Authorization: "Bearer key", "Api-Version-Date": "2026-12-30" });
    expect(JSON.parse(init.body as string)).toEqual({ variant_id: "plan_1", redirect_url: "https://app.example/ok", metadata });
  });

  it("uses the configured base URL and resolves a relative purchase_url on the matching site", async () => {
    const network = stub("/checkout/ch_1/");
    expect(await createWhopPlatformPlanCheckout("key", { planId: "plan_1", metadata: {} }, "https://sandbox-api.whop.com/api/v1"))
      .toEqual({ checkout_url: "https://sandbox.whop.com/checkout/ch_1/" });
    expect(network.mock.calls[0]![0]).toBe("https://sandbox-api.whop.com/api/v1/checkout_configurations");
  });

  it("rejects a response without a purchase_url", async () => {
    stub("");
    await expect(createWhopPlatformPlanCheckout("key", { planId: "plan_1", metadata: {} })).rejects.toThrow("valid HTTPS checkout url");
  });
});

describe("Whop v1 webhook signature", () => {
  it("accepts a signature over id.timestamp.body, also among several", async () => {
    expect(await verifyWhopPlatformPlanWebhook(BODY, await sign(BODY), SECRET)).toBe(true);
    const headers = await sign(BODY);
    headers.set("webhook-signature", `v1,AAAA ${headers.get("webhook-signature")}`);
    expect(await verifyWhopPlatformPlanWebhook(BODY, headers, SECRET)).toBe(true);
  });

  it("rejects a wrong secret, changed body, changed id, old or future timestamp and the old header", async () => {
    expect(await verifyWhopPlatformPlanWebhook(BODY, await sign(BODY, now(), "ws_other"), SECRET)).toBe(false);
    expect(await verifyWhopPlatformPlanWebhook(`${BODY} `, await sign(BODY), SECRET)).toBe(false);
    const renamed = await sign(BODY);
    renamed.set("webhook-id", "msg_2");
    expect(await verifyWhopPlatformPlanWebhook(BODY, renamed, SECRET)).toBe(false);
    expect(await verifyWhopPlatformPlanWebhook(BODY, await sign(BODY, now() - 301), SECRET)).toBe(false);
    expect(await verifyWhopPlatformPlanWebhook(BODY, await sign(BODY, now() + 301), SECRET)).toBe(false);
    const legacy = new Headers({ "Whop-Signature": [...await hmac(SECRET, BODY)].map((b) => b.toString(16).padStart(2, "0")).join("") });
    expect(await verifyWhopPlatformPlanWebhook(BODY, legacy, SECRET)).toBe(false);
  });
});

describe("Whop v1 events", () => {
  const metadata = { kind: "platform_plan", org_id: "org-a", plan: "growth" };
  const envelope = (type: string, data: object) => JSON.stringify({ id: "msg_1", type, api_version: "v1", timestamp: "2026-12-30T10:00:00Z", data });

  it("reads a payment", () => {
    expect(parseWhopPlatformPlanEvent(envelope("payment.succeeded", { id: "pay_1", membership_id: "mem_1", member_id: "mber_1",
      variant_id: "plan_1", status: "paid", total: { amount: "29.00", currency: "usd", decimals: 2 }, metadata })))
      .toMatchObject({ type: "payment.success", spaceId: "org-a", customerId: "mber_1", subscriptionId: "mem_1", providerEventId: "msg_1",
        variantOrPriceId: "plan_1", amountCents: 2900, currency: "USD", providerUpdatedAt: "2026-12-30T10:00:00.000Z", metadata });
  });

  it("reads membership activation and ends access on deactivation", () => {
    const data = { id: "mem_1", variant_id: "plan_1", status: "active", current_period_end: "2027-01-30T10:00:00Z", metadata };
    expect(parseWhopPlatformPlanEvent(envelope("membership.activated", data)))
      .toMatchObject({ type: "subscription.created", subscriptionId: "mem_1", currentPeriodEnd: "2027-01-30T10:00:00Z" });
    expect(parseWhopPlatformPlanEvent(envelope("membership.deactivated", data)))
      .toMatchObject({ type: "subscription.expired", subscriptionId: "mem_1" });
  });

  it("does not handle the retired v5 event names", () => {
    expect(() => parseWhopPlatformPlanEvent(envelope("membership.went_valid", { id: "mem_1" }))).toThrow("Unmapped");
  });
});
