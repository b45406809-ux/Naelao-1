import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { grantPlanCycleAllowance, reserveCreditLedgerCredits, returnExpiredGroupPoolCredits, settleCreditLedgerReservation,
  transferWalletCreditsToGroupPool, getCreditLedgerBalance, releaseCreditLedgerReservation, expireGroupCreditPools } from "./credit-ledger-dao.js";
import { closeCreditWalletUsageDay } from "./credit-wallet-day-close-dao.js";
import { loadCreditWalletUsageDayTotals, recordCreditWalletUsage } from "./credit-wallet-usage-dao.js";
import billing from "./index.js";

const SECRET = "credit-ledger-test-secret";
const MIGRATIONS = ["0335_credit_ledger.sql", "0337_credit_ledger_draw_reservations.sql", "0338_credit_ledger_refund_guards.sql",
  "0340_credit_wallet_usage_micros.sql", "0341_credit_wallet_daily_draw_receipts.sql", "0342_group_credit_pools.sql"]
  .map((name) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8"));

function makeDb() { return createFakeD1(MIGRATIONS); }
/** A top-up lasts at most a year, so its expiry is counted from today. */
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function request(db: ReturnType<typeof makeDb>, method: "GET" | "POST", path: string, body?: unknown, token = true, tenantHeader = "org-a") {
  const env = { PLATFORM_DB: db, PLATFORM_SECRET: SECRET };
  const headers = new Headers({ "x-naelao-tenant-id": tenantHeader });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (token) headers.set("x-naelao-internal-token", await mintInternalToken(SECRET, "org-a"));
  const response = await billing.fetch(new Request(`http://billing${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env as never, { waitUntil() {} } as never);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("credit ledger internal API", () => {
  it("rejects a forged tenant header when the internal token is scoped to another tenant", async () => {
    const db = makeDb();
    const denied = await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-a/balance", undefined, true, "org-b");
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ error_code: "forbidden" });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()).toEqual({ n: 0 });
  });

  it("records usage in micro-USD once and rounds only the payer's daily aggregate", async () => {
    const db = makeDb();
    const charge = { payerKind: "space_wallet" as const, payerId: "owner-a", providerCostMicros: 8_696,
      recordedAt: "2026-12-07T23:59:59.000Z" };
    expect(await recordCreditWalletUsage(db, { ...charge, id: "usage-a", usageEventId: "event-a", chargeMicros: 10_001 })).toEqual({ inserted: true });
    expect(await recordCreditWalletUsage(db, { ...charge, id: "usage-b", usageEventId: "event-b", chargeMicros: 10_000 })).toEqual({ inserted: true });
    expect(await recordCreditWalletUsage(db, { ...charge, id: "usage-a", usageEventId: "event-a", chargeMicros: 10_001 })).toEqual({ inserted: false });
    expect(await loadCreditWalletUsageDayTotals(db, "2026-12-07")).toEqual([{
      payerKind: "space_wallet", payerId: "owner-a", usageCount: 2, chargeMicros: 20_001, walletDebitCredits: 3,
    }]);
    expect(await loadCreditWalletUsageDayTotals(db, "2026-12-08")).toEqual([]);
    await expect(recordCreditWalletUsage(db, { ...charge, id: "usage-a", usageEventId: "event-a", chargeMicros: 10_002 }))
      .rejects.toThrow("credit_wallet_usage_idempotency_conflict");
    expect(() => db.db.prepare("DELETE FROM credit_wallet_usage_ledger WHERE usage_event_id='event-a'").run()).toThrow("credit_wallet_usage_ledger_append_only");
  });

  it("rejects unsafe micro amounts and invalid UTC day keys", async () => {
    const db = makeDb();
    await expect(recordCreditWalletUsage(db, { id: "usage-a", usageEventId: "event-a", payerKind: "space_wallet", payerId: "owner-a",
      chargeMicros: Number.MAX_SAFE_INTEGER + 1, providerCostMicros: null, recordedAt: "2026-12-07T00:00:00.000Z" }))
      .rejects.toThrow("credit_wallet_usage_charge_invalid");
    await expect(loadCreditWalletUsageDayTotals(db, "2026-02-30")).rejects.toThrow("credit_wallet_usage_day_invalid");
  });

  it("rounds after the full day, draws plan allowance before FIFO top-ups, and closes once", async () => {
    const db = makeDb();
    const now = "2026-12-08T00:05:00.000Z";
    for (const [id, source_kind, delta_credits, expires_at] of [
      ["plan", "plan", 2, "2099-01-01T00:00:00.000Z"],
      ["topup-late", "topup", 2, inDays(330)],
      ["topup-soon", "topup", 2, inDays(150)],
    ] as const) await request(db, "POST", "/internal/credits/ledger/entries", { id, payer_kind: "space_wallet", payer_id: "owner-a",
      entry_type: "grant", delta_credits, idempotency_key: `grant:${id}`, source_kind, expires_at });
    for (const [id, event, chargeMicros] of [["u1", "e1", 10_001], ["u2", "e2", 10_000]] as const) {
      await recordCreditWalletUsage(db, { id, usageEventId: event, payerKind: "space_wallet", payerId: "owner-a", chargeMicros,
        providerCostMicros: 8_000, recordedAt: "2026-12-07T23:59:59.000Z" });
    }
    const calls = await Promise.all(Array.from({ length: 5 }, () => closeCreditWalletUsageDay(db, "2026-12-07", now)));
    expect(calls.reduce((sum, result) => sum + result.settled, 0)).toBe(1);
    expect(db.db.prepare("SELECT entry_type,delta_credits,related_entry_id FROM credit_ledger WHERE entry_type='debit' ORDER BY related_entry_id").all())
      .toEqual([{ entry_type: "debit", delta_credits: -2, related_entry_id: "plan" },
        { entry_type: "debit", delta_credits: -1, related_entry_id: "topup-soon" }]);
    expect(db.db.prepare("SELECT charge_micros,wallet_debit_credits,status FROM credit_wallet_daily_draw_receipts").get())
      .toEqual({ charge_micros: 20_001, wallet_debit_credits: 3, status: "settled" });
    expect(await closeCreditWalletUsageDay(db, "2026-12-07", now)).toEqual({ settled: 0, insufficient: 0, deduplicated: 1 });
    await expect(closeCreditWalletUsageDay(db, "2026-12-08", now)).rejects.toThrow("credit_wallet_day_close_not_finalized");
  });

  it("retries an insufficient day-close after a wallet grant arrives", async () => {
    const db = makeDb();
    await recordCreditWalletUsage(db, { id: "u1", usageEventId: "e1", payerKind: "space_wallet", payerId: "owner-a",
      chargeMicros: 20_000, providerCostMicros: 17_391, recordedAt: "2026-12-07T10:00:00.000Z" });
    const now = "2026-12-08T00:05:00.000Z";
    expect(await closeCreditWalletUsageDay(db, "2026-12-07", now)).toMatchObject({ insufficient: 1 });
    await request(db, "POST", "/internal/credits/ledger/entries", { id: "plan", payer_kind: "space_wallet", payer_id: "owner-a",
      entry_type: "grant", delta_credits: 2, idempotency_key: "grant:plan", source_kind: "plan", expires_at: "2099-01-01T00:00:00.000Z" });
    expect(await closeCreditWalletUsageDay(db, "2026-12-07", now)).toMatchObject({ settled: 1 });
    expect(db.db.prepare("SELECT status FROM credit_wallet_daily_draw_receipts").get()).toEqual({ status: "settled" });
  });

  it("grants one plan allowance per payer and cycle with cycle-end expiry", async () => {
    const db = makeDb();
    const first = await grantPlanCycleAllowance(db, "owner-a", "2026-12-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z", 120, "2026-12-08T00:00:00.000Z");
    const replay = await grantPlanCycleAllowance(db, "owner-a", "2026-12-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z", 120, "2026-12-08T00:00:00.000Z");
    expect(first).toMatchObject({ inserted: true, balanceCredits: 120 });
    expect(replay).toMatchObject({ inserted: false, deduplicated: true, balanceCredits: 120 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE payer_id='owner-a'").get()).toEqual({ n: 1 });
    expect(db.db.prepare("SELECT source_kind,expires_at FROM credit_ledger WHERE payer_id='owner-a'").get())
      .toEqual({ source_kind: "plan", expires_at: "2099-01-01T00:00:00.000Z" });
  });

  it("caps refunds at the original debit and accepts exact idempotent replay", async () => {
    const db = makeDb();
    await request(db, "POST", "/internal/credits/ledger/entries", { id: "grant", payer_kind: "space_wallet", payer_id: "owner-a",
      entry_type: "grant", delta_credits: 10, idempotency_key: "grant", source_kind: "plan", expires_at: "2099-01-01T00:00:00.000Z" });
    await request(db, "POST", "/internal/credits/ledger/entries", { id: "debit", payer_kind: "space_wallet", payer_id: "owner-a",
      entry_type: "debit", delta_credits: -6, idempotency_key: "debit", related_entry_id: "grant", usage_event_id: "usage-1" });
    const refund = { id: "refund", payer_kind: "space_wallet", payer_id: "owner-a", entry_type: "refund", delta_credits: 6,
      idempotency_key: "refund:usage-1", related_entry_id: "grant" };
    expect(await request(db, "POST", "/internal/credits/ledger/entries", refund)).toMatchObject({ status: 201, body: { balanceCredits: 10 } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", refund)).toMatchObject({ status: 200, body: { deduplicated: true, balanceCredits: 10 } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { ...refund, id: "refund-extra", idempotency_key: "refund:extra", delta_credits: 1 }))
      .toMatchObject({ status: 400, body: { error_code: "credit_refund_invalid" } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { ...refund, id: "refund-other", payer_id: "owner-b", idempotency_key: "refund:other" }))
      .toMatchObject({ status: 400, body: { error_code: "credit_refund_invalid" } });
  });

  it("writes idempotently, returns the snapshot balance, and refuses overdraft", async () => {
    const db = makeDb();
    const entry = { id: "grant-1", payer_kind: "space_wallet", payer_id: "owner-a", entry_type: "grant", delta_credits: 10,
      idempotency_key: "grant:event-1", source_kind: "plan", expires_at: "2099-01-01T00:00:00.000Z" };
    expect(await request(db, "POST", "/internal/credits/ledger/entries", entry)).toMatchObject({ status: 201, body: { inserted: true, balanceCredits: 10 } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", entry)).toMatchObject({ status: 200, body: { inserted: false, deduplicated: true, balanceCredits: 10 } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { ...entry, delta_credits: 11 })).toMatchObject({ status: 409, body: { error_code: "credit_ledger_idempotency_conflict" } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { ...entry, id: "debit-1", entry_type: "debit", delta_credits: -11,
      idempotency_key: "debit:1", related_entry_id: "grant-1", source_kind: undefined }))
      .toMatchObject({ status: 402, body: { error_code: "credit_bucket_insufficient" } });
    expect(await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-a/balance"))
      .toMatchObject({ status: 200, body: { balance_credits: 10 } });
  });

  it("requires the internal HMAC before reading or writing a balance", async () => {
    const db = makeDb();
    const entry = { id: "grant-1", payer_kind: "space_wallet", payer_id: "owner-a", entry_type: "grant", delta_credits: 10, idempotency_key: "grant:event-1" };
    expect(await request(db, "POST", "/internal/credits/ledger/entries", entry, false)).toMatchObject({ status: 403 });
    expect(await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-a/balance", undefined, false)).toMatchObject({ status: 403 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()).toEqual({ n: 0 });
  });

  it("reserves plan credits before FIFO top-ups and settles only actual use once", async () => {
    const db = makeDb();
    const grant = async (id: string, source_kind: "plan" | "topup", delta_credits: number, expires_at: string) => request(db, "POST", "/internal/credits/ledger/entries", {
      id, payer_kind: "space_wallet", payer_id: "owner-a", entry_type: "grant", delta_credits,
      idempotency_key: `grant:${id}`, source_kind, expires_at,
    });
    await grant("plan-1", "plan", 10, "2099-01-01T00:00:00.000Z");
    await grant("topup-later", "topup", 20, "2027-12-01T00:00:00.000Z");
    await grant("topup-sooner", "topup", 5, "2027-06-01T00:00:00.000Z");
    const reservation = { reservation_id: "run-1", payer_kind: "space_wallet", payer_id: "owner-a", credits: 12,
      expires_at: new Date(Date.now() + 60_000).toISOString() };
    const held = await request(db, "POST", "/internal/credits/ledger/reservations", reservation);
    expect(held).toMatchObject({ status: 201, body: { allocations: [
      { sourceEntryId: "plan-1", sourceKind: "plan", credits: 10 },
      { sourceEntryId: "topup-sooner", sourceKind: "topup", credits: 2 },
    ] } });
    expect(await request(db, "POST", "/internal/credits/ledger/reservations", reservation)).toMatchObject({ status: 200, body: { deduplicated: true } });
    const settled = await request(db, "POST", "/internal/credits/ledger/reservations/run-1/settle", { actual_credits: 7, usage_event_id: "usage-1" });
    expect(settled).toMatchObject({ status: 201, body: { settled: true, deduplicated: false, balanceCredits: 28 } });
    expect(await request(db, "POST", "/internal/credits/ledger/reservations/run-1/settle", { actual_credits: 7, usage_event_id: "usage-1" }))
      .toMatchObject({ status: 200, body: { deduplicated: true, balanceCredits: 28 } });
    expect(await request(db, "POST", "/internal/credits/ledger/reservations/run-1/settle", { actual_credits: 8 }))
      .toMatchObject({ status: 409, body: { error_code: "credit_settlement_conflict" } });
    expect(db.db.prepare("SELECT source_entry_id,balance_credits FROM credit_ledger_buckets ORDER BY source_entry_id").all())
      .toEqual([{ source_entry_id: "plan-1", balance_credits: 3 }, { source_entry_id: "topup-later", balance_credits: 20 },
        { source_entry_id: "topup-sooner", balance_credits: 5 }]);
  });

  it("atomically admits only the final 10 credits across 100 concurrent reservations", async () => {
    const db = makeDb();
    await request(db, "POST", "/internal/credits/ledger/entries", { id: "grant-10", payer_kind: "space_wallet", payer_id: "owner-a",
      entry_type: "grant", delta_credits: 10, idempotency_key: "grant:10", source_kind: "topup", expires_at: "2027-06-01T00:00:00.000Z" });
    const results = await Promise.all(Array.from({ length: 100 }, (_, index) => request(db, "POST", "/internal/credits/ledger/reservations", {
      reservation_id: `r-${index}`, payer_kind: "space_wallet", payer_id: "owner-a", credits: 1,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    })));
    expect(results.filter((result) => result.status === 201)).toHaveLength(10);
    expect(results.filter((result) => result.status === 402)).toHaveLength(90);
    expect((await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-a/balance")).body.balance_credits).toBe(10);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger_reservation_allocations").get()).toEqual({ n: 10 });
  });

  it("funds a group pool from host buckets, caps each caller atomically, and returns unexpired remainder", async () => {
    const db = makeDb();
    // SQLite admission triggers use their real wall clock. Keep the fixture's holds live
    // relative to that clock, then explicitly advance only the expiration/reclaim calls.
    const startedAt = Date.now();
    const minute = 60_000;
    const day = 24 * 60 * minute;
    const isoAfter = (ms: number) => new Date(startedAt + ms).toISOString();
    const atStart = isoAfter(0);
    const halfHourLater = isoAfter(30 * minute);
    const holdUntil = isoAfter(60 * minute);
    const poolUntil = isoAfter(day);
    const afterPoolExpiry = isoAfter(2 * day);
    const hostGrantUntil = isoAfter(3 * day);
    await request(db, "POST", "/internal/credits/ledger/entries", { id: "host-grant", payer_kind: "space_wallet", payer_id: "host-a",
      entry_type: "grant", delta_credits: 12, idempotency_key: "host-grant", source_kind: "topup", expires_at: hostGrantUntil });
    const transfer = { transferId: "fund-1", poolId: "pool-1", groupId: "group-1", hostPayerId: "host-a", credits: 10,
      perCallerCap: 3, expiresAt: poolUntil, now: atStart };
    expect(await transferWalletCreditsToGroupPool(db, transfer)).toEqual({ transferred: true, deduplicated: false, poolBalance: 10 });
    expect(await transferWalletCreditsToGroupPool(db, transfer)).toEqual({ transferred: false, deduplicated: true, poolBalance: 10 });
    await expect(transferWalletCreditsToGroupPool(db, { ...transfer, credits: 9 })).rejects.toThrow("credit_group_pool_transfer_conflict");
    expect(await getCreditLedgerBalance(db, "space_wallet", "host-a")).toBe(2);

    const reservation = (reservationId: string, callerId: string, credits: number) => reserveCreditLedgerCredits(db, {
      reservationId, payerKind: "group_pool", payerId: "pool-1", groupId: "group-1", callerId, credits,
      expiresAt: holdUntil, now: atStart,
    });
    const admits = await Promise.all(Array.from({ length: 10 }, (_, i) => reservation(`caller-a-${i}`, "caller-a", 1).then(() => true, () => false)));
    expect(admits.filter(Boolean)).toHaveLength(3);
    const otherCaller = await reservation("caller-b-1", "caller-b", 3);
    expect(otherCaller.reserved).toBe(true);
    await settleCreditLedgerReservation(db, { reservationId: "caller-a-0", actualCredits: 1, now: halfHourLater });
    await releaseCreditLedgerReservation(db, "caller-a-1", halfHourLater);
    await releaseCreditLedgerReservation(db, "caller-a-2", halfHourLater);
    expect((await reservation("caller-a-4", "caller-a", 2)).reserved).toBe(true);
    await expect(reservation("caller-a-5", "caller-a", 1)).rejects.toThrow("credit_group_pool_caller_cap");
    expect((await reservation("caller-c-1", "caller-c", 3)).reserved).toBe(true);
    await expect(reservation("caller-d-1", "caller-d", 2)).rejects.toThrow(/insufficient/);

    await request(db, "POST", "/internal/credits/ledger/entries", { id: "host-grant-2", payer_kind: "space_wallet", payer_id: "host-a",
      entry_type: "grant", delta_credits: 10, idempotency_key: "host-grant-2", source_kind: "plan", expires_at: hostGrantUntil });
    await transferWalletCreditsToGroupPool(db, { ...transfer, transferId: "fund-2", poolId: "pool-2", groupId: "group-2", credits: 10, perCallerCap: 10 });
    const finalCreditRace = await Promise.all(Array.from({ length: 100 }, (_, i) => reserveCreditLedgerCredits(db, {
      reservationId: `pool2-caller-${i}`, payerKind: "group_pool", payerId: "pool-2", groupId: "group-2", callerId: `caller-${i}`,
      credits: 1, expiresAt: holdUntil, now: atStart,
    }).then(() => true, () => false)));
    expect(finalCreditRace.filter(Boolean)).toHaveLength(10);
    expect(finalCreditRace.filter(value => !value)).toHaveLength(90);

    expect(await expireGroupCreditPools(db, afterPoolExpiry)).toEqual({ scanned: 2, returned: 2, deferred: 0 });
    expect(await getCreditLedgerBalance(db, "group_pool", "pool-1")).toBe(0);
    expect(await getCreditLedgerBalance(db, "group_pool", "pool-2")).toBe(0);
    expect(await getCreditLedgerBalance(db, "space_wallet", "host-a")).toBe(21);
    expect(await returnExpiredGroupPoolCredits(db, "pool-1", afterPoolExpiry))
      .toEqual({ returned: false, deduplicated: true, creditsReturned: 0 });
  });

  it("keeps trusted negative adjustments read-only for balance and reservation admission", async () => {
    const db = makeDb();
    db.db.prepare(`INSERT INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,overdraft_allowed,created_at)
      VALUES('adjustment-debit','space_wallet','owner-overdraft','debit',-3,'operator-adjustment:1',1,datetime('now'))`).run();
    expect(await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-overdraft/balance"))
      .toMatchObject({ status: 200, body: { balance_credits: -3 } });
    expect(await request(db, "POST", "/internal/credits/ledger/reservations", { reservation_id: "negative-balance-run",
      payer_kind: "space_wallet", payer_id: "owner-overdraft", credits: 1, expires_at: new Date(Date.now() + 60_000).toISOString() }))
      .toMatchObject({ status: 402, body: { error_code: "credit_balance_insufficient" } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { id: "untrusted-adjustment", payer_kind: "space_wallet",
      payer_id: "owner-overdraft", entry_type: "adjustment", delta_credits: -1, idempotency_key: "untrusted-adjustment" }))
      .toMatchObject({ status: 400, body: { error_code: "credit_ledger_source_required" } });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE payer_id='owner-overdraft'").get()).toEqual({ n: 1 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger_reservations WHERE reservation_id='negative-balance-run'").get()).toEqual({ n: 0 });
  });
});
