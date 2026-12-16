import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import authWorker from "../../workers/auth/src/index.js";
import { cleanExpiredBuilderPasswordResetTokens } from "../../workers/sweeper/src/index.js";
import { verifyJwt } from "@naelao/auth";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

// Launch-readiness audit follow-up: workers/auth (login/register/password-reset — the builder's
// OWN account, not an end user's) had ZERO test coverage of any kind before this file. Loading
// the REAL migration files (not a hand-rolled schema string) is what actually caught three real,
// previously-undetected bugs in /register: `orgs` INSERT referenced a nonexistent `updated_at`
// column and omitted the required NOT NULL `owner_id`; `users` INSERT also referenced a
// nonexistent `updated_at`; `org_members` INSERT referenced a nonexistent `created_at` column
// (its real columns are `invited_at`/`joined_at`). None of this was catchable before because the
// shared fake-D1 stub didn't even implement `.batch()` (which /register uses) — every existing
// test in the whole suite avoided exercising batch()-based code entirely. Fixed both the stub
// (real .batch() now runs in an actual transaction) and the three column-name bugs themselves.

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

const USERS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0001_users.sql"), "utf8");
const ORGS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0002_orgs.sql"), "utf8");
const BILLING_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0004_billing.sql"), "utf8");
const TOKEN_VERSION_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0030_token_version.sql"), "utf8");
const RESET_TOKENS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0057_builder_password_reset_tokens.sql"), "utf8");
const RESET_TOKEN_EXPIRY_INDEX_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0123_builder_reset_token_expiry_index.sql"), "utf8");
const RESET_EMAIL_OUTBOX_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0245_builder_password_reset_email_outbox.sql"), "utf8");
const TOTP_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0347_builder_totp.sql"), "utf8"); // D01.W7

function makeEnv() {
  const fakeDb = createFakeD1([USERS_MIGRATION, ORGS_MIGRATION, BILLING_MIGRATION, TOKEN_VERSION_MIGRATION, RESET_TOKENS_MIGRATION, RESET_TOKEN_EXPIRY_INDEX_MIGRATION, RESET_EMAIL_OUTBOX_MIGRATION, TOTP_MIGRATION]);
  const notifyCalls: Array<{ to: string; subject: string; body: string; notification_id?: string; tenantId: string | null }> = [];
  return {
    ENVIRONMENT: "test",
    JWT_SECRET: "test-jwt-secret",
    JWT_EXPIRY_SECONDS: "900",
    PLATFORM_SECRET: "test-platform-secret",
    PLATFORM_DB: fakeDb,
    NOTIFICATIONS_WORKER: {
      fetch: async (req: Request) => {
        const body = await req.json() as { to: string; subject: string; body: string; notification_id?: string };
        notifyCalls.push({ ...body, tenantId: req.headers.get("x-naelao-tenant-id") });
        return new Response(JSON.stringify({ delivered: true, provider_receipt_id: "receipt_builder_reset_1" }), { status: 200 });
      },
    },
    __notifyCalls: notifyCalls,
    __db: fakeDb,
  };
}

