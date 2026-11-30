import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import {
  dispatchPendingSpaceMemberInvitationEmails,
  dispatchSpaceMemberInvitationEmail,
  encryptSpaceMemberInvitationEmailPayload,
} from "./space-member-invitation-email-outbox.js";

const secret = "space-member-invitation-email-test-secret";

function setup() {
  const { db, ...platformDb } = createFakeD1([
    `CREATE TABLE space_member_invitations(id TEXT PRIMARY KEY,tenant_id TEXT,space_id TEXT,product_id TEXT,inviter_user_id TEXT,role TEXT,status TEXT,expires_at TEXT)`,
    `CREATE TABLE spaces(id TEXT,tenant_id TEXT,status TEXT)`,
    `CREATE TABLE products(id TEXT,tenant_id TEXT,status TEXT)`,
    `CREATE TABLE space_members(space_id TEXT,tenant_id TEXT,end_user_id TEXT,role TEXT,suspended_at TEXT)`,
    `CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,email_verified_at TEXT,suspended_at TEXT,deleted_at TEXT,erasure_started_at TEXT)`,
  ]);
  db.exec(readFileSync(join(__dirname, "../../../infra/migrations/0311_space_member_invitation_email_outbox.sql"), "utf8"));
  db.exec("INSERT INTO spaces VALUES('space-a','tenant-a','active')");
  db.exec("INSERT INTO products VALUES('product-a','tenant-a','active')");
  db.exec("INSERT INTO space_member_invitations VALUES('invite-a','tenant-a','space-a','product-a','owner-a','owner','pending','2099-01-01T00:00:00.000Z')");
  db.exec("INSERT INTO space_members VALUES('space-a','tenant-a','owner-a','owner',NULL)");
  db.exec("INSERT INTO product_end_users VALUES('product-a','owner-a','2026-01-01T00:00:00.000Z',NULL,NULL,NULL)");
  const payload = { token: "A".repeat(43), recipient: "member@example.test", invite_url: "https://app.example.test/p/demo/accept-invitation#token=" + "A".repeat(43), product_name: "Demo", role: "member" };
  return { db, platformDb, payload };
}

async function seed(db: ReturnType<typeof setup>["platformDb"], payload: ReturnType<typeof setup>["payload"]) {
  const encrypted = await encryptSpaceMemberInvitationEmailPayload(secret, payload);
  await db.prepare(`INSERT INTO space_member_invitation_email_outbox
    (operation_id,tenant_id,space_id,invitation_id,recipient_hash,encrypted_payload)
    VALUES('op-a','tenant-a','space-a','invite-a',?,?)`)
    .bind([...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload.recipient)))].map(x => x.toString(16).padStart(2, "0")).join(""), encrypted).run();
  return encrypted;
}

describe("Space member invitation email outbox", () => {
  it("encrypts the recipient and bearer token, then records provider acceptance", async () => {
    const { db, platformDb, payload } = setup();
    const encrypted = await seed(platformDb, payload);
    expect(encrypted).not.toContain(payload.token);
    const fetch = vi.fn(async (request: Request) => {
      const message = await request.json() as { to: string; body: string; notification_id: string; space_id: string };
      expect(message).toMatchObject({ to: payload.recipient, notification_id: "space-member-invite:op-a", space_id: "space-a" });
      expect(message.body).toContain(payload.invite_url);
      return Response.json({ delivered: true, provider_receipt_id: "mail_receipt_456" });
    });
    expect(await dispatchSpaceMemberInvitationEmail(platformDb, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: { fetch } as never }, "op-a")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT status,provider_receipt_id,attempt_count FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get())
      .toEqual({ status: "accepted", provider_receipt_id: "mail_receipt_456", attempt_count: 1 });
  });

  it("cancels delivery after inviter authority is revoked and retries transient provider errors", async () => {
    const revoked = setup();
    await seed(revoked.platformDb, revoked.payload);
    revoked.db.exec("UPDATE space_members SET suspended_at='now' WHERE end_user_id='owner-a'");
    const never = vi.fn();
    expect(await dispatchSpaceMemberInvitationEmail(revoked.platformDb, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: { fetch: never } as never }, "op-a")).toBe(false);
    expect(never).not.toHaveBeenCalled();
    expect(revoked.db.prepare("SELECT status FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get()).toEqual({ status: "cancelled" });

    const erased = setup();
    await seed(erased.platformDb, erased.payload);
    erased.db.exec("UPDATE product_end_users SET erasure_started_at='now' WHERE end_user_id='owner-a'");
    const noSend = vi.fn();
    expect(await dispatchSpaceMemberInvitationEmail(erased.platformDb, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: { fetch: noSend } as never }, "op-a")).toBe(false);
    expect(noSend).not.toHaveBeenCalled();
    expect(erased.db.prepare("SELECT status FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get()).toEqual({ status: "cancelled" });

    const retrying = setup();
    await seed(retrying.platformDb, retrying.payload);
    expect(await dispatchPendingSpaceMemberInvitationEmails(retrying.platformDb, { PLATFORM_SECRET: secret,
      NOTIFICATIONS_WORKER: { fetch: async () => new Response("unavailable", { status: 503 }) } as never })).toEqual({ accepted: 0, deferred: 1 });
    expect(retrying.db.prepare("SELECT status,attempt_count,last_error_code FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get())
      .toEqual({ status: "pending", attempt_count: 1, last_error_code: "notification_http_503" });
  });
});
