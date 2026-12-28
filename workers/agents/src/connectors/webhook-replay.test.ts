// D11.M8.1: an old signed body is refused, and a platform's event id never wakes a bot twice.
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { verifyWebhookSignature, webhookEventId, type WebhookSpec } from "./webhook-normalizer.js";
import { deliverWebhookOnce, WebhookNotAccepted } from "./webhook-dedupe.js";

const spec: WebhookSpec = { signature_header: "x-sig", signature_encoding: "hex", timestamp_header: "x-ts", event_id_path: "id", event_path: "type", secret_credential_name: "S" };
const sign = async (text: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");
};

describe("connector webhook replay (D11.M8.1)", () => {
  it("refuses a one-hour-old body, a changed time and a missing time", async () => {
    const now = 1_800_000_000_000, fresh = String(now / 1000), old = String(now / 1000 - 3600), body = '{"id":"e1"}';
    expect(await verifyWebhookSignature(spec, body, await sign(`${fresh}.${body}`), "secret", fresh, now)).toBe(true);
    expect(await verifyWebhookSignature(spec, body, await sign(`${old}.${body}`), "secret", old, now)).toBe(false);
    expect(await verifyWebhookSignature(spec, body, await sign(`${old}.${body}`), "secret", fresh, now)).toBe(false);
    expect(await verifyWebhookSignature(spec, body, await sign(`${fresh}.${body}`), "secret", null, now)).toBe(false);
  });

  it("ignores a repeated event id even when the body differs, per tenant, and allows a retry after a refusal", async () => {
    const db = createFakeD1(["CREATE TABLE processed_webhook_events (provider TEXT, event_id TEXT, event_type TEXT, PRIMARY KEY (provider, event_id))"]) as unknown as D1Database;
    let runs = 0;
    const event = (tenantId: string, rawBody: string) => ({ tenantId, spaceId: "s", platform: "p", rawBody, eventId: webhookEventId(spec, JSON.parse(rawBody)) });
    expect(await deliverWebhookOnce(db, event("t1", '{"id":"e1"}'), async () => { throw new WebhookNotAccepted(409); })).toBe("retry_later");
    expect(await deliverWebhookOnce(db, event("t1", '{"id":"e1"}'), async () => { runs++; })).toBe("handled");
    expect(await deliverWebhookOnce(db, event("t1", '{"id":"e1","attempt":2}'), async () => { runs++; })).toBe("duplicate");
    expect(await deliverWebhookOnce(db, event("t2", '{"id":"e1"}'), async () => { runs++; })).toBe("handled");
    expect(runs).toBe(2);
  });
});
