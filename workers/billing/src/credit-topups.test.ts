import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import { recordCreditTopup, remainingTopupMicros, topupAllowanceMicros } from "./credit-topups.js";

function makeDb() {
  const storage = createDOStorage();
  storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0380_credit_topups.sql"), "utf8"));
  storage.sql.exec("ALTER TABLE credit_topups ADD COLUMN account TEXT NOT NULL DEFAULT ''");
  const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({
    all: async () => ({ results: storage.sql.exec(sql, ...values).toArray() }),
    run: async () => { const before = storage.sql.exec("SELECT total_changes() AS n").toArray()[0] as { n: number };
      storage.sql.exec(sql, ...values);
      return { meta: { changes: (storage.sql.exec("SELECT total_changes() AS n").toArray()[0] as { n: number }).n - before.n } }; },
  }) }) } as never;
  return { storage, db };
}
const env = { WHOP_TOPUP_1000_PLAN_ID: "plan_small" };
const paid = (over: Record<string, unknown> = {}) => ({ type: "payment.success", provider: "whop", providerEventId: "evt-1", variantOrPriceId: "plan_small",
  amountCents: 1200, currency: "USD", metadata: { kind: "credit_topup", org_id: "org-a", credits: "1000" }, ...over }) as never;
const pack = (micros: number, created: string, expires: string) => ({ micros, created_at: `${created}T00:00:00.000Z`, expires_at: `${expires}T00:00:00.000Z` });

describe("credit top-ups", () => {
  it("saves a paid pack once", async () => {
    const { storage, db } = makeDb();
    await expect(recordCreditTopup(paid(), db, env)).resolves.toBe(true);
    await expect(recordCreditTopup(paid(), db, env)).resolves.toBe(false);
    expect(storage.sql.exec("SELECT org_id,micros FROM credit_topups").toArray()).toEqual([{ org_id: "org-a", micros: 10_000_000 }]);
  });

  it.each([
    ["another product", { variantOrPriceId: "plan_other" }],
    ["too little money", { amountCents: 1199 }],
    ["another currency", { currency: "ZWL" }],
    ["a failed payment", { type: "payment.failed" }],
    ["a pack that is not for sale", { metadata: { org_id: "org-a", credits: "999999" } }],
  ])("adds nothing for %s", async (_name, over) => {
    const { storage, db } = makeDb();
    await expect(recordCreditTopup(paid(over), db, env)).resolves.toBe(false);
    expect(storage.sql.exec("SELECT COUNT(*) AS n FROM credit_topups").toArray()).toEqual([{ n: 0 }]);
  });

  it("spends the pack that expires first, only for past months it could have paid, and drops expired ones", () => {
    const packs = [pack(10, "2027-01-05", "2028-01-05"), pack(20, "2027-03-01", "2028-03-01")];
    const now = new Date("2027-04-10T00:00:00.000Z");
    // January took 4 from the first pack; this month's use is not taken here; December had no pack yet.
    expect(remainingTopupMicros(packs, [{ month: "2027-01", micros: 4 }, { month: "2026-12", micros: 100 }, { month: "2027-04", micros: 100 }], now)).toBe(26);
    expect(remainingTopupMicros(packs, [{ month: "2027-03", micros: 15 }], now)).toBe(15);
    expect(remainingTopupMicros(packs, [], new Date("2028-02-01T00:00:00.000Z"))).toBe(20);
  });

  it("carries what a month used above its plan into the next month", async () => {
    const { db } = makeDb();
    await recordCreditTopup(paid(), db, env, new Date("2027-01-05T00:00:00.000Z"));
    const use: Record<string, number> = { "2027-01": 5_000_000 };
    const monthUse = async (month: string) => use[month] ?? 0;
    await expect(topupAllowanceMicros(db, "org-a", 3_000_000, monthUse, new Date("2027-01-20T00:00:00.000Z"))).resolves.toBe(10_000_000);
    await expect(topupAllowanceMicros(db, "org-a", 3_000_000, monthUse, new Date("2027-02-01T00:00:00.000Z"))).resolves.toBe(8_000_000);
  });
});
