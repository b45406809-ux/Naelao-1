import { describe, expect, it } from "vitest";
import { fixture, enableProviderEventModuleFixture } from "../../../../../tests/fixtures/assistant-communications.js";
import { ingestProviderEvent } from "./index.js";
import type { ProviderEventAdapter } from "./index.js";

const adapter = {
  provider: "agentmail",
  verifyWebhook: async () => true,
  normalizeWebhook: async () => ({ eventId: "evt-same", eventType: "message.received", resourceRef: "ref", occurredAt: "2026-01-01T00:00:00Z", data: {} }),
} as unknown as ProviderEventAdapter;
const ingest = (db: D1Database, resourceId: string, tenantId: string, deliver: () => Promise<void>) =>
  ingestProviderEvent({ PLATFORM_DB: db }, adapter, { rawBody: "{}", headers: {}, secret: "s", resolveResource: async () => ({ resourceId, tenantId }), deliver });

const database = () => { const f = fixture(); enableProviderEventModuleFixture(f.db, f.env); return f.db as unknown as D1Database; };

describe("provider event duplicates (D20.M1.1)", () => {
  it("delivers once for 100 copies arriving together (T0-1)", async () => {
    const db = database();
    let runs = 0;
    const results = await Promise.all(Array.from({ length: 100 }, () => ingest(db, "a", "t1", async () => { runs++; })));
    expect(runs).toBe(1);
    expect(results.filter((result) => result.outcome === "delivered")).toHaveLength(1);
  });

  it("releases the claim when delivery throws, so the retry runs (T0-2)", async () => {
    const db = database();
    expect((await ingest(db, "a", "t1", async () => { throw new Error("down"); })).outcome).toBe("failed");
    expect((await ingest(db, "a", "t1", async () => {})).outcome).toBe("delivered");
  });

  it("keeps the same event id on two accounts apart (T0-3)", async () => {
    const db = database();
    expect((await ingest(db, "a", "t1", async () => {})).outcome).toBe("delivered");
    expect((await ingest(db, "b", "t2", async () => {})).outcome).toBe("delivered");
    expect((await ingest(db, "a", "t1", async () => {})).outcome).toBe("duplicate");
  });
});
