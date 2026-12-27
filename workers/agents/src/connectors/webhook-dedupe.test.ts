import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { deliverWebhookOnce, WebhookNotAccepted } from "./webhook-dedupe.js";

const table = readFileSync(new URL("../../../../infra/migrations/0017_idempotency_keys.sql", import.meta.url), "utf8")
  .split(";").map((statement) => statement.trim()).filter((statement) => /CREATE/i.test(statement));
const db = () => createFakeD1(table) as unknown as D1Database;
const event = { tenantId: "t1", spaceId: "s1", platform: "github", rawBody: '{"action":"opened","id":1}' };

describe("connector webhook duplicates (D20.M1.1)", () => {
  it("runs once for 100 copies arriving together, and once more for none afterwards (T0-1)", async () => {
    const store = db();
    let runs = 0;
    const results = await Promise.all(Array.from({ length: 100 }, () => deliverWebhookOnce(store, event, async () => { runs++; })));
    expect(runs).toBe(1);
    expect(results.filter((result) => result === "handled")).toHaveLength(1);
    expect(await deliverWebhookOnce(store, event, async () => { runs++; })).toBe("duplicate");
    expect(runs).toBe(1);
  });

  it("releases the key when the run is not accepted, so the retry runs (T0-2)", async () => {
    const store = db();
    let runs = 0;
    expect(await deliverWebhookOnce(store, event, async () => { throw new WebhookNotAccepted(409); })).toBe("retry_later");
    expect(await deliverWebhookOnce(store, event, async () => { runs++; })).toBe("handled");
    expect(runs).toBe(1);
  });

  it("keeps accounts, Spaces and different events apart (T0-3)", async () => {
    const store = db();
    let runs = 0;
    for (const variant of [event, { ...event, tenantId: "t2" }, { ...event, spaceId: "s2" }, { ...event, rawBody: '{"id":2}' }]) {
      expect(await deliverWebhookOnce(store, variant, async () => { runs++; })).toBe("handled");
    }
    expect(runs).toBe(4);
  });
});
