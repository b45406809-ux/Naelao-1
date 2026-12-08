export type CreditPayerKind = "space_wallet" | "group_pool" | "consumer_credits";
export type CreditEntryType = "grant" | "debit" | "refund" | "adjustment" | "pool_transfer";

export interface CreditLedgerEntryInput {
  id: string;
  payerKind: CreditPayerKind;
  payerId: string;
  entryType: CreditEntryType;
  deltaCredits: number;
  idempotencyKey: string;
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
  const result = await db.prepare(`INSERT OR IGNORE INTO credit_ledger
    (id,payer_kind,payer_id,entry_type,delta_credits,usage_event_id,idempotency_key,related_entry_id,overdraft_allowed,expires_at,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(entry.id, entry.payerKind, entry.payerId, entry.entryType, entry.deltaCredits, entry.usageEventId ?? null,
      entry.idempotencyKey, entry.relatedEntryId ?? null, entry.overdraftAllowed === true ? 1 : 0, entry.expiresAt ?? null, createdAt).run();
  const prior = result.meta.changes > 0 ? null : await db.prepare(`SELECT id,entry_type,delta_credits,usage_event_id,related_entry_id,overdraft_allowed,expires_at
    FROM credit_ledger WHERE payer_kind=? AND payer_id=? AND idempotency_key=?`)
    .bind(entry.payerKind, entry.payerId, entry.idempotencyKey).first<{
      id: string; entry_type: CreditEntryType; delta_credits: number; usage_event_id: string | null; related_entry_id: string | null;
      overdraft_allowed: number; expires_at: string | null;
    }>();
  if (result.meta.changes === 0 && (!prior || prior.id !== entry.id || prior.entry_type !== entry.entryType || prior.delta_credits !== entry.deltaCredits
    || prior.usage_event_id !== (entry.usageEventId ?? null) || prior.related_entry_id !== (entry.relatedEntryId ?? null)
    || prior.overdraft_allowed !== (entry.overdraftAllowed === true ? 1 : 0) || prior.expires_at !== (entry.expiresAt ?? null))) {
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
