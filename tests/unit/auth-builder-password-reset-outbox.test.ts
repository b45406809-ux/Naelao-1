import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AuthEnv } from "../../workers/auth/src/index.js";
import worker from "../../workers/auth/src/index.js";
import { dispatchBuilderPasswordResetEmail, enqueueBuilderPasswordResetEmail } from "../../workers/auth/src/builder-password-reset-outbox.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

function makeDb() {
  const migration = (name: string) => readFileSync(join(__dirname, "../../infra/migrations", name), "utf8");
  const fake = createFakeD1([
    migration("0001_users.sql"),
    migration("0002_orgs.sql"),
    migration("0004_billing.sql"),
    migration("0030_token_version.sql"),
    migration("0057_builder_password_reset_tokens.sql"),
    migration("0245_builder_password_reset_email_outbox.sql"),
  ]);
  return { sqlite: fake.db, db: fake as unknown as D1Database };
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("builder password reset outbox", () => {
  it("retries provider 5xx three times, then accepts once with a stable notification id", async () => {
    const { sqlite, db } = makeDb();
    const input = {
      tenantId: "tenant-test", userId: "user-test", email: "owner@example.invalid",
      tokenId: "token-test", tokenHash: "synthetic-token-hash", token: "synthetic-reset-token",
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    };
    sqlite.prepare("INSERT INTO builder_password_reset_tokens (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
      .run(input.tokenId, input.userId, input.tokenHash, input.expiresAt);
    const notifications = vi.fn(async () => new Response("unavailable", { status: 503 }));
    const env = { PLATFORM_SECRET: "synthetic-platform-secret", NOTIFICATIONS_WORKER: { fetch: notifications } as never, BUILDER_DASHBOARD_URL: "https://dashboard.example.invalid" };
    const operationId = await enqueueBuilderPasswordResetEmail(db as never, env, input);
    const encrypted = sqlite.prepare("SELECT encrypted_payload FROM builder_password_reset_email_outbox WHERE operation_id=?").get(operationId) as { encrypted_payload: string };
    expect(encrypted.encrypted_payload).not.toContain(input.token);
    const ids: string[] = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (attempt === 4) notifications.mockImplementationOnce(async () => Response.json({ delivered: true, outcome: "provider_accepted", provider_receipt_id: "receipt-test" }));
      if (attempt > 1) sqlite.prepare("UPDATE builder_password_reset_email_outbox SET next_attempt_at=datetime('now','-1 second') WHERE operation_id=?").run(operationId);
      const accepted = await dispatchBuilderPasswordResetEmail(db as never, env, operationId);
      expect(accepted).toBe(attempt === 4);
      const request = notifications.mock.calls[attempt - 1]![0];
      const payload = await request.clone().json() as { notification_id: string; to: string; body: string };
      ids.push(payload.notification_id);
      expect(payload.to).toBe(input.email);
      expect(payload.body).toContain(input.token);
    }
    expect(notifications).toHaveBeenCalledTimes(4);
    expect(new Set(ids).size).toBe(1);
    const row = sqlite.prepare("SELECT status, attempt_count, encrypted_payload, provider_receipt_id FROM builder_password_reset_email_outbox WHERE operation_id=?").get(operationId) as { status: string; attempt_count: number; encrypted_payload: string; provider_receipt_id: string };
    expect(row).toEqual({ status: "accepted", attempt_count: 4, encrypted_payload: "", provider_receipt_id: "receipt-test" });
  });

  it("reclaims a sending row only after its lease expires, so a live lease never double-sends (D01.W4)", async () => {
    const { sqlite, db } = makeDb();
    const input = {
      tenantId: "tenant-test", userId: "user-test", email: "owner@example.invalid",
      tokenId: "token-lease", tokenHash: "synthetic-token-hash", token: "synthetic-reset-token",
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    };
    sqlite.prepare("INSERT INTO builder_password_reset_tokens (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
      .run(input.tokenId, input.userId, input.tokenHash, input.expiresAt);
    const notifications = vi.fn(async () => Response.json({ delivered: true, outcome: "provider_accepted", provider_receipt_id: "receipt-lease" }));
    const env = { PLATFORM_SECRET: "synthetic-platform-secret", NOTIFICATIONS_WORKER: { fetch: notifications } as never, BUILDER_DASHBOARD_URL: "https://dashboard.example.invalid" };
    const operationId = await enqueueBuilderPasswordResetEmail(db as never, env, input);

    // A live lease held by another worker: no second send.
    sqlite.prepare("UPDATE builder_password_reset_email_outbox SET status='sending', lease_token='other-worker', lease_until=datetime('now','+5 minutes') WHERE operation_id=?").run(operationId);
    expect(await dispatchBuilderPasswordResetEmail(db as never, env, operationId)).toBe(false);
    expect(notifications).not.toHaveBeenCalled();

    // The lease has expired (worker died mid-send): the row is reclaimed and sent once.
    sqlite.prepare("UPDATE builder_password_reset_email_outbox SET lease_until=datetime('now','-1 second') WHERE operation_id=?").run(operationId);
    expect(await dispatchBuilderPasswordResetEmail(db as never, env, operationId)).toBe(true);
    expect(notifications).toHaveBeenCalledTimes(1);
    const row = sqlite.prepare("SELECT status, attempt_count FROM builder_password_reset_email_outbox WHERE operation_id=?").get(operationId) as { status: string; attempt_count: number };
    expect(row).toEqual({ status: "accepted", attempt_count: 1 });
  });

  it("ends a transport failure on the last attempt as ambiguous, reuses one notification id, and never sends again (D01.W4)", async () => {
    const { sqlite, db } = makeDb();
    const input = {
      tenantId: "tenant-test", userId: "user-test", email: "owner@example.invalid",
      tokenId: "token-ambiguous", tokenHash: "synthetic-token-hash", token: "synthetic-reset-token",
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    };
    sqlite.prepare("INSERT INTO builder_password_reset_tokens (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
      .run(input.tokenId, input.userId, input.tokenHash, input.expiresAt);
    // The request may have reached Notifications before the connection failed.
    const notifications = vi.fn(async () => { throw new Error("connection reset"); });
    const env = { PLATFORM_SECRET: "synthetic-platform-secret", NOTIFICATIONS_WORKER: { fetch: notifications } as never, BUILDER_DASHBOARD_URL: "https://dashboard.example.invalid" };
    const operationId = await enqueueBuilderPasswordResetEmail(db as never, env, input);
    // MAX_ATTEMPTS (12) attempts; only the last one becomes terminal.
    for (let attempt = 1; attempt <= 12; attempt++) {
      if (attempt > 1) sqlite.prepare("UPDATE builder_password_reset_email_outbox SET next_attempt_at=datetime('now','-1 second') WHERE operation_id=?").run(operationId);
      expect(await dispatchBuilderPasswordResetEmail(db as never, env, operationId)).toBe(false);
    }
    const row = sqlite.prepare("SELECT status, attempt_count, last_error_code FROM builder_password_reset_email_outbox WHERE operation_id=?")
      .get(operationId) as { status: string; attempt_count: number; last_error_code: string };
    expect(row.status).toBe("ambiguous");
    expect(row.attempt_count).toBe(12);
    expect(row.last_error_code).toBe("notification_transport_ambiguous");
    const ids = notifications.mock.calls.map((call) => (call[0] as Request).clone()).map(async (req) => (await req.json() as { notification_id: string }).notification_id);
    const sentIds = await Promise.all(ids);
    expect(new Set(sentIds).size).toBe(1);

    // Terminal: a later dispatch must not send again.
    sqlite.prepare("UPDATE builder_password_reset_email_outbox SET next_attempt_at=datetime('now','-1 second') WHERE operation_id=?").run(operationId);
    expect(await dispatchBuilderPasswordResetEmail(db as never, env, operationId)).toBe(false);
    expect(notifications).toHaveBeenCalledTimes(12);
  });

  it("keeps the reset-request response identical for existing and unknown addresses", async () => {
    const { sqlite, db } = makeDb();
    sqlite.prepare("INSERT INTO users (id,org_id,email,status) VALUES (?,?,?,'active')").run("user-test", "tenant-test", "owner@example.invalid");
    const env = { PLATFORM_DB: db, PLATFORM_SECRET: "synthetic-platform-secret", JWT_SECRET: "synthetic-jwt-secret" } as unknown as AuthEnv;
    const request = (email: string) => worker.fetch(new Request("https://auth.test/request-password-reset", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }),
    }), env, {} as ExecutionContext);
    const known = await request("owner@example.invalid");
    const unknown = await request("unknown@example.invalid");
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM builder_password_reset_email_outbox").get()).toMatchObject({ count: 1 });
    expect(sqlite.prepare("SELECT encrypted_payload FROM builder_password_reset_email_outbox").get()).toBeTruthy();
  });

  it("allows exactly one concurrent reset claim and increments token_version once", async () => {
    const { sqlite, db } = makeDb();
    sqlite.prepare("INSERT INTO users (id,email,org_id,password_hash,token_version) VALUES ('user-test','owner@example.invalid','tenant-test','old-hash',7)").run();
    const token = "synthetic-concurrent-reset-token";
    sqlite.prepare("INSERT INTO builder_password_reset_tokens (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
      .run("token-test", "user-test", await digest(token), new Date(Date.now() + 60_000).toISOString());
    const env = { PLATFORM_DB: db, PLATFORM_SECRET: "synthetic-platform-secret", JWT_SECRET: "synthetic-jwt-secret" } as unknown as AuthEnv;
    const reset = () => worker.fetch(new Request("https://auth.test/reset-password", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, new_password: "a synthetic replacement passphrase" }),
    }), env, {} as ExecutionContext);
    const responses = await Promise.all([reset(), reset()]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    expect(sqlite.prepare("SELECT token_version FROM users WHERE id='user-test'").get()).toEqual({ token_version: 8 });
    expect(sqlite.prepare("SELECT used_at FROM builder_password_reset_tokens WHERE id='token-test'").get()).toMatchObject({ used_at: expect.any(String) });
  });

  it("rejects a token expired by one millisecond", async () => {
    const { sqlite, db } = makeDb();
    sqlite.prepare("INSERT INTO users (id,email,org_id,password_hash,token_version) VALUES ('user-test','owner@example.invalid','tenant-test','old-hash',2)").run();
    const token = "synthetic-expired-reset-token";
    sqlite.prepare("INSERT INTO builder_password_reset_tokens (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
      .run("token-test", "user-test", await digest(token), new Date(Date.now() - 1).toISOString());
    const env = { PLATFORM_DB: db, PLATFORM_SECRET: "synthetic-platform-secret", JWT_SECRET: "synthetic-jwt-secret" } as unknown as AuthEnv;
    const response = await worker.fetch(new Request("https://auth.test/reset-password", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, new_password: "a synthetic replacement passphrase" }),
    }), env, {} as ExecutionContext);
    expect(response.status).toBe(400);
    expect(sqlite.prepare("SELECT token_version FROM users WHERE id='user-test'").get()).toEqual({ token_version: 2 });
  });
});
