export type CreditPayerKind = "space_wallet" | "group_pool" | "consumer_credits";
export type CreditEntryType = "grant" | "debit" | "refund" | "adjustment" | "pool_transfer";

export interface CreditLedgerEntryInput {
  id: string;
  payerKind: CreditPayerKind;
  payerId: string;
  entryType: CreditEntryType;
  deltaCredits: number;
  idempotencyKey: string;
  sourceKind?: "plan" | "topup" | null | undefined;
  usageEventId?: string | null | undefined;
  relatedEntryId?: string | null | undefined;
  overdraftAllowed?: boolean | undefined;
  expiresAt?: string | null | undefined;
  createdAt?: string | undefined;
}

export interface CreditLedgerEntryResult {
  inserted: boolean;
  deduplicated: boolean;
  balanceCredits: number;
}

const validId = (value: unknown, max = 160): value is string => typeof value === "string" && value.length > 0 && value.length <= max;

function validateEntry(entry: CreditLedgerEntryInput): void {
  if (!validId(entry.id) || !validId(entry.payerId) || !validId(entry.idempotencyKey, 200)) throw new Error("credit_ledger_identity_invalid");
  if (!(["space_wallet", "group_pool", "consumer_credits"] as unknown[]).includes(entry.payerKind)) throw new Error("credit_ledger_payer_kind_invalid");
  if (!(["grant", "debit", "refund", "adjustment", "pool_transfer"] as unknown[]).includes(entry.entryType)) throw new Error("credit_ledger_entry_type_invalid");
  if (!Number.isSafeInteger(entry.deltaCredits) || entry.deltaCredits === 0) throw new Error("credit_ledger_delta_invalid");
  if ((entry.entryType === "grant" || entry.entryType === "refund") && entry.deltaCredits < 0) throw new Error("credit_ledger_delta_invalid");
  if (entry.entryType === "debit" && entry.deltaCredits > 0) throw new Error("credit_ledger_delta_invalid");
  if (["grant", "adjustment", "pool_transfer"].includes(entry.entryType) && entry.deltaCredits > 0 && !entry.sourceKind) throw new Error("credit_ledger_source_required");
  if (entry.sourceKind !== undefined && entry.sourceKind !== null && entry.sourceKind !== "plan" && entry.sourceKind !== "topup") throw new Error("credit_ledger_source_kind_invalid");
  if (["debit", "refund", "adjustment", "pool_transfer"].includes(entry.entryType) && entry.deltaCredits < 0
    && !entry.relatedEntryId && !(entry.entryType === "debit" && entry.overdraftAllowed === true)) throw new Error("credit_ledger_source_required");
  if (entry.entryType === "refund" && !entry.relatedEntryId) throw new Error("credit_ledger_source_required");
  if (entry.overdraftAllowed !== undefined && typeof entry.overdraftAllowed !== "boolean") throw new Error("credit_ledger_overdraft_invalid");
  if (entry.usageEventId != null && !validId(entry.usageEventId, 200)) throw new Error("credit_ledger_usage_event_invalid");
  if (entry.relatedEntryId != null && !validId(entry.relatedEntryId, 160)) throw new Error("credit_ledger_related_entry_invalid");
  if (entry.expiresAt != null && (typeof entry.expiresAt !== "string" || !Number.isFinite(Date.parse(entry.expiresAt)))) throw new Error("credit_ledger_expiry_invalid");
}

