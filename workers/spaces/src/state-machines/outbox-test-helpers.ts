import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { encryptProductAuthEmailPayload } from "../product-auth-email-outbox.js";

export const outboxTestSecret = "outbox-machine-test-secret";
const secret = outboxTestSecret;
export const OUTBOX_SCHEMA = [
  `CREATE TABLE product_auth_email_outbox (
    operation_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL,
    token_id TEXT NOT NULL UNIQUE, message_kind TEXT NOT NULL CHECK (message_kind IN ('password_reset','email_verification')),
    recipient_hash TEXT NOT NULL, encrypted_payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','accepted','failed','cancelled')),
    attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
    lease_token TEXT, lease_until TEXT, last_error_code TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    provider_receipt_id TEXT, accepted_at TEXT)`,
  `CREATE TABLE password_reset_tokens (id TEXT PRIMARY KEY, used_at TEXT, expires_at TEXT NOT NULL)`,
  `CREATE TABLE email_verification_tokens (id TEXT PRIMARY KEY, used_at TEXT, expires_at TEXT NOT NULL)`,
];

async function sha256Hex(v: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function seedOutboxRow(fake: ReturnType<typeof createFakeD1>, id: string, opts: { status?: string; attempts?: number; createdAt?: string; lastError?: string | null; leaseUntil?: string | null; tenant?: string } = {}) {
  const payload = await encryptProductAuthEmailPayload(secret, { token: "tok", recipient: "a@example.com" });
  fake.db.prepare("INSERT OR REPLACE INTO password_reset_tokens(id,expires_at) VALUES(?,datetime('now','+1 day'))").run(`t-${id}`);
  fake.db.prepare(`INSERT INTO product_auth_email_outbox(operation_id,tenant_id,product_space_id,end_user_id,token_id,message_kind,recipient_hash,encrypted_payload,status,attempt_count,created_at,last_error_code,lease_until)
    VALUES(?,?,?,?,?,'password_reset',?,?,?,?,COALESCE(?,datetime('now')),?,?)`)
    .run(id, opts.tenant ?? "tenant-a", "product-a", "user-a", `t-${id}`, await sha256Hex("a@example.com"), payload,
      opts.status ?? "pending", opts.attempts ?? 0, opts.createdAt ?? null, opts.lastError ?? null, opts.leaseUntil ?? null);
}

