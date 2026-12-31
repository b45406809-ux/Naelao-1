import { traced } from "@naelao/tracing";
export type SpaceMemberInvitationEmailPayload = { token: string; recipient: string; invite_url: string; product_name: string; role: string };
type Payload = SpaceMemberInvitationEmailPayload;
type Db = Pick<D1Database, "prepare">;

const MAX_ATTEMPTS = 12;
const LEASE_SECONDS = 60;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function outboxKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("naelao-space-invitation-email-v1"), info: new TextEncoder().encode("encrypted-outbox-payload") },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

export async function encryptSpaceMemberInvitationEmailPayload(secret: string, payload: SpaceMemberInvitationEmailPayload): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await outboxKey(secret),
    new TextEncoder().encode(JSON.stringify(payload)));
  return `v1.${bytesToBase64(nonce)}.${bytesToBase64(new Uint8Array(encrypted))}`;
}

export async function decryptSpaceMemberInvitationEmailPayload(secret: string, envelope: string): Promise<Payload> {
  const [version, nonce, ciphertext, extra] = envelope.split(".");
  if (version !== "v1" || !nonce || !ciphertext || extra !== undefined) throw new Error("invalid_encrypted_payload");
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64ToBytes(nonce) }, await outboxKey(secret), base64ToBytes(ciphertext));
  const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (!value || typeof value !== "object" || typeof (value as Payload).token !== "string" ||
      typeof (value as Payload).recipient !== "string" || typeof (value as Payload).invite_url !== "string" ||
      typeof (value as Payload).product_name !== "string" || typeof (value as Payload).role !== "string")
    throw new Error("invalid_email_payload");
  return value as Payload;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface Row {
  operation_id: string;
  tenant_id: string;
  space_id: string;
  invitation_id: string;
  recipient_hash: string;
  encrypted_payload: string;
  attempt_count: number;
}

export interface SpaceMemberInvitationEmailEnv {
  PLATFORM_SECRET: string;
  NOTIFICATIONS_WORKER?: Fetcher;
}

