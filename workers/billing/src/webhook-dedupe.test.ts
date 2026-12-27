import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { markEventProcessedOnce, unmarkEventProcessed } from "./lemon-squeezy.js";

// The table as left by migrations 0050 and 0052; the Lemon Squeezy and Whop webhooks both claim in it.
const db = () => createFakeD1([
  "CREATE TABLE processed_webhook_events (provider TEXT NOT NULL, event_id TEXT NOT NULL, event_type TEXT NOT NULL DEFAULT '', PRIMARY KEY (provider, event_id, event_type))",
]) as unknown as D1Database;

describe("billing webhook duplicates (D20.M1.1)", () => {
  it("lets one of 100 copies arriving together act (T0-1)", async () => {
    const store = db();
    const claims = await Promise.all(Array.from({ length: 100 }, () => markEventProcessedOnce("whop", "body:abc", "payment.succeeded", store)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("releases a failed event so the provider's retry runs (T0-2)", async () => {
    const store = db();
    expect(await markEventProcessedOnce("lemon_squeezy", "1", "order_created", store)).toBe(true);
    await unmarkEventProcessed("lemon_squeezy", "1", store);
    expect(await markEventProcessedOnce("lemon_squeezy", "1", "order_created", store)).toBe(true);
  });

  it("keeps providers and event types apart (T0-3; both accounts are the platform's own)", async () => {
    const store = db();
    expect(await markEventProcessedOnce("whop", "1", "a", store)).toBe(true);
    expect(await markEventProcessedOnce("lemon_squeezy", "1", "a", store)).toBe(true);
    expect(await markEventProcessedOnce("whop", "1", "b", store)).toBe(true);
  });
});
