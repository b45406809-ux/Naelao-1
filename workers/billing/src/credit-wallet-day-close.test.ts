import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { runCreditWalletDayCloseSchedule } from "./credit-wallet-day-close.js";
import { recordCreditWalletUsage } from "./credit-wallet-usage-dao.js";

const MIGRATIONS = ["0340_credit_wallet_usage_micros.sql", "0341_credit_wallet_daily_draw_receipts.sql"]
  .map((name) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8"));

describe("credit wallet daily schedule", () => {
  it("reports aggregate rounded draws in shadow mode without writing wallet debits", async () => {
    const db = createFakeD1(MIGRATIONS);
    await recordCreditWalletUsage(db, { id: "u1", usageEventId: "e1", payerKind: "space_wallet", payerId: "owner-a",
      chargeMicros: 20_001, providerCostMicros: 17_392, recordedAt: "2026-12-07T23:59:59.000Z" });
    const report = await runCreditWalletDayCloseSchedule(db, Date.parse("2026-12-08T00:00:00.000Z"), false);
    expect(report).toEqual({ utcDay: "2026-12-07", mode: "shadow", payerCount: 1, usageCount: 1, chargeMicros: 20_001, wouldDebitCredits: 3 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_wallet_daily_draw_receipts").get()).toEqual({ n: 0 });
  });

  it("refuses an invalid scheduled timestamp", async () => {
    const db = createFakeD1(MIGRATIONS);
    await expect(runCreditWalletDayCloseSchedule(db, Number.NaN, false)).rejects.toThrow("credit_wallet_schedule_time_invalid");
  });
});
