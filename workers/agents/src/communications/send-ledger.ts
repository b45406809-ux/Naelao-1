// D12b.8.5: the host's send ledger (table assistant_email_send_ledger). Order of a send: claim the message,
// open a ledger row, call the transport, settle the row. A row left `dispatching` or `unknown` means the mail may
// have left, so it is only cleared by the owner's reconciliation.
import type { AgentsEnv } from "../index.js";
type Db = AgentsEnv["PLATFORM_DB"];

export const ASSISTANT_MAIL_BACKEND = "assistant_mailbox";

export interface SendLedgerEntry {
  message_id: string;
  idempotency_key: string;
  status: "dispatching" | "sent" | "rejected" | "unknown";
  provider_message_id: string | null;
}
const COLUMNS = "message_id,idempotency_key,status,provider_message_id";

export const ledgerEntryForMessage = (db: Db, identityId: string, messageId: string) =>
  db.prepare(`SELECT ${COLUMNS} FROM assistant_email_send_ledger WHERE identity_id=? AND message_id=?`)
    .bind(identityId, messageId).first<SendLedgerEntry>();

export const ledgerEntryForKey = (db: Db, identityId: string, key: string) =>
  db.prepare(`SELECT ${COLUMNS} FROM assistant_email_send_ledger WHERE identity_id=? AND idempotency_key=?`)
    .bind(identityId, key).first<SendLedgerEntry>();

/** Records the send before dispatch. Only a definitely-not-sent (`rejected`) row is replaced; anything else throws. */
export async function openSendLedger(db: Db, identityId: string, messageId: string, key: string): Promise<void> {
  await db.prepare("DELETE FROM assistant_email_send_ledger WHERE identity_id=? AND message_id=? AND status='rejected'")
    .bind(identityId, messageId).run();
  await db.prepare("INSERT INTO assistant_email_send_ledger(identity_id,message_id,idempotency_key,backend,status) VALUES(?,?,?,?,'dispatching')")
    .bind(identityId, messageId, key, ASSISTANT_MAIL_BACKEND).run();
}

/** Statement that records the outcome, for batching with the message row update. */
export const settleSendLedger = (db: Db, identityId: string, messageId: string, status: "sent" | "rejected" | "unknown",
  providerMessageId: string | null = null, errorCode: string | null = null) =>
  db.prepare("UPDATE assistant_email_send_ledger SET status=?,provider_message_id=?,error_code=?,updated_at=datetime('now') WHERE identity_id=? AND message_id=?")
    .bind(status, providerMessageId, errorCode, identityId, messageId);
