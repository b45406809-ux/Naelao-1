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
    `CREATE TABLE space_member_invitations(id TEXT PRIMARY KEY,tenant_id TEXT,space_id TEXT,status TEXT,expires_at TEXT)`,
  ]);
  db.exec(readFileSync(join(__dirname, "../../../infra/migrations/0311_space_member_invitation_email_outbox.sql"), "utf8"));
  db.exec("INSERT INTO space_member_invitations VALUES('invite-a','tenant-a','space-a','pending','2099-01-01T00:00:00.000Z')");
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
      const message = await request.json() as { to: string; body: string; notification_id: string };
      expect(message).toMatchObject({ to: payload.recipient, notification_id: "space-member-invite:op-a" });
      expect(message.body).toContain(payload.invite_url);
      return Response.json({ delivered: true, provider_receipt_id: "mail_receipt_456" });
    });
    expect(await dispatchSpaceMemberInvitationEmail(platformDb, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: { fetch } as never }, "op-a")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT status,provider_receipt_id,attempt_count FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get())
      .toEqual({ status: "accepted", provider_receipt_id: "mail_receipt_456", attempt_count: 1 });
  });

  it("cancels delivery after an invitation is revoked and retries transient provider errors", async () => {
    const revoked = setup();
    await seed(revoked.platformDb, revoked.payload);
    revoked.db.exec("UPDATE space_member_invitations SET status='revoked' WHERE id='invite-a'");
    const never = vi.fn();
    expect(await dispatchSpaceMemberInvitationEmail(revoked.platformDb, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: { fetch: never } as never }, "op-a")).toBe(false);
    expect(never).not.toHaveBeenCalled();
    expect(revoked.db.prepare("SELECT status FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get()).toEqual({ status: "cancelled" });

    const retrying = setup();
    await seed(retrying.platformDb, retrying.payload);
    expect(await dispatchPendingSpaceMemberInvitationEmails(retrying.platformDb, { PLATFORM_SECRET: secret,
      NOTIFICATIONS_WORKER: { fetch: async () => new Response("unavailable", { status: 503 }) } as never })).toEqual({ accepted: 0, deferred: 1 });
    expect(retrying.db.prepare("SELECT status,attempt_count,last_error_code FROM space_member_invitation_email_outbox WHERE operation_id='op-a'").get())
      .toEqual({ status: "pending", attempt_count: 1, last_error_code: "notification_http_503" });
  });
});