async function dispatchOne(db: Db, env: SpaceMemberInvitationEmailEnv, operationId: string): Promise<boolean> {
  const leaseToken = crypto.randomUUID();
  const claim = await db.prepare(
    `UPDATE space_member_invitation_email_outbox SET status='sending',lease_token=?,lease_until=datetime('now',?),
       attempt_count=attempt_count+1,updated_at=datetime('now')
      WHERE operation_id=? AND attempt_count<? AND ((status='pending' AND next_attempt_at<=datetime('now'))
        OR (status='sending' AND lease_until<=datetime('now')))`
  ).bind(leaseToken, `+${LEASE_SECONDS} seconds`, operationId, MAX_ATTEMPTS).run();
  if (claim.meta.changes !== 1) return false;
  const row = await db.prepare(
    `SELECT o.operation_id,o.tenant_id,o.space_id,o.invitation_id,o.recipient_hash,o.encrypted_payload,o.attempt_count
       FROM space_member_invitation_email_outbox o WHERE o.operation_id=? AND o.lease_token=? AND o.status='sending'`
  ).bind(operationId, leaseToken).first<Row>();
  if (!row) return false;

  let errorCode = "notification_binding_unavailable";
  try {
    const live = await db.prepare(
      `SELECT 1 FROM space_member_invitations i
        JOIN spaces s ON s.id=i.space_id AND s.tenant_id=i.tenant_id AND s.status='active'
        JOIN products p ON p.id=i.product_id AND p.tenant_id=i.tenant_id AND p.status='active'
        JOIN space_members inviter
          ON inviter.space_id=i.space_id AND inviter.tenant_id=i.tenant_id AND inviter.end_user_id=i.inviter_user_id
        JOIN product_end_users inviter_product
          ON inviter_product.product_space_id=i.product_id AND inviter_product.end_user_id=i.inviter_user_id
          AND inviter_product.email_verified_at IS NOT NULL AND inviter_product.suspended_at IS NULL
          AND inviter_product.deleted_at IS NULL AND inviter_product.erasure_started_at IS NULL
        WHERE i.id=? AND i.tenant_id=? AND i.space_id=? AND i.status='pending'
          AND i.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND inviter.suspended_at IS NULL
          AND inviter.role IN ('owner','admin') AND (i.role!='admin' OR inviter.role='owner')`
    ).bind(row.invitation_id, row.tenant_id, row.space_id).first();
    if (!live) {
      await db.prepare(`UPDATE space_member_invitation_email_outbox SET status='cancelled',updated_at=datetime('now'),
          lease_token=NULL,lease_until=NULL,last_error_code=NULL WHERE operation_id=? AND status='sending' AND lease_token=?`)
        .bind(operationId, leaseToken).run();
      return false;
    }
    if (!env.NOTIFICATIONS_WORKER) throw new Error(errorCode);
    const payload = await decryptSpaceMemberInvitationEmailPayload(env.PLATFORM_SECRET, row.encrypted_payload);
    if (await sha256Hex(payload.recipient.trim().toLowerCase()) !== row.recipient_hash) throw new Error("recipient_integrity_failed");
    const response = await traced(env.NOTIFICATIONS_WORKER).fetch(new Request("http://notifications-worker/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": row.tenant_id },
      body: JSON.stringify({
        channel: "email", space_id: row.space_id, to: payload.recipient,
        subject: `Invitation to join ${payload.product_name}`,
        body: `You have been invited to join ${payload.product_name} as a ${payload.role}. Accept your invitation: ${payload.invite_url}\n\nThis link is single-use and expires in 7 days. Sign in to a Product account with this verified email to accept it. If you did not expect this invitation, you can ignore this email.`,
        notification_id: `space-member-invite:${row.operation_id}`,
      }),
    }));
    if (response.ok) {
      const result = await response.json<{ delivered?: boolean; provider_receipt_id?: unknown }>().catch(() => ({ delivered: false, provider_receipt_id: undefined }));
      if (result.delivered === true) {
        const receipt = typeof result.provider_receipt_id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(result.provider_receipt_id)
          ? result.provider_receipt_id : null;
        await db.prepare(`UPDATE space_member_invitation_email_outbox SET status='accepted',accepted_at=datetime('now'),
            provider_receipt_id=?,updated_at=datetime('now'),lease_token=NULL,lease_until=NULL,last_error_code=NULL
          WHERE operation_id=? AND status='sending' AND lease_token=?`).bind(receipt, operationId, leaseToken).run();
        return true;
      }
      errorCode = `notification_rejected_${response.status}`;
    } else errorCode = `notification_http_${response.status}`;
  } catch (error) {
    if (error instanceof Error && /^[a-z0-9_]{1,64}$/.test(error.message)) errorCode = error.message;
  }

  const terminal = row.attempt_count >= MAX_ATTEMPTS || errorCode === "notification_http_409" ||
    errorCode === "recipient_integrity_failed" || errorCode === "invalid_encrypted_payload" || errorCode === "invalid_email_payload";
  console.warn(JSON.stringify({ event: terminal ? "space_member_invitation_email_failed" : "space_member_invitation_email_retry",
    operation_id: row.operation_id, tenant_id: row.tenant_id, attempt_count: row.attempt_count, error_code: errorCode }));
  const retrySeconds = Math.min(21_600, 30 * 2 ** Math.min(row.attempt_count - 1, 9));
  await db.prepare(`UPDATE space_member_invitation_email_outbox SET status=?,next_attempt_at=datetime('now',?),
      updated_at=datetime('now'),lease_token=NULL,lease_until=NULL,last_error_code=?
    WHERE operation_id=? AND status='sending' AND lease_token=?`)
    .bind(terminal ? "failed" : "pending", `+${retrySeconds} seconds`, errorCode, operationId, leaseToken).run();
  return false;
}

export function dispatchSpaceMemberInvitationEmail(db: Db, env: SpaceMemberInvitationEmailEnv, operationId: string): Promise<boolean> {
  return dispatchOne(db, env, operationId);
}

export async function dispatchPendingSpaceMemberInvitationEmails(
  db: Db, env: SpaceMemberInvitationEmailEnv, limit = 25,
): Promise<{ accepted: number; deferred: number }> {
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const due = await db.prepare(`SELECT operation_id FROM space_member_invitation_email_outbox
      WHERE attempt_count<? AND ((status='pending' AND next_attempt_at<=datetime('now'))
        OR (status='sending' AND lease_until<=datetime('now')))
      ORDER BY next_attempt_at,created_at,operation_id LIMIT ?`).bind(MAX_ATTEMPTS, boundedLimit).all<{ operation_id: string }>();
  let accepted = 0, deferred = 0;
  for (const row of due.results ?? []) {
    if (await dispatchOne(db, env, row.operation_id)) accepted++;
    else deferred++;
  }
  await db.prepare(`DELETE FROM space_member_invitation_email_outbox WHERE operation_id IN (
      SELECT operation_id FROM space_member_invitation_email_outbox WHERE status IN ('accepted','failed','cancelled')
        AND updated_at<datetime('now','-30 days') LIMIT 100)`).run();
  return { accepted, deferred };
}
