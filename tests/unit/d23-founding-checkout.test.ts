import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS Pages Function
import { onRequestGet, safeCheckoutUrl } from "../../sites/functions/api/founding-checkout.js";
// @ts-expect-error plain JS Pages Function
import { onRequestPost, verify } from "../../sites/functions/api/whop-webhook.js";

// Founding Member checkout: cap-aware redirect to Whop, and a signed webhook that records paid members.

function fakeDb(paid = 0) {
  const events: string[] = [];
  const members = new Map<string, { email: string | null; status: string }>();
  return {
    events, members,
    prepare(sql: string) {
      return {
        first: async () => ({ n: paid + [...members.values()].filter((m) => m.status === "paid").length }),
        run: async () => { if (sql.includes("founding_events")) events.push(sql.includes("checkout_start") ? "start" : "closed"); },
        bind: (...a: string[]) => ({
          run: async () => {
            if (sql.startsWith("INSERT OR IGNORE INTO founding_members")) { if (!members.has(a[0])) members.set(a[0], { email: a[1], status: "paid" }); }
            if (sql.startsWith("UPDATE founding_members")) { const m = members.get(a[0]); if (m) m.status = "refunded"; }
          },
        }),
      };
    },
  };
}

const SECRET = "ws_testsecret";
async function sign(id: string, ts: string, body: string, secret = SECRET) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return "v1," + btoa(String.fromCharCode(...sig));
}
async function hook(db: ReturnType<typeof fakeDb>, body: object, opts: { secret?: string; ts?: string } = {}) {
  const raw = JSON.stringify(body), ts = opts.ts ?? String(Math.floor(Date.now() / 1000));
  const request = new Request("https://naelao.com/api/whop-webhook", {
    method: "POST", body: raw,
    headers: { "webhook-id": "msg_1", "webhook-timestamp": ts, "webhook-signature": await sign("msg_1", ts, raw, opts.secret) },
  });
  return onRequestPost({ request, env: { WAITLIST_DB: db, WHOP_WEBHOOK_SECRET: SECRET } });
}

describe("founding checkout start", () => {
  const url = "https://whop.com/checkout/plan_abc";
  it("redirects to Whop and records the start", async () => {
    const db = fakeDb();
    const res = await onRequestGet({ env: { WAITLIST_DB: db, WHOP_FOUNDING_CHECKOUT_URL: url } });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe(url);
    expect(db.events).toEqual(["start"]);
  });
  it("sends visitors to the not-open page when the URL is unset or not a Whop https URL", async () => {
    for (const bad of [undefined, "", "http://whop.com/x", "https://evil.example/x", "https://whop.com.evil.example/x"]) {
      const res = await onRequestGet({ env: { WAITLIST_DB: fakeDb(), WHOP_FOUNDING_CHECKOUT_URL: bad } });
      expect(res.headers.get("Location")).toBe("/founding-soon");
    }
    expect(safeCheckoutUrl("https://pay.whop.com/x")).toBe("https://pay.whop.com/x");
  });
  it("closes at the cap", async () => {
    const db = fakeDb(100);
    const res = await onRequestGet({ env: { WAITLIST_DB: db, WHOP_FOUNDING_CHECKOUT_URL: url } });
    expect(res.headers.get("Location")).toBe("/founding-full");
    expect(db.events).toEqual(["closed"]);
  });
  it("honours FOUNDING_CAP", async () => {
    const res = await onRequestGet({ env: { WAITLIST_DB: fakeDb(20), FOUNDING_CAP: "20", WHOP_FOUNDING_CHECKOUT_URL: url } });
    expect(res.headers.get("Location")).toBe("/founding-full");
  });
});

describe("whop webhook", () => {
  const paid = { type: "payment.succeeded", data: { id: "pay_1", user: { email: "A@Example.com" } } };
  it("records a signed payment once, even when redelivered", async () => {
    const db = fakeDb();
    expect((await hook(db, paid)).status).toBe(200);
    await hook(db, paid);
    expect([...db.members]).toEqual([["pay_1", { email: "a@example.com", status: "paid" }]]);
  });
  it("marks a refund", async () => {
    const db = fakeDb();
    await hook(db, paid);
    await hook(db, { type: "refund.created", data: { payment: { id: "pay_1" } } });
    expect(db.members.get("pay_1")?.status).toBe("refunded");
  });
  it("rejects a wrong secret, a stale timestamp and a missing signature", async () => {
    const db = fakeDb();
    expect((await hook(db, paid, { secret: "ws_other" })).status).toBe(401);
    expect((await hook(db, paid, { ts: String(Math.floor(Date.now() / 1000) - 3600) })).status).toBe(401);
    const bare = await onRequestPost({ request: new Request("https://naelao.com/x", { method: "POST", body: "{}" }), env: { WAITLIST_DB: db, WHOP_WEBHOOK_SECRET: SECRET } });
    expect(bare.status).toBe(401);
    expect(db.members.size).toBe(0);
  });
  it("acknowledges unknown events without writing, and verify fails with no secret", async () => {
    const db = fakeDb();
    expect((await hook(db, { type: "membership.activated", data: {} })).status).toBe(200);
    expect(db.members.size).toBe(0);
    expect(await verify("", "a", "1", "v1,x", "{}")).toBe(false);
  });
});
