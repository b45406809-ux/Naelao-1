import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hashPassword, signJwt } from "@naelao/auth";
import authWorker from "../../workers/auth/src/index.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { hashBackupCode, totpAt } from "../../workers/auth/src/totp.js";
import { openTotpSecret } from "../../workers/auth/src/totp-box.js";

// D01.W7 routes: enrollment, confirm with backup codes, login step-up, backup-code recovery, lockout.
// The fake D1 loads the real builder migrations plus infra/migrations/0347_builder_totp.sql.

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const MIG = (name: string) => readFileSync(join(__dirname, "../../infra/migrations", name), "utf8");
const TOTP_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0347_builder_totp.sql"), "utf8");
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
const PASSWORD = "builder-password-42";

function makeEnv(db: ReturnType<typeof createFakeD1>) {
  return {
    ENVIRONMENT: "test",
    JWT_SECRET: "test-jwt-secret",
    JWT_EXPIRY_SECONDS: "900",
    PLATFORM_SECRET: "test-platform-secret",
    PLATFORM_DB: db,
  };
}

async function post(env: unknown, path: string, body: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return (authWorker as unknown as { fetch: (r: Request, e: unknown, c: ExecutionContext) => Promise<Response> })
    .fetch(new Request(`https://auth.naelao.test${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env, execCtx);
}

async function seedBuilder(db: ReturnType<typeof createFakeD1>): Promise<void> {
  const hash = JSON.stringify(await hashPassword(PASSWORD));
  await db.prepare("INSERT INTO orgs (id, name, owner_id) VALUES ('org-1', 'Test Org', 'user-1')").run();
  await db.prepare("INSERT INTO users (id, email, password_hash, org_id, status) VALUES ('user-1', 'builder@example.com', ?1, 'org-1', 'active')").bind(hash).run();
  await db.prepare("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('org-1', 'user-1', 'owner', datetime('now'))").run();
}

async function sessionToken(env: { JWT_SECRET: string }, tv = 0): Promise<string> {
  return signJwt({ sub: "user-1", tid: "org-1", email: "builder@example.com", role: "owner", scopes: ["api:access"], tv }, env.JWT_SECRET, 900);
}

describe("builder TOTP 2FA routes (D01.W7)", () => {
  let db: ReturnType<typeof createFakeD1>;
  let env: ReturnType<typeof makeEnv>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    db = createFakeD1([
      MIG("0001_users.sql"),
      MIG("0002_orgs.sql"),
      MIG("0004_billing.sql"),
      MIG("0030_token_version.sql"),
      TOTP_MIGRATION,
    ]);
    env = makeEnv(db);
    await seedBuilder(db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function enroll(): Promise<string> {
    const res = await post(env, "/2fa/enroll", {}, await sessionToken(env));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data?: unknown; secret: string; otpauth_uri: string };
    expect(body.otpauth_uri).toContain("issuer=Naelao");
    return body.secret;
  }

  it("requires a current session to enroll", async () => {
    expect((await post(env, "/2fa/enroll", {})).status).toBe(401);
  });

  it("stores the enrolment secret sealed, never in plain text, and leaves 2FA off until confirmed", async () => {
    const secret = await enroll();
    const row = await db.prepare("SELECT totp_secret_enc, totp_enabled FROM users WHERE id = 'user-1'").first<{ totp_secret_enc: string; totp_enabled: number }>();
    expect(row?.totp_enabled).toBe(0);
    expect(row?.totp_secret_enc).not.toContain(secret);
    expect(await openTotpSecret(row!.totp_secret_enc, "user-1", env.PLATFORM_SECRET)).toBe(secret);
  });

  it("rejects a wrong confirmation code and issues no backup codes", async () => {
    await enroll();
    const res = await post(env, "/2fa/confirm", { code: "000000" }, await sessionToken(env));
    expect(res.status).toBe(400);
    const count = await db.prepare("SELECT COUNT(*) AS n FROM user_backup_codes").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("confirms with a correct code, returns ten backup codes once, and stores only their hashes", async () => {
    const secret = await enroll();
    const code = await totpAt(secret, T0);
    const res = await post(env, "/2fa/confirm", { code }, await sessionToken(env));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data?: { backup_codes?: string[] }; backup_codes?: string[] };
    const codes = body.backup_codes ?? body.data?.backup_codes ?? [];
    expect(codes).toHaveLength(10);
    const stored = await db.prepare("SELECT code_hash FROM user_backup_codes").all<{ code_hash: string }>();
    expect(stored.results.map((r) => r.code_hash)).toContain(await hashBackupCode(codes[0]!));
    expect(stored.results.map((r) => r.code_hash)).not.toContain(codes[0]);
  });

  async function enabledSecret(): Promise<{ secret: string; backupCodes: string[] }> {
    const secret = await enroll();
    const res = await post(env, "/2fa/confirm", { code: await totpAt(secret, T0) }, await sessionToken(env));
    const body = (await res.json()) as { data?: { backup_codes?: string[] }; backup_codes?: string[] };
    return { secret, backupCodes: body.backup_codes ?? body.data?.backup_codes ?? [] };
  }

  it("answers password login with a challenge, not a session, once 2FA is on", async () => {
    await enabledSecret();
    const res = await post(env, "/login", { email: "builder@example.com", password: PASSWORD });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { two_factor_required?: boolean; challenge?: string; data?: { token?: string } };
    expect(body.two_factor_required).toBe(true);
    expect(body.challenge).toBeTruthy();
    expect(body.data?.token).toBeUndefined();
  });

  it("completes sign-in with a valid TOTP code and refuses the same code again (replay)", async () => {
    const { secret } = await enabledSecret();
    vi.setSystemTime(T0 + 90_000);
    const challenge = ((await (await post(env, "/login", { email: "builder@example.com", password: PASSWORD })).json()) as { challenge: string }).challenge;
    const code = await totpAt(secret, T0 + 90_000);
    const ok = await post(env, "/login/2fa", { challenge, code });
    expect(ok.status).toBe(200);
    const replay = await post(env, "/login/2fa", { challenge, code });
    expect(replay.status).toBe(401);
  });

  it("accepts a backup code once in place of a TOTP code, then refuses it", async () => {
    const { backupCodes } = await enabledSecret();
    const challenge = ((await (await post(env, "/login", { email: "builder@example.com", password: PASSWORD })).json()) as { challenge: string }).challenge;
    const first = await post(env, "/login/2fa", { challenge, backup_code: backupCodes[3] });
    expect(first.status).toBe(200);
    const second = await post(env, "/login/2fa", { challenge, backup_code: backupCodes[3] });
    expect(second.status).toBe(401);
  });

  it("rejects a forged or expired challenge", async () => {
    await enabledSecret();
    const res = await post(env, "/login/2fa", { challenge: "tc1.e30.AAAA", code: "123456" });
    expect(res.status).toBe(401);
  });

  it("locks the second factor for 15 minutes after five wrong codes, even for the right code", async () => {
    const { secret } = await enabledSecret();
    const challenge = ((await (await post(env, "/login", { email: "builder@example.com", password: PASSWORD })).json()) as { challenge: string }).challenge;
    for (let i = 0; i < 5; i++) {
      expect((await post(env, "/login/2fa", { challenge, code: "000001" })).status).toBe(401);
    }
    const locked = await post(env, "/login/2fa", { challenge, code: await totpAt(secret, T0) });
    expect(locked.status).toBe(429);
    vi.setSystemTime(T0 + 16 * 60_000);
    const fresh = ((await (await post(env, "/login", { email: "builder@example.com", password: PASSWORD })).json()) as { challenge: string }).challenge;
    expect((await post(env, "/login/2fa", { challenge: fresh, code: await totpAt(secret, T0 + 16 * 60_000) })).status).toBe(200);
  });

  it("turns off only with a fresh second factor, then signs in with the password alone", async () => {
    const secret = await enroll();
    const token = await sessionToken(env);
    expect((await post(env, "/2fa/confirm", { code: await totpAt(secret, T0) }, token)).status).toBe(200);
    expect((await post(env, "/2fa/disable", { code: "000000" }, token)).status).toBe(400);
    expect((await post(env, "/2fa/disable", { code: await totpAt(secret, T0) }, token)).status).toBe(400); // that step is spent
    vi.setSystemTime(T0 + 30_000);
    expect((await post(env, "/2fa/disable", { code: await totpAt(secret, T0 + 30_000) })).status).toBe(401);
    expect((await post(env, "/2fa/disable", { code: await totpAt(secret, T0 + 30_000) }, token)).status).toBe(200);
    const login = await post(env, "/login", { email: "builder@example.com", password: PASSWORD });
    expect(await login.json()).not.toHaveProperty("two_factor_required");
    const row = await db.prepare("SELECT COUNT(*) AS n FROM user_backup_codes").first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});
