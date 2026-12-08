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
  groupId?: string;
  callerId?: string;
}

export async function reserveCreditLedgerCredits(db: D1Database, input: CreditLedgerReservationInput): Promise<{
  reserved: boolean; deduplicated: boolean; allocations: Array<{ sourceEntryId: string; sourceKind: "plan" | "topup"; credits: number }>;
}> {
  if (!validId(input.reservationId) || !validId(input.payerId) || !(["space_wallet", "group_pool", "consumer_credits"] as unknown[]).includes(input.payerKind)
    || !Number.isSafeInteger(input.credits) || input.credits < 1 || !Number.isFinite(Date.parse(input.expiresAt))) throw new Error("credit_reservation_invalid");
  if ((input.payerKind === "group_pool" && (!validId(input.groupId) || !validId(input.callerId)))
    || (input.payerKind !== "group_pool" && (input.groupId !== undefined || input.callerId !== undefined))) throw new Error("credit_group_pool_caller_required");
  const now = input.now ?? new Date().toISOString();
  if (Date.parse(input.expiresAt) <= Date.parse(now) || Date.parse(input.expiresAt) > Date.parse(now) + 2 * 60 * 60_000) throw new Error("credit_reservation_expiry_invalid");
  const existing = await db.prepare("SELECT payer_kind,payer_id,credits,status,expires_at,group_id,caller_id FROM credit_ledger_reservations WHERE reservation_id=?")
    .bind(input.reservationId).first<{ payer_kind: CreditPayerKind; payer_id: string; credits: number; status: string; expires_at: string; group_id: string | null; caller_id: string | null }>();
  let deduplicated = false;
  if (existing) {
    if (existing.payer_kind !== input.payerKind || existing.payer_id !== input.payerId || existing.credits !== input.credits || existing.expires_at !== input.expiresAt
      || existing.group_id !== (input.groupId ?? null) || existing.caller_id !== (input.callerId ?? null))
      throw new Error("credit_reservation_conflict");
    if (existing.status !== "held" || Date.parse(existing.expires_at) <= Date.parse(now)) throw new Error("credit_reservation_not_held");
    deduplicated = true;
  } else {
    await db.prepare(`INSERT INTO credit_ledger_reservations(reservation_id,payer_kind,payer_id,credits,status,expires_at,created_at,updated_at,group_id,caller_id)
      VALUES(?,?,?,?,'held',?,?,?,?,?)`).bind(input.reservationId, input.payerKind, input.payerId, input.credits, input.expiresAt, now, now,
      input.groupId ?? null, input.callerId ?? null).run();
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

export async function transferWalletCreditsToGroupPool(db: D1Database, input: {
  transferId: string; poolId: string; groupId: string; hostPayerId: string; credits: number;
  perCallerCap: number; expiresAt: string; now?: string;
}): Promise<{ transferred: boolean; deduplicated: boolean; poolBalance: number }> {
  const now = input.now ?? new Date().toISOString();
  if (![input.transferId, input.poolId, input.groupId, input.hostPayerId].every(value => validId(value))
    || !Number.isSafeInteger(input.credits) || input.credits < 1 || !Number.isSafeInteger(input.perCallerCap)
    || input.perCallerCap < 1 || !Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) <= Date.parse(now))
    throw new Error("credit_group_pool_transfer_invalid");
  const payload = `${input.poolId}:${input.groupId}:${input.hostPayerId}:${input.credits}:${input.perCallerCap}:${input.expiresAt}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const payloadHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const prior = await db.prepare(`SELECT pool_id,credits,payload_hash FROM credit_group_pool_transfers WHERE transfer_id=?`)
    .bind(input.transferId).first<{ pool_id: string; credits: number; payload_hash: string }>();
  if (prior) {
    if (prior.pool_id !== input.poolId || prior.credits !== input.credits || prior.payload_hash !== payloadHash) throw new Error("credit_group_pool_transfer_conflict");
    return { transferred: false, deduplicated: true, poolBalance: await getCreditLedgerBalance(db, "group_pool", input.poolId) };
  }
  const pool = await db.prepare("SELECT group_id,host_payer_id,per_caller_cap,expires_at,status FROM credit_group_pools WHERE pool_id=?")
    .bind(input.poolId).first<{ group_id: string; host_payer_id: string; per_caller_cap: number; expires_at: string; status: string }>();
  if (pool && (pool.group_id !== input.groupId || pool.host_payer_id !== input.hostPayerId || pool.per_caller_cap !== input.perCallerCap
    || pool.expires_at !== input.expiresAt || pool.status !== "active")) throw new Error("credit_group_pool_policy_conflict");
  const sources = await db.prepare(`SELECT b.source_entry_id,b.source_kind,b.expires_at,
      b.balance_credits-COALESCE(h.held_credits,0) AS available
    FROM credit_ledger_buckets b LEFT JOIN (
      SELECT a.source_entry_id,SUM(a.credits) held_credits FROM credit_ledger_reservation_allocations a
      JOIN credit_ledger_reservations r USING(reservation_id) WHERE r.status='held' AND julianday(r.expires_at)>julianday(?)
      GROUP BY a.source_entry_id
    ) h ON h.source_entry_id=b.source_entry_id
    WHERE b.payer_kind='space_wallet' AND b.payer_id=? AND b.balance_credits>0
      AND b.expires_at IS NOT NULL AND julianday(b.expires_at)>julianday(?)
    ORDER BY CASE b.source_kind WHEN 'plan' THEN 0 ELSE 1 END,b.expires_at,b.source_entry_id`)
    .bind(now, input.hostPayerId, input.expiresAt).all<{ source_entry_id: string; source_kind: "plan" | "topup"; expires_at: string; available: number }>();
  let remaining = input.credits;
  const allocations: Array<{ source: typeof sources.results[number]; credits: number }> = [];
  for (const source of sources.results ?? []) {
    const take = Math.min(Math.max(0, source.available), remaining);
    if (take) { allocations.push({ source, credits: take }); remaining -= take; }
    if (!remaining) break;
  }
  if (remaining) throw new Error("credit_group_pool_insufficient");
  const statements: D1PreparedStatement[] = [];
  statements.push(db.prepare(`INSERT OR IGNORE INTO credit_group_pools(pool_id,group_id,host_payer_id,per_caller_cap,expires_at,status,created_at)
    VALUES(?,?,?,?,?,'active',?)`).bind(input.poolId, input.groupId, input.hostPayerId, input.perCallerCap, input.expiresAt, now));
  statements.push(db.prepare(`INSERT INTO credit_group_pool_transfers(transfer_id,pool_id,credits,payload_hash,created_at) VALUES(?,?,?,?,?)`)
    .bind(input.transferId, input.poolId, input.credits, payloadHash, now));
  for (const [index, allocation] of allocations.entries()) {
    const hostId = `pool-host:${input.transferId}:${index}`;
    const poolEntryId = `pool-credit:${input.transferId}:${index}`;
    statements.push(db.prepare(`INSERT INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,related_entry_id,expires_at,created_at,source_kind)
      VALUES(?,'space_wallet',?,'pool_transfer',?,?,?,NULL,?,NULL)`)
      .bind(hostId, input.hostPayerId, -allocation.credits, `pool-host:${input.transferId}:${index}`, allocation.source.source_entry_id, now));
    statements.push(db.prepare(`INSERT INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,related_entry_id,expires_at,created_at,source_kind)
      VALUES(?,'group_pool',?,'pool_transfer',?,?,?,?,?,?)`)
      .bind(poolEntryId, input.poolId, allocation.credits, `pool-credit:${input.transferId}:${index}`, allocation.source.source_entry_id,
        allocation.source.expires_at, now, allocation.source.source_kind));
  }
  try { await db.batch(statements); }
  catch (error) {
    const replay = await db.prepare("SELECT pool_id,credits,payload_hash FROM credit_group_pool_transfers WHERE transfer_id=?")
      .bind(input.transferId).first<{ pool_id: string; credits: number; payload_hash: string }>();
    if (replay?.pool_id === input.poolId && replay.credits === input.credits && replay.payload_hash === payloadHash)
      return { transferred: false, deduplicated: true, poolBalance: await getCreditLedgerBalance(db, "group_pool", input.poolId) };
    throw error;
  }
  return { transferred: true, deduplicated: false, poolBalance: await getCreditLedgerBalance(db, "group_pool", input.poolId) };
}

export async function returnExpiredGroupPoolCredits(db: D1Database, poolId: string, now = new Date().toISOString()): Promise<{
  returned: boolean; deduplicated: boolean; creditsReturned: number;
}> {
  if (!validId(poolId) || !Number.isFinite(Date.parse(now))) throw new Error("credit_group_pool_identity_invalid");
  const pool = await db.prepare("SELECT host_payer_id,expires_at,status FROM credit_group_pools WHERE pool_id=?")
    .bind(poolId).first<{ host_payer_id: string; expires_at: string; status: string }>();
  if (!pool) throw new Error("credit_group_pool_not_found");
  if (pool.status === "returned") return { returned: false, deduplicated: true, creditsReturned: 0 };
  if (Date.parse(pool.expires_at) > Date.parse(now)) throw new Error("credit_group_pool_not_expired");
  const held = await db.prepare(`SELECT COUNT(*) AS n FROM credit_ledger_reservations
    WHERE payer_kind='group_pool' AND payer_id=? AND status='held' AND julianday(expires_at)>julianday(?)`).bind(poolId, now).first<{ n: number }>();
  if ((held?.n ?? 0) > 0) throw new Error("credit_group_pool_reservations_active");
  const buckets = await db.prepare(`SELECT b.source_entry_id,b.source_kind,b.expires_at,b.balance_credits
    FROM credit_ledger_buckets b WHERE b.payer_kind='group_pool' AND b.payer_id=? AND b.balance_credits>0
      AND b.expires_at IS NOT NULL AND julianday(b.expires_at)>julianday(?) ORDER BY b.source_entry_id`)
    .bind(poolId, now).all<{ source_entry_id: string; source_kind: "plan" | "topup"; expires_at: string; balance_credits: number }>();
  const statements: D1PreparedStatement[] = [db.prepare("UPDATE credit_group_pools SET status='returning' WHERE pool_id=? AND status='active'").bind(poolId)];
  for (const bucket of buckets.results ?? []) {
    const amount = bucket.balance_credits;
    const debitId = `pool-return-debit:${poolId}:${bucket.source_entry_id}`;
    const returnId = `pool-return-credit:${poolId}:${bucket.source_entry_id}`;
    statements.push(db.prepare(`INSERT OR IGNORE INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,related_entry_id,created_at)
      SELECT ?,'group_pool',?,'pool_transfer',?,?,?,? WHERE EXISTS(SELECT 1 FROM credit_group_pools WHERE pool_id=? AND status='returning')`)
      .bind(debitId, poolId, -amount, debitId, bucket.source_entry_id, now, poolId));
    statements.push(db.prepare(`INSERT OR IGNORE INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,related_entry_id,expires_at,created_at,source_kind)
      SELECT ?,'space_wallet',?,'pool_transfer',?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM credit_group_pools WHERE pool_id=? AND status='returning')`)
      .bind(returnId, pool.host_payer_id, amount, returnId, bucket.source_entry_id, bucket.expires_at, now, bucket.source_kind, poolId));
  }
  statements.push(db.prepare("UPDATE credit_group_pools SET status='returned',returned_at=? WHERE pool_id=? AND status='returning'").bind(now, poolId));
  const results = await db.batch(statements);
  const final = await db.prepare("SELECT status FROM credit_group_pools WHERE pool_id=?").bind(poolId).first<{ status: string }>();
  const amount = (buckets.results ?? []).reduce((sum, row) => sum + row.balance_credits, 0);
  return { returned: final?.status === "returned", deduplicated: (results[0]?.meta.changes ?? 0) === 0,
    creditsReturned: amount };
}

export async function expireGroupCreditPools(db: D1Database, now = new Date().toISOString(), limit = 100): Promise<{
  scanned: number; returned: number; deferred: number;
}> {
  if (!Number.isFinite(Date.parse(now)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("credit_group_pool_sweep_invalid");
  const rows = await db.prepare(`SELECT pool_id FROM credit_group_pools WHERE status='active' AND julianday(expires_at)<=julianday(?)
    ORDER BY expires_at,pool_id LIMIT ?`).bind(now, limit).all<{ pool_id: string }>();
  let returned = 0;
  let deferred = 0;
  for (const row of rows.results ?? []) {
    try {
      const result = await returnExpiredGroupPoolCredits(db, row.pool_id, now);
      if (result.returned) returned += 1;
    } catch (error) {
      if (error instanceof Error && error.message === "credit_group_pool_reservations_active") deferred += 1;
      else throw error;
    }
  }
  return { scanned: rows.results?.length ?? 0, returned, deferred };
}
