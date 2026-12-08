import type { D1Database } from "@cloudflare/workers-types";
import { walletCreditsForChargeMicros } from "@naelao/billing-core";
import type { CreditPayerKind } from "./credit-ledger-dao.js";

export interface CreditWalletUsageInput {
  id: string;
  usageEventId: string;
  payerKind: CreditPayerKind;
  payerId: string;
  chargeMicros: number;
  providerCostMicros: number | null;
  recordedAt: string;
}

const validId = (value: unknown, max = 512): value is string => typeof value === "string" && value.length > 0 && value.length <= max;

function validate(input: CreditWalletUsageInput): void {
  if (!validId(input.id, 160) || !validId(input.usageEventId) || !validId(input.payerId, 160)) throw new Error("credit_wallet_usage_identity_invalid");
  if (!("space_wallet" === input.payerKind || input.payerKind === "group_pool" || input.payerKind === "consumer_credits")) throw new Error("credit_wallet_usage_payer_invalid");
  if (!Number.isSafeInteger(input.chargeMicros) || input.chargeMicros < 0) throw new Error("credit_wallet_usage_charge_invalid");
  if (input.providerCostMicros !== null && (!Number.isSafeInteger(input.providerCostMicros) || input.providerCostMicros < 0)) throw new Error("credit_wallet_usage_provider_cost_invalid");
  if (!Number.isFinite(Date.parse(input.recordedAt)) || new Date(input.recordedAt).toISOString() !== input.recordedAt) throw new Error("credit_wallet_usage_recorded_at_invalid");
}

/** Append the canonical micro-USD usage charge once; callers still control when wallet debits are enabled. */
export async function recordCreditWalletUsage(db: D1Database, input: CreditWalletUsageInput): Promise<{ inserted: boolean }> {
  validate(input);
  const result = await db.prepare(`INSERT OR IGNORE INTO credit_wallet_usage_ledger
    (id,usage_event_id,payer_kind,payer_id,charge_micros,provider_cost_micros,recorded_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(input.id, input.usageEventId, input.payerKind, input.payerId, input.chargeMicros, input.providerCostMicros, input.recordedAt).run();
  const prior = await db.prepare(`SELECT id,payer_kind,payer_id,charge_micros,provider_cost_micros,recorded_at
    FROM credit_wallet_usage_ledger WHERE usage_event_id=?`).bind(input.usageEventId).first<{
      id: string; payer_kind: CreditPayerKind; payer_id: string; charge_micros: number; provider_cost_micros: number | null; recorded_at: string;
    }>();
  if (!prior || prior.id !== input.id || prior.payer_kind !== input.payerKind || prior.payer_id !== input.payerId
    || prior.charge_micros !== input.chargeMicros || prior.provider_cost_micros !== input.providerCostMicros || prior.recorded_at !== input.recordedAt) {
    throw new Error("credit_wallet_usage_idempotency_conflict");
  }
  return { inserted: result.meta.changes > 0 };
}

/** Journal only final-price tenant-plan rows. Caller/group payer resolution remains separate. */
export async function journalFinalPlanQuotaUsageEvent(db: D1Database, orgId: string, usageEventId: string): Promise<boolean> {
  if (!validId(orgId, 160) || !validId(usageEventId)) throw new Error("credit_wallet_usage_identity_invalid");
  const row = await db.prepare(`SELECT id,payer_kind,payer_id,charge_micros,provider_cost_micros,price_status,decision,recorded_at
    FROM usage_events WHERE id=? AND org_id=? AND event_type IN ('llm_tokens','project_llm_tokens','decision_tokens','stt_seconds','infra_credits')`)
    .bind(usageEventId, orgId).first<{ id: string; payer_kind: string | null; payer_id: string | null; charge_micros: number | null;
      provider_cost_micros: number | null; price_status: string | null; decision: string | null; recorded_at: string }>();
  if (!row || row.payer_kind !== "plan_quota" || !row.payer_id || !["charged", "charged_after_release"].includes(row.decision ?? "")
    || row.price_status !== "priced" || row.charge_micros === null) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`credit-wallet-usage:${row.id}`));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  await recordCreditWalletUsage(db, { id: `wallet-usage:${hash}`, usageEventId: row.id, payerKind: "space_wallet", payerId: row.payer_id,
    chargeMicros: row.charge_micros, providerCostMicros: row.provider_cost_micros, recordedAt: row.recorded_at });
  return true;
}

export interface CreditWalletUsageDayTotal {
  payerKind: CreditPayerKind;
  payerId: string;
  usageCount: number;
  chargeMicros: number;
  walletDebitCredits: number;
}

/** Sum usage first, then round once for the day's wallet draw, as required by D10.M1.1. */
export async function loadCreditWalletUsageDayTotals(db: D1Database, utcDay: string): Promise<CreditWalletUsageDayTotal[]> {
  const dayStart = Date.parse(`${utcDay}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(utcDay) || !Number.isFinite(dayStart)
    || new Date(dayStart).toISOString().slice(0, 10) !== utcDay) {
    throw new Error("credit_wallet_usage_day_invalid");
  }
  const start = new Date(dayStart).toISOString();
  const end = new Date(dayStart + 86_400_000).toISOString();
  const result = await db.prepare(`SELECT payer_kind,payer_id,COUNT(*) AS usage_count,SUM(charge_micros) AS charge_micros
    FROM credit_wallet_usage_ledger WHERE recorded_at>=? AND recorded_at<?
    GROUP BY payer_kind,payer_id ORDER BY payer_kind,payer_id`).bind(start, end).all<{
      payer_kind: CreditPayerKind; payer_id: string; usage_count: number; charge_micros: number;
    }>();
  return (result.results ?? []).map((row) => {
    if (!Number.isSafeInteger(row.charge_micros) || row.charge_micros < 0) throw new Error("credit_wallet_usage_day_total_invalid");
    return { payerKind: row.payer_kind, payerId: row.payer_id, usageCount: row.usage_count, chargeMicros: row.charge_micros,
      walletDebitCredits: walletCreditsForChargeMicros(row.charge_micros) };
  });
}
