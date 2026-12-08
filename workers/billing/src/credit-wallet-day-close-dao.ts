import type { D1Database } from "@cloudflare/workers-types";
import { reserveCreditLedgerCredits, settleCreditLedgerReservation, type CreditPayerKind } from "./credit-ledger-dao.js";
import { loadCreditWalletUsageDayTotals } from "./credit-wallet-usage-dao.js";

interface DailyReceipt {
  usage_count: number;
  charge_micros: number;
  wallet_debit_credits: number;
  reservation_id: string;
  status: "insufficient" | "settled";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function reservationId(payerKind: CreditPayerKind, payerId: string, utcDay: string, attempt: number): Promise<string> {
  const input = `${payerKind}:${payerId}:${utcDay}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `wallet-day-close:${hash}:${attempt}`;
}

async function writeReceipt(db: D1Database, input: {
  payerKind: CreditPayerKind; payerId: string; utcDay: string; usageCount: number; chargeMicros: number;
  walletDebitCredits: number; reservationId: string; status: DailyReceipt["status"]; now: string;
}): Promise<void> {
  const prior = await db.prepare(`SELECT usage_count,charge_micros,wallet_debit_credits FROM credit_wallet_daily_draw_receipts
    WHERE payer_kind=? AND payer_id=? AND utc_day=?`).bind(input.payerKind, input.payerId, input.utcDay)
    .first<{ usage_count: number; charge_micros: number; wallet_debit_credits: number }>();
  if (prior && (prior.usage_count !== input.usageCount || prior.charge_micros !== input.chargeMicros
    || prior.wallet_debit_credits !== input.walletDebitCredits)) throw new Error("credit_wallet_daily_draw_conflict");
  await db.prepare(`INSERT INTO credit_wallet_daily_draw_receipts
    (payer_kind,payer_id,utc_day,usage_count,charge_micros,wallet_debit_credits,reservation_id,status,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(payer_kind,payer_id,utc_day) DO UPDATE SET
      reservation_id=CASE WHEN credit_wallet_daily_draw_receipts.status='settled' THEN credit_wallet_daily_draw_receipts.reservation_id ELSE excluded.reservation_id END,
      status=CASE WHEN credit_wallet_daily_draw_receipts.status='settled' THEN 'settled' ELSE excluded.status END,
      updated_at=excluded.updated_at`)
    .bind(input.payerKind, input.payerId, input.utcDay, input.usageCount, input.chargeMicros, input.walletDebitCredits,
      input.reservationId, input.status, input.now).run();
}

/** Close one finalized UTC day. The caller must invoke this only after that day has ended. */
export async function closeCreditWalletUsageDay(db: D1Database, utcDay: string, now = new Date().toISOString()): Promise<{
  settled: number; insufficient: number; deduplicated: number;
}> {
  const nowMs = Date.parse(now);
  const dayStartMs = Date.parse(`${utcDay}T00:00:00.000Z`);
  if (!Number.isFinite(nowMs) || new Date(nowMs).toISOString() !== now || !Number.isFinite(dayStartMs)
    || new Date(dayStartMs).toISOString().slice(0, 10) !== utcDay || dayStartMs + 86_400_000 > nowMs) {
    throw new Error("credit_wallet_day_close_not_finalized");
  }
  const totals = await loadCreditWalletUsageDayTotals(db, utcDay);
  let settled = 0, insufficient = 0, deduplicated = 0;
  for (const total of totals) {
    if (total.walletDebitCredits === 0) continue;
    const existing = await db.prepare(`SELECT usage_count,charge_micros,wallet_debit_credits,reservation_id,status
      FROM credit_wallet_daily_draw_receipts WHERE payer_kind=? AND payer_id=? AND utc_day=?`)
      .bind(total.payerKind, total.payerId, utcDay).first<DailyReceipt>();
    if (existing && (existing.usage_count !== total.usageCount || existing.charge_micros !== total.chargeMicros
      || existing.wallet_debit_credits !== total.walletDebitCredits)) throw new Error("credit_wallet_daily_draw_conflict");
    if (existing?.status === "settled") { deduplicated++; continue; }

    let attempt = 1;
    let selectedReservation = existing?.reservation_id ?? await reservationId(total.payerKind, total.payerId, utcDay, attempt);
    while (true) {
      const priorReservation = await db.prepare(`SELECT payer_kind,payer_id,credits,actual_credits,status,expires_at
        FROM credit_ledger_reservations WHERE reservation_id=?`).bind(selectedReservation).first<{
          payer_kind: CreditPayerKind; payer_id: string; credits: number; actual_credits: number | null; status: string; expires_at: string;
        }>();
      if (priorReservation?.status === "settled") {
        if (priorReservation.payer_kind !== total.payerKind || priorReservation.payer_id !== total.payerId
          || priorReservation.credits !== total.walletDebitCredits || priorReservation.actual_credits !== total.walletDebitCredits) {
          throw new Error("credit_wallet_daily_draw_conflict");
        }
        await writeReceipt(db, { ...total, utcDay, reservationId: selectedReservation, status: "settled", now });
        deduplicated++;
        break;
      }
      if (priorReservation && priorReservation.status !== "held") {
        selectedReservation = await reservationId(total.payerKind, total.payerId, utcDay, ++attempt);
        continue;
      }

      const expiresAt = new Date(nowMs + 90 * 60_000).toISOString();
      try {
        await reserveCreditLedgerCredits(db, { reservationId: selectedReservation, payerKind: total.payerKind,
          payerId: total.payerId, credits: total.walletDebitCredits, expiresAt, now });
      } catch (error) {
        const message = errorText(error);
        if (message.includes("credit_balance_insufficient")) {
          await writeReceipt(db, { ...total, utcDay, reservationId: selectedReservation, status: "insufficient", now });
          insufficient++;
          break;
        }
        // Concurrent close callers may race the unique reservation insert. Re-read on the next pass.
        const raced = await db.prepare("SELECT status FROM credit_ledger_reservations WHERE reservation_id=?").bind(selectedReservation)
          .first<{ status: string }>();
        if (raced?.status === "held" || raced?.status === "settled") continue;
        throw error;
      }
      await settleCreditLedgerReservation(db, { reservationId: selectedReservation, actualCredits: total.walletDebitCredits,
        usageEventId: `wallet-day-close:${total.payerKind}:${total.payerId}:${utcDay}`, now });
      await writeReceipt(db, { ...total, utcDay, reservationId: selectedReservation, status: "settled", now });
      settled++;
      break;
    }
  }
  return { settled, insufficient, deduplicated };
}