/** Trusted Billing writer. The SQL trigger provides the atomic no-overdraft check. */
export async function appendCreditLedgerEntry(db: D1Database, entry: CreditLedgerEntryInput): Promise<CreditLedgerEntryResult> {
  validateEntry(entry);
  const createdAt = entry.createdAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(createdAt))) throw new Error("credit_ledger_created_at_invalid");
  if (["grant", "adjustment", "pool_transfer"].includes(entry.entryType) && entry.deltaCredits > 0) {
    if (!entry.expiresAt || Date.parse(entry.expiresAt) <= Date.parse(createdAt)) throw new Error("credit_ledger_expiry_invalid");
    if (entry.sourceKind === "topup") {
      const maxExpiry = new Date(createdAt); maxExpiry.setUTCMonth(maxExpiry.getUTCMonth() + 12);
      if (Date.parse(entry.expiresAt) > maxExpiry.getTime()) throw new Error("credit_ledger_topup_expiry_invalid");
    }
  }
  const result = await db.prepare(`INSERT OR IGNORE INTO credit_ledger
    (id,payer_kind,payer_id,entry_type,delta_credits,usage_event_id,idempotency_key,related_entry_id,overdraft_allowed,expires_at,created_at,source_kind)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(entry.id, entry.payerKind, entry.payerId, entry.entryType, entry.deltaCredits, entry.usageEventId ?? null,
      entry.idempotencyKey, entry.relatedEntryId ?? null, entry.overdraftAllowed === true ? 1 : 0, entry.expiresAt ?? null, createdAt, entry.sourceKind ?? null).run();
  const prior = result.meta.changes > 0 ? null : await db.prepare(`SELECT id,entry_type,delta_credits,usage_event_id,related_entry_id,overdraft_allowed,expires_at,source_kind
    FROM credit_ledger WHERE payer_kind=? AND payer_id=? AND idempotency_key=?`)
    .bind(entry.payerKind, entry.payerId, entry.idempotencyKey).first<{
      id: string; entry_type: CreditEntryType; delta_credits: number; usage_event_id: string | null; related_entry_id: string | null;
      overdraft_allowed: number; expires_at: string | null; source_kind: "plan" | "topup" | null;
    }>();
  if (result.meta.changes === 0 && (!prior || prior.id !== entry.id || prior.entry_type !== entry.entryType || prior.delta_credits !== entry.deltaCredits
    || prior.usage_event_id !== (entry.usageEventId ?? null) || prior.related_entry_id !== (entry.relatedEntryId ?? null)
    || prior.overdraft_allowed !== (entry.overdraftAllowed === true ? 1 : 0) || prior.expires_at !== (entry.expiresAt ?? null)
    || prior.source_kind !== (entry.sourceKind ?? null))) {
    throw new Error("credit_ledger_idempotency_conflict");
  }
  return { inserted: result.meta.changes > 0, deduplicated: result.meta.changes === 0,
    balanceCredits: await getCreditLedgerBalance(db, entry.payerKind, entry.payerId) };
}

export async function getCreditLedgerBalance(db: D1Database, payerKind: CreditPayerKind, payerId: string): Promise<number> {
  if (!(["space_wallet", "group_pool", "consumer_credits"] as unknown[]).includes(payerKind) || !validId(payerId)) throw new Error("credit_ledger_identity_invalid");
  const row = await db.prepare("SELECT balance_credits FROM credit_ledger_snapshots WHERE payer_kind=? AND payer_id=?")
    .bind(payerKind, payerId).first<{ balance_credits: number }>();
  return row?.balance_credits ?? 0;
}

/** Idempotently issue the verified plan projection's allowance for one billing cycle. */
export async function grantPlanCycleAllowance(db: D1Database, payerId: string, cycleStart: string, cycleEnd: string,
  credits: number, now = new Date().toISOString()): Promise<CreditLedgerEntryResult | null> {
  if (!validId(payerId) || !Number.isFinite(Date.parse(cycleStart)) || !Number.isFinite(Date.parse(cycleEnd))
    || Date.parse(cycleEnd) <= Date.parse(cycleStart) || Date.parse(cycleEnd) <= Date.parse(now)
    || !Number.isSafeInteger(credits) || credits < 0) throw new Error("credit_plan_allowance_invalid");
  if (credits === 0) return null;
  const idempotencyKey = `plan-allowance:${cycleStart}:${cycleEnd}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${payerId}:${idempotencyKey}`));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return appendCreditLedgerEntry(db, { id: `plan-grant:${hash}`, payerKind: "space_wallet", payerId, entryType: "grant",
    deltaCredits: credits, idempotencyKey, sourceKind: "plan", expiresAt: cycleEnd, createdAt: now });
}

export interface CreditLedgerReservationInput {
  reservationId: string;
  payerKind: CreditPayerKind;
  payerId: string;
  credits: number;
  expiresAt: string;
  now?: string;
}

export async function reserveCreditLedgerCredits(db: D1Database, input: CreditLedgerReservationInput): Promise<{
  reserved: boolean; deduplicated: boolean; allocations: Array<{ sourceEntryId: string; sourceKind: "plan" | "topup"; credits: number }>;
}> {
  if (!validId(input.reservationId) || !validId(input.payerId) || !(["space_wallet", "group_pool", "consumer_credits"] as unknown[]).includes(input.payerKind)
    || !Number.isSafeInteger(input.credits) || input.credits < 1 || !Number.isFinite(Date.parse(input.expiresAt))) throw new Error("credit_reservation_invalid");
  const now = input.now ?? new Date().toISOString();
  if (Date.parse(input.expiresAt) <= Date.parse(now) || Date.parse(input.expiresAt) > Date.parse(now) + 2 * 60 * 60_000) throw new Error("credit_reservation_expiry_invalid");
  const existing = await db.prepare("SELECT payer_kind,payer_id,credits,status,expires_at FROM credit_ledger_reservations WHERE reservation_id=?")
    .bind(input.reservationId).first<{ payer_kind: CreditPayerKind; payer_id: string; credits: number; status: string; expires_at: string }>();
  let deduplicated = false;
  if (existing) {
    if (existing.payer_kind !== input.payerKind || existing.payer_id !== input.payerId || existing.credits !== input.credits || existing.expires_at !== input.expiresAt)
      throw new Error("credit_reservation_conflict");
    if (existing.status !== "held" || Date.parse(existing.expires_at) <= Date.parse(now)) throw new Error("credit_reservation_not_held");
    deduplicated = true;
  } else {
    await db.prepare(`INSERT INTO credit_ledger_reservations(reservation_id,payer_kind,payer_id,credits,status,expires_at,created_at,updated_at)
      VALUES(?,?,?,?,'held',?,?,?)`).bind(input.reservationId, input.payerKind, input.payerId, input.credits, input.expiresAt, now, now).run();
  }
  const rows = await db.prepare(`SELECT a.source_entry_id,b.source_kind,a.credits FROM credit_ledger_reservation_allocations a
    JOIN credit_ledger_buckets b ON b.source_entry_id=a.source_entry_id WHERE a.reservation_id=? ORDER BY a.position`)
    .bind(input.reservationId).all<{ source_entry_id: string; source_kind: "plan" | "topup"; credits: number }>();
  return { reserved: true, deduplicated, allocations: (rows.results ?? []).map((row) => ({
    sourceEntryId: row.source_entry_id, sourceKind: row.source_kind, credits: row.credits,
  })) };
}

export async function settleCreditLedgerReservation(db: D1Database, input: {
  reservationId: string; actualCredits: number; usageEventId?: string | null | undefined; now?: string;
}): Promise<{ settled: boolean; deduplicated: boolean; balanceCredits: number }> {
  if (!validId(input.reservationId) || !Number.isSafeInteger(input.actualCredits) || input.actualCredits < 0) throw new Error("credit_settlement_invalid");
  const reservation = await db.prepare("SELECT payer_kind,payer_id,credits,actual_credits,status,expires_at FROM credit_ledger_reservations WHERE reservation_id=?")
    .bind(input.reservationId).first<{ payer_kind: CreditPayerKind; payer_id: string; credits: number; actual_credits: number | null; status: string; expires_at: string }>();
  if (!reservation) throw new Error("credit_reservation_not_found");
  if (reservation.status === "settled") {
    if (reservation.actual_credits !== input.actualCredits) throw new Error("credit_settlement_conflict");
    return { settled: true, deduplicated: true, balanceCredits: await getCreditLedgerBalance(db, reservation.payer_kind, reservation.payer_id) };
  }
  if (reservation.status !== "held" || Date.parse(reservation.expires_at) <= Date.parse(input.now ?? new Date().toISOString())) throw new Error("credit_reservation_not_held");
  if (input.actualCredits > reservation.credits) throw new Error("credit_settlement_exceeds_reservation");
  const allocationRows = await db.prepare(`SELECT a.source_entry_id,a.credits FROM credit_ledger_reservation_allocations a
    WHERE a.reservation_id=? ORDER BY a.position`).bind(input.reservationId).all<{ source_entry_id: string; credits: number }>();
  let remaining = input.actualCredits;
  const statements: D1PreparedStatement[] = [];
  for (const row of allocationRows.results ?? []) {
    const take = Math.min(row.credits, remaining);
    if (take > 0) {
      const id = `credit-debit:${input.reservationId}:${row.source_entry_id}`;
      statements.push(db.prepare(`INSERT OR IGNORE INTO credit_ledger
        (id,payer_kind,payer_id,entry_type,delta_credits,usage_event_id,idempotency_key,related_entry_id,overdraft_allowed,created_at)
        VALUES(?,?,?,'debit',?,?,?,?,0,?)`).bind(id, reservation.payer_kind, reservation.payer_id, -take,
          input.usageEventId ?? null, `credit-reservation:${input.reservationId}:${row.source_entry_id}`, row.source_entry_id, input.now ?? new Date().toISOString()));
      remaining -= take;
    }
  }
  if (remaining !== 0) throw new Error("credit_reservation_allocations_incomplete");
  statements.push(db.prepare(`UPDATE credit_ledger_reservations SET status='settled',actual_credits=?,updated_at=?
    WHERE reservation_id=? AND status='held'`).bind(input.actualCredits, input.now ?? new Date().toISOString(), input.reservationId));
  const result = await db.batch(statements);
  if (result[result.length - 1]?.meta.changes === 0) {
    const settled = await db.prepare("SELECT actual_credits,status FROM credit_ledger_reservations WHERE reservation_id=?")
      .bind(input.reservationId).first<{ actual_credits: number | null; status: string }>();
    if (settled?.status !== "settled" || settled.actual_credits !== input.actualCredits) throw new Error("credit_settlement_conflict");
    return { settled: true, deduplicated: true, balanceCredits: await getCreditLedgerBalance(db, reservation.payer_kind, reservation.payer_id) };
  }
  return { settled: true, deduplicated: false, balanceCredits: await getCreditLedgerBalance(db, reservation.payer_kind, reservation.payer_id) };
}

export async function releaseCreditLedgerReservation(db: D1Database, reservationId: string, now = new Date().toISOString()): Promise<boolean> {
  if (!validId(reservationId)) throw new Error("credit_reservation_invalid");
  const result = await db.prepare("UPDATE credit_ledger_reservations SET status='released',updated_at=? WHERE reservation_id=? AND status='held'")
    .bind(now, reservationId).run();
  return result.meta.changes > 0;
}