function req(path: string, body: unknown, method = "POST"): Request {
  return new Request(`https://auth.naelao.com${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /register — builder signup", () => {
  it("registers a Naelao-managed AgentPort organization and principal as part of signup", async () => {
    const env = makeEnv();
    const requests: Request[] = [];
    (env as unknown as { AGENTPORT_WORKER: Fetcher }).AGENTPORT_WORKER = {
      fetch: async (request: Request) => { requests.push(request); return Response.json({ accountModel: "naelao_managed" }, { status: 201 }); },
    } as Fetcher;
    const res = await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222", org_name: "Acme" }), env as never, execCtx);
    expect(res.status).toBe(202);
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe("/internal/agentport/principals");
    expect(requests[0]!.headers.get("x-agentport-actor-role")).toBe("client_system");
    expect(await requests[0]!.json()).toMatchObject({ organizationName: "Acme", externalId: expect.any(String) });
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users").first()).toMatchObject({ count: 1 });
  });

  it("keeps existing and new signup responses equal when AgentPort is unavailable", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "existing@acme.com", password: "hunter2222" }), env as never, execCtx);
    (env as unknown as { AGENTPORT_WORKER: Fetcher }).AGENTPORT_WORKER = { fetch: async () => new Response(null, { status: 503 }) } as Fetcher;
    const existing = await authWorker.fetch(req("/register", { email: "existing@acme.com", password: "hunter2222" }), env as never, execCtx);
    const fresh = await authWorker.fetch(req("/register", { email: "fresh@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(existing.status).toBe(202);
    expect(fresh.status).toBe(202);
    expect(await existing.json()).toEqual(await fresh.json());
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users").first()).toMatchObject({ count: 1 });
  });

  it("creates a real account against the ACTUAL migration schema (regression: this used to fail with 'no such column')", async () => {
    const env = makeEnv();
    const res = await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, message: "If registration can proceed, check your email for next steps." });
    const user = await env.__db.prepare("SELECT id, email FROM users LIMIT 1").first<{ id: string; email: string }>();
    expect(user?.email).toBe("jane@acme.com");
  });

  it("uses the configured token lifetime for login JWTs without issuing one from registration", async () => {
    const env = makeEnv();
    const registered = await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(registered.status).toBe(202);
    expect(await registered.json()).not.toHaveProperty("data.token");

    const login = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const loginBody = await login.json() as { data: { token: string } };
    const loginClaims = await verifyJwt(loginBody.data.token, env.JWT_SECRET);
    expect(loginClaims.exp - loginClaims.iat).toBe(900);
  });

  it("sets the org's owner_id to the new user (was previously omitted, which violates a NOT NULL constraint against the real schema)", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const org = await env.__db.prepare("SELECT owner_id FROM orgs LIMIT 1").first<{ owner_id: string }>();
    const user = await env.__db.prepare("SELECT id FROM users LIMIT 1").first<{ id: string }>();
    expect(org?.owner_id).toBe(user?.id);
  });

  it("registers the creator as an org_members row with joined_at set (not the nonexistent created_at column)", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const member = await env.__db.prepare("SELECT role, joined_at FROM org_members LIMIT 1").first<{ role: string; joined_at: string | null }>();
    expect(member?.role).toBe("owner");
    expect(member?.joined_at).toBeTruthy();
  });

  it("returns the neutral accepted response for an existing email without creating another account", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const res = await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, message: "If registration can proceed, check your email for next steps." });
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users").first()).toMatchObject({ count: 1 });
  });

  it("rejects a short password", async () => {
    const env = makeEnv();
    const res = await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "short" }), env as never, execCtx);
    expect(res.status).toBe(400);
  });

  it("rejects passwords over the byte ceiling before password hashing or storage", async () => {
    const env = makeEnv();
    const response = await authWorker.fetch(req("/register", { email: "large@acme.com", password: "x".repeat(1025) }), env as never, execCtx);
    expect(response.status).toBe(400);
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users").first<{ count: number }>()).toEqual({ count: 0 });
  });

  it("rejects malformed and oversized JSON before touching D1", async () => {
    const env = makeEnv();
    const malformed = await authWorker.fetch(new Request("https://auth.naelao.com/register", { method: "POST", headers: { "content-type": "application/json" }, body: "null" }), env as never, execCtx);
    const oversized = await authWorker.fetch(req("/register", { email: "large@acme.com", password: "hunter2222", org_name: "x".repeat(17_000) }), env as never, execCtx);
    expect(malformed.status).toBe(400);
    expect(oversized.status).toBe(413);
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users").first<{ count: number }>()).toEqual({ count: 0 });
  });

  it("normalizes email casing at registration so sign-in and recovery agree", async () => {
    const env = makeEnv();
    const response = await authWorker.fetch(req("/register", { email: "Jane@Acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(response.status).toBe(202);
    const stored = await env.__db.prepare("SELECT email FROM users LIMIT 1").first<{ email: string }>();
    expect(stored?.email).toBe("jane@acme.com");
    const login = await authWorker.fetch(req("/login", { email: "JANE@ACME.COM", password: "hunter2222" }), env as never, execCtx);
    expect(login.status).toBe(200);
  });

  it("returns the same neutral response for a duplicate differing only by email casing", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const duplicate = await authWorker.fetch(req("/register", { email: "JANE@ACME.COM", password: "hunter2222" }), env as never, execCtx);
    expect(duplicate.status).toBe(202);
    expect(await duplicate.json()).toEqual({ ok: true, message: "If registration can proceed, check your email for next steps." });
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users").first<{ count: number }>()).toEqual({ count: 1 });
  });

  it("keeps ten concurrent duplicate registrations neutral and creates one account", async () => {
    const env = makeEnv();
    const responses = await Promise.all(Array.from({ length: 10 }, () =>
      authWorker.fetch(req("/register", { email: "race@example.invalid", password: "synthetic race password" }), env as never, execCtx)));
    expect(responses.map((response) => response.status)).toEqual(Array(10).fill(202));
    for (const response of responses) {
      expect(await response.json()).toEqual({ ok: true, message: "If registration can proceed, check your email for next steps." });
    }
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM users WHERE email='race@example.invalid'").first()).toEqual({ count: 1 });
  });

  it("strips bidi control characters from the persisted and AgentPort organization name", async () => {
    const env = makeEnv();
    const requests: Request[] = [];
    (env as unknown as { AGENTPORT_WORKER: Fetcher }).AGENTPORT_WORKER = {
      fetch: async (request: Request) => { requests.push(request); return Response.json({ accountModel: "platform_managed" }, { status: 201 }); },
    } as Fetcher;
    const response = await authWorker.fetch(req("/register", { email: "evil@example.invalid", password: "synthetic password", org_name: "\u202Eevil\u2066 name\u2069" }), env as never, execCtx);
    expect(response.status).toBe(202);
    const org = await env.__db.prepare("SELECT name FROM orgs LIMIT 1").first<{ name: string }>();
    expect(org?.name).toBe("evil name");
    expect(await requests[0]!.json()).toMatchObject({ organizationName: "evil name" });
  });
});

describe("POST /login — builder sign-in", () => {
  async function registerAndLogin(env: ReturnType<typeof makeEnv>, email: string, password: string) {
    await authWorker.fetch(req("/register", { email, password }), env as never, execCtx);
    return authWorker.fetch(req("/login", { email, password }), env as never, execCtx);
  }

  it("logs in with the correct password", async () => {
    const env = makeEnv();
    const res = await registerAndLogin(env, "jane@acme.com", "hunter2222");
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { token: string; user: { email: string } } };
    expect(body.data.user.email).toBe("jane@acme.com");
  });

  it("lets a lapsed builder (no active subscription) log in with billing_state inactive in the body and token (D01.M1.2-1)", async () => {
    const env = makeEnv();
    await registerAndLogin(env, "lapsed@acme.com", "hunter2222");
    await env.__db.prepare("DELETE FROM subscriptions WHERE org_id IN (SELECT org_id FROM users WHERE lower(email) = ?)")
      .bind("lapsed@acme.com").run();
    const res = await authWorker.fetch(req("/login", { email: "lapsed@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { token: string; user: { billing_state?: string } } };
    expect(body.data.user.billing_state).toBe("inactive");
    const claims = await verifyJwt(body.data.token, env.JWT_SECRET);
    expect(claims).toHaveProperty("billing_state", "inactive");
  });

  it("rejects a wrong password", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const res = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "wrong-password" }), env as never, execCtx);
    expect(res.status).toBe(401);
  });

  it("rejects a nonexistent email", async () => {
    const env = makeEnv();
    const res = await authWorker.fetch(req("/login", { email: "nobody@acme.com", password: "whatever1" }), env as never, execCtx);
    expect(res.status).toBe(401);
  });

  it("does not reveal whether an email belongs to an inactive account", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "inactive@acme.com", password: "hunter2222" }), env as never, execCtx);
    await env.__db.prepare("UPDATE users SET status = 'suspended' WHERE email = ?").bind("inactive@acme.com").run();
    await env.__db.prepare("UPDATE users SET password_hash = ? WHERE email = ?")
      .bind(JSON.stringify({ hash: "0".repeat(64), salt: "0".repeat(64), iterations: 1 }), "inactive@acme.com").run();

    const deriveBits = vi.spyOn(crypto.subtle, "deriveBits");
    const inactive = await authWorker.fetch(req("/login", { email: "inactive@acme.com", password: "wrong-password" }), env as never, execCtx);
    expect(deriveBits.mock.calls[0]?.[0]).toMatchObject({ iterations: 100_000 });
    const unknown = await authWorker.fetch(req("/login", { email: "unknown@acme.com", password: "wrong-password" }), env as never, execCtx);
    expect(deriveBits.mock.calls[1]?.[0]).toMatchObject({ iterations: 100_000 });
    deriveBits.mockRestore();
    expect(inactive.status).toBe(401);
    const inactiveError = await inactive.json() as { error_code: string; message: string };
    const unknownError = await unknown.json() as { error_code: string; message: string };
    expect(inactiveError).toMatchObject({ error_code: "unauthorized", message: "Invalid email or password" });
    expect(unknownError).toMatchObject({ error_code: inactiveError.error_code, message: inactiveError.message });
  });

  it("rejects oversized login passwords before querying the database", async () => {
    const env = makeEnv();
    const response = await authWorker.fetch(req("/login", { email: "x@example.com", password: "x".repeat(1025) }), env as never, execCtx);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: "password exceeds the 1 KiB limit" });
  });

  it("treats malformed stored password hashes as invalid credentials instead of throwing", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "bad-hash@acme.com", password: "hunter2222" }), env as never, execCtx);
    await env.__db.prepare("UPDATE users SET password_hash = ? WHERE email = ?").bind('{"hash":"x","salt":"x","iterations":999999999999}', "bad-hash@acme.com").run();
    const response = await authWorker.fetch(req("/login", { email: "bad-hash@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(response.status).toBe(401);
  });
});

describe("password reset (launch-readiness audit follow-up: builders had no account-recovery path at all)", () => {
  function extractResetToken(calls: Array<{ body: string }>): string {
    const match = /Reset token: (\S+)/.exec(calls[calls.length - 1]!.body);
    if (!match) throw new Error("no reset token found in notify body");
    return match[1]!;
  }

  it("installs the indexed expiry path used by the daily token-retention sweep", async () => {
    const env = makeEnv();
    const index = await env.__db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_builder_password_reset_tokens_expiry'"
    ).first<{ name: string }>();
    expect(index?.name).toBe("idx_builder_password_reset_tokens_expiry");
    const plan = await env.__db.prepare(
      "EXPLAIN QUERY PLAN SELECT rowid FROM builder_password_reset_tokens WHERE julianday(expires_at) < julianday('now') LIMIT 1000"
    ).all<{ detail: string }>();
    expect(plan.results.some((row) => row.detail.includes("idx_builder_password_reset_tokens_expiry"))).toBe(true);
    await expect(env.__db.prepare(
      "SELECT rowid FROM builder_password_reset_tokens INDEXED BY idx_builder_password_reset_tokens_expiry WHERE julianday(expires_at) < julianday('now') LIMIT 0"
    ).all()).resolves.toMatchObject({ results: [] });
  });

  it("sweeps expired token rows while preserving a live reset token", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const user = await env.__db.prepare("SELECT id FROM users WHERE email = 'jane@acme.com'").first<{ id: string }>();
    await env.__db.prepare(
      "INSERT INTO builder_password_reset_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
    ).bind("expired", user?.id, "expired-hash", "2000-01-01T00:00:00.000Z").run();
    await env.__db.prepare(
      "INSERT INTO builder_password_reset_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
    ).bind("live", user?.id, "live-hash", "2999-01-01T00:00:00.000Z").run();

    await expect(cleanExpiredBuilderPasswordResetTokens(env.__db)).resolves.toBe(1);
    expect(await env.__db.prepare("SELECT id FROM builder_password_reset_tokens ORDER BY id").all()).toMatchObject({
      results: [{ id: "live" }],
    });
  });

  it("issues a token by email and the token resets the password", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);

    const reqRes = await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    expect(reqRes.status).toBe(200);
    const user = await env.__db.prepare("SELECT org_id FROM users WHERE email = 'jane@acme.com'").first<{ org_id: string }>();
    expect(env.__notifyCalls[0]?.tenantId).toBe(user?.org_id);
    const token = extractResetToken(env.__notifyCalls);
    expect(env.__notifyCalls[0]?.notification_id).toMatch(/^builder-password-reset:[a-f0-9-]{36}:1$/);
    expect(env.__notifyCalls[0]?.notification_id).not.toContain(token);
    expect(await env.__db.prepare("SELECT status, provider_receipt_id, encrypted_payload FROM builder_password_reset_email_outbox").first()).toEqual({
      status: "accepted", provider_receipt_id: "receipt_builder_reset_1", encrypted_payload: "",
    });

    const resetRes = await authWorker.fetch(req("/reset-password", { token, new_password: "newpassword1" }), env as never, execCtx);
    expect(resetRes.status).toBe(200);
    expect(await env.__db.prepare("SELECT status, encrypted_payload FROM builder_password_reset_email_outbox").first()).toEqual({
      status: "accepted", encrypted_payload: "",
    });

    // Old password no longer works; new one does.
    const oldLogin = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(oldLogin.status).toBe(401);
    const newLogin = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "newpassword1" }), env as never, execCtx);
    expect(newLogin.status).toBe(200);
  });

  it("keeps legacy mixed-case accounts sign-in and password-recovery compatible", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "legacy@acme.com", password: "hunter2222" }), env as never, execCtx);
    await env.__db.prepare("UPDATE users SET email = 'Legacy@Acme.com' WHERE email = 'legacy@acme.com'").run();
    const login = await authWorker.fetch(req("/login", { email: "Legacy@Acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(login.status).toBe(200);
    const resetRequest = await authWorker.fetch(req("/request-password-reset", { email: "legacy@acme.com" }), env as never, execCtx);
    expect(resetRequest.status).toBe(200);
    expect(env.__notifyCalls[0]?.to).toBe("Legacy@Acme.com");
  });

  it("bumps token_version on reset — invalidating any existing session, not just future logins", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const before = await env.__db.prepare("SELECT token_version FROM users WHERE email = 'jane@acme.com'").first<{ token_version: number }>();

    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);
    await authWorker.fetch(req("/reset-password", { token, new_password: "newpassword1" }), env as never, execCtx);

    const after = await env.__db.prepare("SELECT token_version FROM users WHERE email = 'jane@acme.com'").first<{ token_version: number }>();
    expect(after!.token_version).toBe((before?.token_version ?? 0) + 1);
  });

  it("never reveals whether the email exists — same response either way", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const realRes = await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const fakeRes = await authWorker.fetch(req("/request-password-reset", { email: "nobody@acme.com" }), env as never, execCtx);
    expect(realRes.status).toBe(fakeRes.status);
    expect(await realRes.json()).toEqual(await fakeRes.json());
    // Only the real account actually got an email.
    expect(env.__notifyCalls).toHaveLength(1);
  });

  it("persists an encrypted delivery intent and keeps the reset response constant when Notifications is unavailable", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    env.NOTIFICATIONS_WORKER = undefined as never;

    const response = await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const missing = await authWorker.fetch(req("/request-password-reset", { email: "nobody@acme.com" }), env as never, execCtx);

    expect(response.status).toBe(missing.status);
    expect(await response.json()).toEqual(await missing.json());
    const row = await env.__db.prepare("SELECT encrypted_payload, status, attempt_count FROM builder_password_reset_email_outbox").first<{ encrypted_payload: string; status: string; attempt_count: number }>();
    expect(row).toMatchObject({ status: "pending", attempt_count: 1 });
    expect(row?.encrypted_payload).toMatch(/^v1\./);
    expect(row?.encrypted_payload).not.toContain("jane@acme.com");
    expect(env.__notifyCalls).toHaveLength(0);
  });

  it("retries explicit not-sent outcomes with a new ID and records the accepted provider receipt", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const outcomes = [
      new Response(JSON.stringify({ delivered: false, outcome: "not_sent", reason: "scope_check_unavailable" }), { status: 503 }),
      new Response(JSON.stringify({ delivered: true, outcome: "provider_accepted", provider_receipt_id: "receipt_after_retry" }), { status: 200 }),
    ];
    (env.NOTIFICATIONS_WORKER as Fetcher).fetch = async (request: Request) => {
      const body = await request.json() as { to: string; subject: string; body: string; notification_id?: string };
      env.__notifyCalls.push({ ...body, tenantId: request.headers.get("x-naelao-tenant-id") });
      return outcomes.shift() ?? new Response(null, { status: 500 });
    };

    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const pending = await env.__db.prepare("SELECT status FROM builder_password_reset_email_outbox").first();
    expect(pending).toEqual({ status: "pending" });
    env.__db.db.exec("UPDATE builder_password_reset_email_outbox SET next_attempt_at = datetime('now', '-1 second')");

    await authWorker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now(), type: "scheduled" } as ScheduledController, env as never);

    expect(env.__notifyCalls).toHaveLength(2);
    expect(env.__notifyCalls[0]?.notification_id).not.toBe(env.__notifyCalls[1]?.notification_id);
    expect(await env.__db.prepare("SELECT status, provider_receipt_id FROM builder_password_reset_email_outbox").first()).toEqual({
      status: "accepted", provider_receipt_id: "receipt_after_retry",
    });
  });

  it("reconciles a lost service-binding response with the same stable notification ID", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    let calls = 0;
    (env.NOTIFICATIONS_WORKER as Fetcher).fetch = async (request: Request) => {
      const body = await request.json() as { to: string; subject: string; body: string; notification_id?: string };
      env.__notifyCalls.push({ ...body, tenantId: request.headers.get("x-naelao-tenant-id") });
      calls++;
      if (calls === 1) throw new Error("simulated response loss after request dispatch");
      return new Response(JSON.stringify({ delivered: true, outcome: "provider_accepted", provider_receipt_id: "receipt_lost_response" }), { status: 200 });
    };

    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    env.__db.db.exec("UPDATE builder_password_reset_email_outbox SET next_attempt_at = datetime('now', '-1 second')");
    await authWorker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now(), type: "scheduled" } as ScheduledController, env as never);

    expect(env.__notifyCalls).toHaveLength(2);
    expect(env.__notifyCalls[0]?.notification_id).toBe(env.__notifyCalls[1]?.notification_id);
    expect(await env.__db.prepare("SELECT status, provider_receipt_id FROM builder_password_reset_email_outbox").first()).toEqual({
      status: "accepted", provider_receipt_id: "receipt_lost_response",
    });
  });

  it("reconciles an ambiguous outcome using the same Notification ID and exposes tenant-scoped metadata internally", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    (env.NOTIFICATIONS_WORKER as Fetcher).fetch = async (request: Request) => {
      const body = await request.json() as { to: string; subject: string; body: string; notification_id?: string };
      env.__notifyCalls.push({ ...body, tenantId: request.headers.get("x-naelao-tenant-id") });
      return new Response(JSON.stringify({ delivered: false, outcome: "attempt_ambiguous" }), { status: 502 });
    };
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);

    const firstId = env.__notifyCalls[0]?.notification_id;
    expect(await env.__db.prepare("SELECT status, encrypted_payload, active_notification_id FROM builder_password_reset_email_outbox").first()).toMatchObject({
      status: "pending", encrypted_payload: expect.stringMatching(/^v1\./), active_notification_id: firstId,
    });
    env.__db.db.exec("UPDATE builder_password_reset_email_outbox SET next_attempt_at = datetime('now', '-1 second')");
    await authWorker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now(), type: "scheduled" } as ScheduledController, env as never);
    expect(env.__notifyCalls).toHaveLength(2);
    expect(env.__notifyCalls[1]?.notification_id).toBe(firstId);
    const unauthenticated = await authWorker.fetch(new Request("https://auth.naelao.com/internal/builder-password-reset-email-operations"), env as never, execCtx);
    expect(unauthenticated.status).toBe(403);
    const user = await env.__db.prepare("SELECT org_id FROM users WHERE email = 'jane@acme.com'").first<{ org_id: string }>();
    if (!user) throw new Error("registered builder should exist");
    const tenantId = user.org_id;
    const token = await mintInternalToken(env.PLATFORM_SECRET, tenantId);
    const rows = await authWorker.fetch(new Request("https://auth.naelao.com/internal/builder-password-reset-email-operations", {
      headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": token },
    }), env as never, execCtx);
    expect(rows.status).toBe(200);
    const diagnostics = await rows.json() as { operations: Array<Record<string, unknown>> };
    expect(diagnostics.operations[0]).toMatchObject({ status: "pending", attempt_count: 2 });
    expect(JSON.stringify(diagnostics)).not.toContain("jane@acme.com");
  });

  it("a token can only be used once", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);

    const first = await authWorker.fetch(req("/reset-password", { token, new_password: "newpassword1" }), env as never, execCtx);
    expect(first.status).toBe(200);
    const second = await authWorker.fetch(req("/reset-password", { token, new_password: "anotherpass1" }), env as never, execCtx);
    expect(second.status).toBe(400);
  });

  it("a new reset request invalidates the previously emailed link", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const firstToken = extractResetToken(env.__notifyCalls);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const secondToken = extractResetToken(env.__notifyCalls);

    expect((await authWorker.fetch(req("/reset-password", { token: firstToken, new_password: "anotherpass1" }), env as never, execCtx)).status).toBe(400);
    expect((await authWorker.fetch(req("/reset-password", { token: secondToken, new_password: "anotherpass1" }), env as never, execCtx)).status).toBe(200);
    expect(await env.__db.prepare("SELECT status, encrypted_payload FROM builder_password_reset_email_outbox ORDER BY rowid").all()).toMatchObject({
      results: [{ status: "accepted", encrypted_payload: "" }, { status: "accepted", encrypted_payload: "" }],
    });
  });

  it("cancels and scrubs an undelivered reset email when a newer reset token replaces it", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    env.NOTIFICATIONS_WORKER = undefined as never;
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);

    expect(await env.__db.prepare("SELECT status, encrypted_payload FROM builder_password_reset_email_outbox ORDER BY rowid").all()).toMatchObject({
      results: [
        { status: "cancelled", encrypted_payload: "" },
        { status: "pending", encrypted_payload: expect.stringMatching(/^v1\./) },
      ],
    });
    expect(await env.__db.prepare("SELECT COUNT(*) AS count FROM builder_password_reset_tokens WHERE used_at IS NULL").first()).toEqual({ count: 1 });
  });

  it("a successful reset invalidates any other outstanding reset token for that user", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);
    const otherToken = crypto.randomUUID() + crypto.randomUUID();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(otherToken));
    const tokenHash = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const user = await env.__db.prepare("SELECT id FROM users WHERE email = 'jane@acme.com'").first<{ id: string }>();
    await env.__db.prepare(
      "INSERT INTO builder_password_reset_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
    ).bind("other-token", user?.id, tokenHash, new Date(Date.now() + 60_000).toISOString()).run();

    expect((await authWorker.fetch(req("/reset-password", { token, new_password: "anotherpass1" }), env as never, execCtx)).status).toBe(200);
    expect((await authWorker.fetch(req("/reset-password", { token: otherToken, new_password: "thirdpassword1" }), env as never, execCtx)).status).toBe(400);
  });

  it("allows only one concurrent reset request to claim and apply a reset token", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);

    // D1 serializes batches. Both requests can pass the initial read and perform PBKDF2 before
    // either batch starts, so queue the actual SQLite transactions as the deployed service does.
    const database = env.__db;
    const realBatch = database.batch.bind(database);
    let pending = Promise.resolve();
    database.batch = (statements) => {
      const result = pending.then(() => realBatch(statements));
      pending = result.then(() => undefined, () => undefined);
      return result;
    };

    const [first, second] = await Promise.all([
      authWorker.fetch(req("/reset-password", { token, new_password: "newpassword1" }), env as never, execCtx),
      authWorker.fetch(req("/reset-password", { token, new_password: "anotherpass1" }), env as never, execCtx),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 400]);
    const version = await database.prepare("SELECT token_version FROM users WHERE email = 'jane@acme.com'").first<{ token_version: number }>();
    expect(version?.token_version).toBe(1);
  });

  it("rejects a garbage token", async () => {
    const env = makeEnv();
    const res = await authWorker.fetch(req("/reset-password", { token: "not-a-real-token", new_password: "newpassword1" }), env as never, execCtx);
    expect(res.status).toBe(400);
  });

  it("rejects a genuinely expired reset token without changing the password", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);
    await env.__db.prepare("UPDATE builder_password_reset_tokens SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    const reset = await authWorker.fetch(req("/reset-password", { token, new_password: "anotherpass1" }), env as never, execCtx);
    expect(reset.status).toBe(400);
    const login = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(login.status).toBe(200);
  });

  it("fails closed when a stored reset token has a malformed expiry timestamp", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);
    await env.__db.prepare("UPDATE builder_password_reset_tokens SET expires_at = 'not-a-date'").run();
    const reset = await authWorker.fetch(req("/reset-password", { token, new_password: "anotherpass1" }), env as never, execCtx);
    expect(reset.status).toBe(400);
    const login = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    expect(login.status).toBe(200);
  });

  it("rejects a short new_password", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);
    const res = await authWorker.fetch(req("/reset-password", { token, new_password: "short" }), env as never, execCtx);
    expect(res.status).toBe(400);
  });

  it("rejects oversized reset passwords and tokens", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), env as never, execCtx);
    const token = extractResetToken(env.__notifyCalls);
    const largePassword = await authWorker.fetch(req("/reset-password", { token, new_password: "x".repeat(1025) }), env as never, execCtx);
    const largeToken = await authWorker.fetch(req("/reset-password", { token: "x".repeat(129), new_password: "newpassword1" }), env as never, execCtx);
    expect(largePassword.status).toBe(400);
    expect(largeToken.status).toBe(400);
  });

  it("includes a clickable reset link when BUILDER_DASHBOARD_URL is configured, and falls back to token-only text otherwise", async () => {
    const envWithUrl = { ...makeEnv(), BUILDER_DASHBOARD_URL: "https://app.naelao.com" };
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), envWithUrl as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), envWithUrl as never, execCtx);
    expect(envWithUrl.__notifyCalls[0]!.body).toContain("https://app.naelao.com/reset-password#token=");
    expect(envWithUrl.__notifyCalls[0]!.body).not.toContain("reset-password?token=");

    const envNoUrl = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), envNoUrl as never, execCtx);
    await authWorker.fetch(req("/request-password-reset", { email: "jane@acme.com" }), envNoUrl as never, execCtx);
    expect(envNoUrl.__notifyCalls[0]!.body).not.toContain("http");
    expect(envNoUrl.__notifyCalls[0]!.body).toContain("Reset token:");
  });
});

describe("token revocation verification", () => {
  it("rejects a still-unexpired JWT after /revoke increments its token version", async () => {
    const env = makeEnv();
    await authWorker.fetch(req("/register", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const login = await authWorker.fetch(req("/login", { email: "jane@acme.com", password: "hunter2222" }), env as never, execCtx);
    const { data } = await login.json() as { data: { token: string } };
    const authRequest = (path: string) => new Request(`https://auth.naelao.com${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${data.token}` },
    });

    expect((await authWorker.fetch(authRequest("/verify"), env as never, execCtx)).status).toBe(200);
    expect((await authWorker.fetch(authRequest("/revoke"), env as never, execCtx)).status).toBe(200);
    expect((await authWorker.fetch(authRequest("/verify"), env as never, execCtx)).status).toBe(401);
    expect((await authWorker.fetch(authRequest("/revoke"), env as never, execCtx)).status).toBe(401);
    const version = await env.__db.prepare("SELECT token_version FROM users WHERE email = ?1")
      .bind("jane@acme.com").first<{ token_version: number }>();
    expect(version?.token_version).toBe(1);
  });
});
