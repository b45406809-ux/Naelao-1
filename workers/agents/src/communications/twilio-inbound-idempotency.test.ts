// D20.8.4: Twilio inbound callbacks are deduplicated by the provider event id. A replayed
// callback (same I-Twilio-Idempotency-Token) must map to the same key, and a different event
// must not collide with it.
import { describe, expect, it } from "vitest";
import { twilioInboundIdempotencyKey } from "./twilio-inbound-idempotency.js";

describe("D20.8.4 Twilio inbound idempotency key", () => {
  it("uses the provider idempotency token so a replay maps to the same key", async () => {
    const a = await twilioInboundIdempotencyKey("bind_1", "answer", "tok-123", "CallSid=CA1");
    const b = await twilioInboundIdempotencyKey("bind_1", "answer", "tok-123", "CallSid=CA1&Extra=1");
    expect(a).toBe(b);
  });

  it("different provider tokens never share a key", async () => {
    const a = await twilioInboundIdempotencyKey("bind_1", "menu", "tok-1", "x");
    const b = await twilioInboundIdempotencyKey("bind_1", "menu", "tok-2", "x");
    expect(a).not.toBe(b);
  });

  it("without a token the key is derived from the raw body, so an identical replay still dedupes", async () => {
    const a = await twilioInboundIdempotencyKey("bind_1", "sms", null, "Body=hi&MessageSid=SM1");
    const b = await twilioInboundIdempotencyKey("bind_1", "sms", null, "Body=hi&MessageSid=SM1");
    const c = await twilioInboundIdempotencyKey("bind_1", "sms", null, "Body=bye&MessageSid=SM2");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("scopes keys by binding and event, and stays within the store's key length", async () => {
    const base = await twilioInboundIdempotencyKey("bind_1", "answer", "tok", "x");
    expect(await twilioInboundIdempotencyKey("bind_2", "answer", "tok", "x")).not.toBe(base);
    expect(await twilioInboundIdempotencyKey("bind_1", "menu", "tok", "x")).not.toBe(base);
    expect(base.length).toBeLessThanOrEqual(256);
    const long = await twilioInboundIdempotencyKey("bind_1", "answer", "t".repeat(1000), "x");
    expect(long.length).toBeLessThanOrEqual(256);
  });
});
