import type { D1Database } from "@cloudflare/workers-types";
import { closeCreditWalletUsageDay } from "./credit-wallet-day-close-dao.js";
import { loadCreditWalletUsageDayTotals } from "./credit-wallet-usage-dao.js";

export async function runCreditWalletDayCloseSchedule(db: D1Database, scheduledTime: number, walletEnabled: boolean): Promise<{
  utcDay: string; mode: "shadow" | "settlement"; payerCount: number; usageCount: number; chargeMicros: number;
  wouldDebitCredits?: number; settled?: number; insufficient?: number; deduplicated?: number;
}> {
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime < 0) throw new Error("credit_wallet_schedule_time_invalid");
  const now = new Date(scheduledTime).toISOString();
  const utcDay = new Date(Date.parse(`${now.slice(0, 10)}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
  if (walletEnabled) {
    const result = await closeCreditWalletUsageDay(db, utcDay, now);
    const totals = await loadCreditWalletUsageDayTotals(db, utcDay);
    return { utcDay, mode: "settlement", payerCount: totals.length,
      usageCount: totals.reduce((sum, row) => sum + row.usageCount, 0),
      chargeMicros: totals.reduce((sum, row) => sum + row.chargeMicros, 0), ...result };
  }
  const totals = await loadCreditWalletUsageDayTotals(db, utcDay);
  return { utcDay, mode: "shadow", payerCount: totals.length,
    usageCount: totals.reduce((sum, row) => sum + row.usageCount, 0),
    chargeMicros: totals.reduce((sum, row) => sum + row.chargeMicros, 0),
    wouldDebitCredits: totals.reduce((sum, row) => sum + row.walletDebitCredits, 0) };
}
