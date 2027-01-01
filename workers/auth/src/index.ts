import { planLimitCheck } from "@naelao/http";
import { Hono, type Context } from "hono";
import { cors, requestId, errorResponse, badRequest, unauthorized, HttpError, readBoundedRequestText, RequestBodyTooLargeError, mintInternalToken, verifyInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { signJwt, verifyJwt, AuthError, hashPassword as hashPasswordHash, verifyPassword } from "@naelao/auth";
import { dispatchBuilderPasswordResetEmail, dispatchPendingBuilderPasswordResetEmails, enqueueBuilderPasswordResetEmail } from "./builder-password-reset-outbox.js";
import { generateBackupCodes, generateTotpSecret, hashBackupCode, otpauthUri, verifyTotp } from "./totp.js";
import { issueTotpChallenge, openTotpSecret, sealTotpSecret, verifyTotpChallenge } from "./totp-box.js";
import { AUDIT_VIEW_CATEGORIES, buildUnifiedAuditQuery, canViewUnifiedAudit, type AuditViewCategory } from "./audit-view.js";
import { authorizePublicApiKey, canCreatePublicApiKey, generatePublicApiKey, normalizeScopes, type StoredPublicApiKey } from "./public-api-keys.js";
import { isLiveSpaceOwner, PUBLIC_API_KEY_DEFAULT_DAILY_LIMIT, registerSpaceApiKeyRoutes } from "./public-api-key-space-routes.js";
import { STAGING_SEED_HEADER, cleanupStagingBuilderPersonas, isValidRunId, seedStagingBuilderPersonas, stagingSeedAllowed } from "./staging-seed.js";
import { traced, traceHandlers } from "../../../packages/tracing/src/index.js";

export interface AuthEnv {
  ENVIRONMENT: string;
  JWT_SECRET: string;
  JWT_EXPIRY_SECONDS?: string;
  PLATFORM_SECRET: string;
  QA_SEED_ENABLED?: string;
  QA_SEED_SECRET?: string;
  PLATFORM_DB: D1Database;
  NOTIFICATIONS_WORKER?: Fetcher;
  AGENTPORT_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  /** Public base URL of apps/dashboard, used to build a clickable password-reset link. Left
   *  unset rather than guessing a production domain — when unset, the email still carries a raw
   *  token the dashboard's reset page accepts pasted in by hand. */
  BUILDER_DASHBOARD_URL?: string;
  /** D01.W10: staging-only seed token (32+ chars). Unset outside staging. */
  STAGING_SEED_TOKEN?: string;
}

// G-A11: Validate required secrets at startup
function validateEnv(env: AuthEnv): void {
  const required = ["JWT_SECRET", "PLATFORM_SECRET"] as const;
  for (const key of required) {
    if (!env[key]) {
      throw new Error(`Missing required secret: ${key}`);
    }
  }
  if (env.JWT_EXPIRY_SECONDS !== undefined) {
    const seconds = Number(env.JWT_EXPIRY_SECONDS);
    if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86_400) {
      throw new Error("JWT_EXPIRY_SECONDS must be an integer between 60 and 86400");
    }
  }
}

function jwtExpirySeconds(env: AuthEnv): number {
  return env.JWT_EXPIRY_SECONDS === undefined ? 3600 : Number(env.JWT_EXPIRY_SECONDS);
}

// G-B02: builder password records use the shared PBKDF2 hasher (100,000 iterations, the Cloudflare
// Workers WebCrypto cap). Records written before the algorithm tag existed still verify.

const DUMMY_PASSWORD_HASH = JSON.stringify({
  hash: "0".repeat(64),
  salt: "00".repeat(32),
  iterations: 100_000,
});
const MAX_PASSWORD_BYTES = 1024;
const MAX_RESET_TOKEN_BYTES = 128;
const MAX_AUTH_REQUEST_BYTES = 16 * 1024;

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readBoundedRequestText(request, MAX_AUTH_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw new HttpError(413, "payload_too_large", "Request body exceeds the 16 KiB limit");
    throw badRequest("Request body must be valid JSON");
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not_object");
    return value as Record<string, unknown>;
  } catch {
    throw badRequest("Request body must be a JSON object");
  }
}

// D01.W9: the builder PBKDF2 hasher is the shared one in @naelao/auth. Records are stored as JSON.
async function hashPassword(password: string): Promise<string> {
  return JSON.stringify(await hashPasswordHash(password));
}

// Launch-readiness audit follow-up: builders had no account-recovery path at all — a forgotten
// password permanently locked a builder out of their own business. Same hashed/single-use/
// expiring token pattern already used for product end users (password_reset_tokens, migration
// 0054) and business invites, scoped to the platform `users` table instead.
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour, matching the end-user reset flow's window

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

declare module "hono" {
  interface ContextVariableMap {
    requestId: string;
  }
}

const app = new Hono<{ Bindings: AuthEnv }>();

app.use("*", cors(["*"]));
app.use("*", requestId);
app.use("*", async (c, next) => {
  validateEnv(c.env);
  await next();
});

app.get("/health", (c) => c.json({ status: "ok", ok: true, service: "auth", env: c.env.ENVIRONMENT }));

function equalSecret(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

// Staging-only opt-in for the authenticated tenant owner to mark this freshly created org as a
// disposable QA lab. The shared internal token proves tenant scope; the separate QA secret is
// the second gate. No request body can select a different tenant or owner.
app.post("/internal/qa/seed-org", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  const enabled = c.env.ENVIRONMENT === "staging" && c.env.QA_SEED_ENABLED === "true";
  const qaSecret = c.env.QA_SEED_SECRET ?? "";
  if (!enabled || !qaSecret || !tenantId || !userId
    || !await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET)
    || !equalSecret(qaSecret, c.req.header("x-naelao-qa-seed-secret") ?? "")) {
    return c.json({ error_code: "not_found" }, 404);
  }
  const owner = await c.env.PLATFORM_DB.prepare("SELECT id FROM orgs WHERE id=? AND owner_id=? AND status='active'")
    .bind(tenantId, userId).first<{ id: string }>();
  if (!owner) return c.json({ error_code: "not_found" }, 404);
  const result = await c.env.PLATFORM_DB.prepare("UPDATE orgs SET qa_lab=1 WHERE id=? AND owner_id=? AND status='active'")
    .bind(tenantId, userId).run();
  if ((result.meta?.changes ?? 0) < 1) return c.json({ error_code: "not_found" }, 404);
  return c.json({ qa_lab: true });
});

// ── POST /login ───────────────────────────────────────────────────────────────
app.post("/login", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (typeof body.email !== "string" || typeof body.password !== "string" || !body.email.trim() || !body.password) throw badRequest("email and password required");
  const submittedEmail = body.email.trim();
  const normalizedEmail = submittedEmail.toLowerCase();
  if (new TextEncoder().encode(body.password).byteLength > MAX_PASSWORD_BYTES) throw badRequest("password exceeds the 1 KiB limit");

  const db = c.env.PLATFORM_DB;

  const matchingUsers = await db
    .prepare(
      `SELECT u.id, u.email, u.password_hash, u.status, u.org_id,
              u.token_version, u.totp_enabled, m.role, s.plan_tier
       FROM users u
       JOIN org_members m ON m.user_id = u.id AND m.org_id = u.org_id
       LEFT JOIN subscriptions s ON s.id = (
         SELECT active.id FROM subscriptions active
         WHERE active.org_id = u.org_id AND active.status = 'active'
         ORDER BY active.created_at DESC LIMIT 1
       )
       WHERE lower(u.email) = ?1
       ORDER BY CASE WHEN u.email = ?2 THEN 0 ELSE 1 END LIMIT 2`
    )
    .bind(normalizedEmail, submittedEmail)
    .all<{
      id: string;
      email: string;
      password_hash: string;
      status: string;
      org_id: string;
      token_version: number;
      totp_enabled: number;
      role: string;
      plan_tier: string | null;
    }>();
  const user = matchingUsers.results.find((candidate) => candidate.email === submittedEmail)
    ?? (matchingUsers.results.length === 1 ? matchingUsers.results[0] : undefined);

  // Keep unknown, inactive, and wrong-password paths at the same expensive verification and
  // response shape so login cannot be used to enumerate account status by text or timing.
  // Inactive and unknown accounts both take the same dummy-hash path. Stored hashes can have
  // different iteration counts (including legacy or damaged rows), so verifying an inactive
  // account's hash would otherwise make status observable through request timing.
  const passwordHash = user?.status === "active" ? user.password_hash : DUMMY_PASSWORD_HASH;
  const passwordMatch = await verifyPassword(body.password, passwordHash);
  if (!user || user.status !== "active" || !passwordMatch) throw unauthorized("Invalid email or password");

  // D01.W7: with 2FA on, the password proves only the first factor. A short challenge (not a session)
  // is returned; POST /login/2fa completes sign-in.
  if (user.totp_enabled === 1) {
    const challenge = await issueTotpChallenge(user.id, c.env.JWT_SECRET, Date.now());
    return c.json({ two_factor_required: true, challenge, request_id: c.get("requestId") }, 200);
  }

  // Update last_login_at
  await db
    .prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?1`)
    .bind(user.id)
    .run();

  const token = await signJwt(
    {
      sub: user.id,
      tid: user.org_id,
      email: user.email,
      role: user.role as "owner" | "admin" | "editor" | "viewer",
      scopes: ["api:access"],
      // G-AD02: Embed token version so router can verify against D1 on each request
      tv: user.token_version ?? 0,
      ...(user.plan_tier === null ? { billing_state: "inactive" as const } : {}),
    },
    c.env.JWT_SECRET,
    jwtExpirySeconds(c.env)
  );

  return c.json(
    {
      data: {
        token,
        user: { id: user.id, email: user.email, role: user.role, plan_tier: user.plan_tier,
          ...(user.plan_tier === null ? { billing_state: "inactive" as const } : {}) },
      },
      request_id: c.get("requestId"),
    },
    200
  );
});

// ── D01.W7 builder TOTP 2FA: enrolment, confirmation, step-up sign-in and backup codes ───────
const TOTP_LOCK_THRESHOLD = 5;
const TOTP_LOCK_MS = 15 * 60 * 1000;

// Bearer session check used by the self-service 2FA routes; same revocation rule as /verify.
async function requireCurrentSession(c: Context<{ Bindings: AuthEnv }>) {
  const authHeader = c.req.header("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) throw unauthorized("Missing Authorization header");
  let claims;
  try {
    claims = await verifyJwt(authHeader.slice(7), c.env.JWT_SECRET);
  } catch (err) {
    if (err instanceof AuthError) throw unauthorized(err.message);
    throw err;
  }
  const row = await c.env.PLATFORM_DB.prepare("SELECT token_version, status FROM users WHERE id = ?1")
    .bind(claims.sub).first<{ token_version: number; status: string }>();
  if (!row || row.status !== "active" || (claims.tv ?? 0) !== row.token_version) throw unauthorized("JWT has been revoked");
  return claims;
}

app.post("/2fa/enroll", async (c) => {
  const claims = await requireCurrentSession(c);
  const db = c.env.PLATFORM_DB;
  const row = await db.prepare("SELECT totp_enabled FROM users WHERE id = ?1").bind(claims.sub).first<{ totp_enabled: number }>();
  if (row?.totp_enabled === 1) return c.json({ error_code: "already_enabled", message: "Two-factor sign-in is already on." }, 409);
  const secret = generateTotpSecret();
  const sealed = await sealTotpSecret(secret, claims.sub, c.env.PLATFORM_SECRET);
  await db.prepare("UPDATE users SET totp_secret_enc = ?1, totp_last_step = NULL, totp_failed_attempts = 0, totp_locked_until_ms = NULL WHERE id = ?2 AND totp_enabled = 0")
    .bind(sealed, claims.sub).run();
  return c.json({ secret, otpauth_uri: otpauthUri({ secret, accountLabel: claims.email }), request_id: c.get("requestId") }, 200);
});

app.post("/2fa/confirm", async (c) => {
  const claims = await requireCurrentSession(c);
  const body = await readJsonObject(c.req.raw);
  if (typeof body.code !== "string") throw badRequest("code required");
  const db = c.env.PLATFORM_DB;
  const row = await db.prepare("SELECT totp_secret_enc, totp_enabled FROM users WHERE id = ?1")
    .bind(claims.sub).first<{ totp_secret_enc: string | null; totp_enabled: number }>();
  if (row?.totp_enabled === 1) return c.json({ error_code: "already_enabled", message: "Two-factor sign-in is already on." }, 409);
  if (!row?.totp_secret_enc) return c.json({ error_code: "not_enrolled", message: "Start two-factor setup first." }, 400);
  const secret = await openTotpSecret(row.totp_secret_enc, claims.sub, c.env.PLATFORM_SECRET);
  const now = Date.now();
  const result = await verifyTotp(secret, body.code, now);
  if (!result.ok) return c.json({ error_code: "invalid_code", message: "That code is not valid. Check the time on your device and try again." }, 400);
  const backupCodes = generateBackupCodes();
  const hashes = await Promise.all(backupCodes.map((code) => hashBackupCode(code)));
  await db.batch([
    db.prepare("DELETE FROM user_backup_codes WHERE user_id = ?1").bind(claims.sub),
    ...hashes.map((hash) => db.prepare("INSERT INTO user_backup_codes (user_id, code_hash) VALUES (?1, ?2)").bind(claims.sub, hash)),
    db.prepare("UPDATE users SET totp_enabled = 1, totp_last_step = ?1 WHERE id = ?2 AND totp_enabled = 0").bind(result.step, claims.sub),
  ]);
  // Backup codes are shown once; only their hashes are stored.
  return c.json({ enabled: true, backup_codes: backupCodes, request_id: c.get("requestId") }, 200);
});

interface SecondFactorUser { id: string; totp_secret_enc: string; totp_last_step: number | null; totp_failed_attempts: number }

/** Accepts one authenticator or backup code, once. A wrong code counts towards the 15 minute lock. */
async function spendSecondFactor(env: AuthEnv, user: SecondFactorUser, factor: { code: string } | { backupCode: string }, now: number): Promise<boolean> {
  const db = env.PLATFORM_DB;
  let accepted = false;
  if ("code" in factor) {
    const secret = await openTotpSecret(user.totp_secret_enc, user.id, env.PLATFORM_SECRET);
    const result = await verifyTotp(secret, factor.code, now, user.totp_last_step ?? undefined);
    if (result.ok) {
      // Conditional update makes acceptance atomic: a concurrent use of the same step loses.
      const claimed = await db.prepare("UPDATE users SET totp_last_step = ?1 WHERE id = ?2 AND (totp_last_step IS NULL OR totp_last_step < ?1)")
        .bind(result.step, user.id).run();
      accepted = (claimed.meta.changes ?? 0) > 0;
    }
  } else {
    const hash = await hashBackupCode(factor.backupCode);
    const used = await db.prepare("UPDATE user_backup_codes SET used_at = datetime('now') WHERE user_id = ?1 AND code_hash = ?2 AND used_at IS NULL")
      .bind(user.id, hash).run();
    accepted = (used.meta.changes ?? 0) > 0;
  }
  if (!accepted) {
    const failures = user.totp_failed_attempts + 1;
    const locking = failures >= TOTP_LOCK_THRESHOLD;
    await db.prepare("UPDATE users SET totp_failed_attempts = ?1, totp_locked_until_ms = ?2 WHERE id = ?3")
      .bind(locking ? 0 : failures, locking ? now + TOTP_LOCK_MS : null, user.id).run();
  }
  return accepted;
}

// Turning 2FA off needs the second factor again, so a stolen session alone cannot remove it.
app.post("/2fa/disable", async (c) => {
  const claims = await requireCurrentSession(c);
  const body = await readJsonObject(c.req.raw);
  const hasCode = typeof body.code === "string";
  if (hasCode === (typeof body.backup_code === "string")) throw badRequest("Send exactly one of code or backup_code");
  const db = c.env.PLATFORM_DB;
  const now = Date.now();
  const user = await db.prepare("SELECT id, totp_enabled, totp_secret_enc, totp_last_step, totp_failed_attempts, totp_locked_until_ms FROM users WHERE id = ?1 AND org_id = ?2")
    .bind(claims.sub, claims.tid).first<SecondFactorUser & { totp_enabled: number; totp_locked_until_ms: number | null }>();
  if (!user || user.totp_enabled !== 1 || !user.totp_secret_enc) return c.json({ error_code: "not_enabled", message: "Two-factor sign-in is not on." }, 409);
  if (user.totp_locked_until_ms !== null && user.totp_locked_until_ms > now) return c.json({ error_code: "too_many_attempts", message: "Too many wrong codes. Wait 15 minutes and try again." }, 429);
  if (!await spendSecondFactor(c.env, user, hasCode ? { code: body.code as string } : { backupCode: body.backup_code as string }, now)) {
    return c.json({ error_code: "invalid_code", message: "That code is not valid." }, 400);
  }
  await db.batch([
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = NULL, totp_failed_attempts = 0, totp_locked_until_ms = NULL WHERE id = ?1 AND org_id = ?2").bind(user.id, claims.tid),
    db.prepare("DELETE FROM user_backup_codes WHERE user_id = ?1").bind(user.id),
  ]);
  return c.json({ enabled: false, request_id: c.get("requestId") }, 200);
});

app.get("/2fa/status", async (c) => {
  const claims = await requireCurrentSession(c);
  const row = await c.env.PLATFORM_DB.prepare("SELECT totp_enabled FROM users WHERE id = ?1 AND org_id = ?2").bind(claims.sub, claims.tid).first<{ totp_enabled: number }>();
  return c.json({ enabled: row?.totp_enabled === 1, request_id: c.get("requestId") }, 200);
});

app.post("/login/2fa", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (typeof body.challenge !== "string") throw badRequest("challenge required");
  const hasCode = typeof body.code === "string";
  const hasBackup = typeof body.backup_code === "string";
  if (hasCode === hasBackup) throw badRequest("Send exactly one of code or backup_code");
  const invalidChallenge = { error_code: "invalid_challenge", message: "Sign in again to continue." };
  const now = Date.now();
  const userId = await verifyTotpChallenge(body.challenge as string, c.env.JWT_SECRET, now);
  if (!userId) return c.json(invalidChallenge, 401);
  const db = c.env.PLATFORM_DB;
  const user = await db.prepare(
    `SELECT u.id, u.email, u.status, u.org_id, u.token_version, u.totp_enabled, u.totp_secret_enc,
            u.totp_last_step, u.totp_failed_attempts, u.totp_locked_until_ms, m.role, s.plan_tier
       FROM users u
       JOIN org_members m ON m.user_id = u.id AND m.org_id = u.org_id
       LEFT JOIN subscriptions s ON s.id = (
         SELECT active.id FROM subscriptions active
         WHERE active.org_id = u.org_id AND active.status = 'active'
         ORDER BY active.created_at DESC LIMIT 1
       )
       WHERE u.id = ?1 LIMIT 1`
  ).bind(userId).first<{
    id: string; email: string; status: string; org_id: string; token_version: number; totp_enabled: number;
    totp_secret_enc: string | null; totp_last_step: number | null; totp_failed_attempts: number;
    totp_locked_until_ms: number | null; role: string; plan_tier: string | null;
  }>();
  if (!user || user.status !== "active" || user.totp_enabled !== 1 || !user.totp_secret_enc) return c.json(invalidChallenge, 401);
  if (user.totp_locked_until_ms !== null && user.totp_locked_until_ms > now) {
    return c.json({ error_code: "too_many_attempts", message: "Too many wrong codes. Wait 15 minutes and sign in again." }, 429);
  }

  if (!await spendSecondFactor(c.env, { ...user, totp_secret_enc: user.totp_secret_enc }, hasCode ? { code: body.code as string } : { backupCode: body.backup_code as string }, now)) {
    return c.json({ error_code: "invalid_code", message: "That code is not valid." }, 401);
  }

  await db.prepare("UPDATE users SET totp_failed_attempts = 0, totp_locked_until_ms = NULL, last_login_at = datetime('now') WHERE id = ?1")
    .bind(user.id).run();
  const token = await signJwt(
    {
      sub: user.id,
      tid: user.org_id,
      email: user.email,
      role: user.role as "owner" | "admin" | "editor" | "viewer",
      scopes: ["api:access"],
      tv: user.token_version ?? 0,
      ...(user.plan_tier === null ? { billing_state: "inactive" as const } : {}),
    },
    c.env.JWT_SECRET,
    jwtExpirySeconds(c.env)
  );
  return c.json(
    {
      data: {
        token,
        user: { id: user.id, email: user.email, role: user.role, plan_tier: user.plan_tier,
          ...(user.plan_tier === null ? { billing_state: "inactive" as const } : {}) },
      },
      request_id: c.get("requestId"),
    },
    200
  );
});

// ── D01.W10 staging personas (refused unless ENVIRONMENT=staging and the seed token matches) ──
app.post("/internal/staging/seed", async (c) => {
  if (!stagingSeedAllowed(c.env, c.req.header(STAGING_SEED_HEADER))) return c.json({ error_code: "not_found" }, 404);
  const body = await readJsonObject(c.req.raw);
  if (typeof body.run_id !== "string" || !isValidRunId(body.run_id)) throw badRequest("run_id must be 3-32 lowercase letters, digits or hyphens");
  const personas = await seedStagingBuilderPersonas(c.env.PLATFORM_DB, body.run_id, c.env.STAGING_SEED_TOKEN!, c.env.PLATFORM_SECRET);
  return c.json({ run_id: body.run_id, personas, request_id: c.get("requestId") }, 200);
});

app.post("/internal/staging/cleanup", async (c) => {
  if (!stagingSeedAllowed(c.env, c.req.header(STAGING_SEED_HEADER))) return c.json({ error_code: "not_found" }, 404);
  const body = await readJsonObject(c.req.raw);
  if (typeof body.run_id !== "string" || !isValidRunId(body.run_id)) throw badRequest("run_id must be 3-32 lowercase letters, digits or hyphens");
  const removed = await cleanupStagingBuilderPersonas(c.env.PLATFORM_DB, body.run_id);
  return c.json({ run_id: body.run_id, removed_personas: removed, request_id: c.get("requestId") }, 200);
});

// ── POST /register ────────────────────────────────────────────────────────────
const BUILDER_REGISTER_ACCEPTED = {
  ok: true,
  message: "If registration can proceed, check your email for next steps.",
};

function stripBidiControls(value: string): string {
  return value.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");
}

app.post("/register", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (typeof body.email !== "string" || typeof body.password !== "string" || !body.email.trim() || !body.password) throw badRequest("email and password required");
  const email = body.email.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("email address is invalid");
  if (body.org_name !== undefined && (typeof body.org_name !== "string" || body.org_name.trim().length > 120)) throw badRequest("org_name must be a string of at most 120 characters");
  if (body.password.length < 8) throw badRequest("password must be at least 8 characters");
  if (new TextEncoder().encode(body.password).byteLength > MAX_PASSWORD_BYTES) throw badRequest("password exceeds the 1 KiB limit");

  const db = c.env.PLATFORM_DB;

  // Spend the same password-hashing work before the existence lookup. Duplicate addresses get
  // the same accepted response as newly-created accounts; callers must use normal login/recovery.
  const passwordHash = await hashPassword(body.password);

  // Check existing
  const existing = await db
    .prepare(`SELECT id FROM users WHERE lower(email) = ?1 LIMIT 1`)
    .bind(email)
    .first();
  if (existing) return c.json(BUILDER_REGISTER_ACCEPTED, 202);

  const userId = crypto.randomUUID();
  const orgId = crypto.randomUUID();
  const submittedOrgName = typeof body.org_name === "string" ? stripBidiControls(body.org_name.trim()) : "";
  const orgName = submittedOrgName || email.split("@")[0] || "My Org";
  const subId = crypto.randomUUID();

  // Every first-party client signup receives a platform-managed AgentPort principal. The client
  // may later link an independently owned AgentPort organization through OAuth.
  if (c.env.AGENTPORT_WORKER) {
    try {
      const response = await traced(c.env.AGENTPORT_WORKER).fetch(await upgradeInternalRequest(new Request("https://agentport.internal/internal/agentport/principals", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-agentport-actor-role": "client_system",
          "x-agentport-actor-id": userId,
          "x-agentport-tenant-id": orgId,
          "x-agentport-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, orgId),
        },
        body: JSON.stringify({ id: `prn-user:${orgId}:${userId}`, externalId: userId, organizationName: orgName }),
      }), c.env.PLATFORM_SECRET));
      if (!response.ok) return c.json(BUILDER_REGISTER_ACCEPTED, 202);
    } catch {
      return c.json(BUILDER_REGISTER_ACCEPTED, 202);
    }
  }

  // Launch-readiness audit follow-up: this batch had THREE real, previously-undetected bugs
  // (workers/auth had zero test coverage of its own before this pass) that would have made
  // builder signup fail against a real D1 instance on every call: `orgs` has no `updated_at`
  // column and requires a NOT-NULL `owner_id` neither of which this insert supplied
  // (infra/migrations/0002_orgs.sql); `users` also has no `updated_at` column
  // (infra/migrations/0001_users.sql); `org_members` has no `created_at` column at all — its
  // columns are `invited_at`/`joined_at` (same migration 0002). Fixed to match the real schema.
  try {
    await db.batch([
    db
      .prepare(
        `INSERT INTO orgs (id, name, owner_id, status, created_at)
         VALUES (?1, ?2, ?3, 'active', datetime('now'))`
      )
      .bind(orgId, orgName, userId),
    db
      .prepare(
        `INSERT INTO users (id, email, password_hash, org_id, status, created_at)
         VALUES (?1, ?2, ?3, ?4, 'active', datetime('now'))`
      )
      .bind(userId, email, passwordHash, orgId),
    db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role, joined_at)
         VALUES (?1, ?2, 'owner', datetime('now'))`
      )
      .bind(orgId, userId),
    db
      .prepare(
        `INSERT INTO subscriptions (id, org_id, plan_tier, status, created_at, updated_at)
         VALUES (?1, ?2, 'free', 'active', datetime('now'), datetime('now'))`
      )
      .bind(subId, orgId),
    ]);
  } catch (error) {
    // A concurrent request may have passed the existence check before its sibling committed.
    // Preserve the neutral signup contract for that ordinary email uniqueness race.
    if (error instanceof Error && /UNIQUE constraint failed: users\.email/i.test(error.message)) {
      return c.json(BUILDER_REGISTER_ACCEPTED, 202);
    }
    throw error;
  }

  return c.json(BUILDER_REGISTER_ACCEPTED, 202);
});

// ── POST /request-password-reset ────────────────────────────────────────────
// Launch-readiness audit follow-up: never reveals whether the email exists — constant response
// either way, same contract as the product-end-user reset flow.
app.post("/request-password-reset", async (c) => {
  let body: Record<string, unknown>;
  try { body = await readJsonObject(c.req.raw); } catch { body = {}; }
  const submittedEmail = (typeof body.email === "string" ? body.email : "").trim();
  const email = submittedEmail.toLowerCase();
  const ALWAYS_OK = c.json({ ok: true, message: "If an account with that email exists, a reset link has been sent." });
  if (!email) return ALWAYS_OK;

  const matches = await c.env.PLATFORM_DB.prepare(
    `SELECT id, org_id, email FROM users WHERE lower(email) = ?1 AND status = 'active'
     ORDER BY CASE WHEN email = ?2 THEN 0 ELSE 1 END LIMIT 2`
  ).bind(email, submittedEmail).all<{ id: string; org_id: string; email: string }>();
  const user = matches.results.find((candidate) => candidate.email === submittedEmail)
    ?? (matches.results.length === 1 ? matches.results[0] : undefined);
  if (!user) return ALWAYS_OK;

  const token = crypto.randomUUID() + crypto.randomUUID();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
  const tokenId = crypto.randomUUID();
  let operationId: string;
  try {
    operationId = await enqueueBuilderPasswordResetEmail(c.env.PLATFORM_DB, c.env, {
      tenantId: user.org_id,
      userId: user.id,
      email: user.email,
      tokenId,
      tokenHash,
      token,
      expiresAt,
    });
  } catch {
    // Keep the public response non-enumerating even when durable delivery cannot be recorded.
    return ALWAYS_OK;
  }
  try { await dispatchBuilderPasswordResetEmail(c.env.PLATFORM_DB, c.env, operationId); }
  catch { /* the scheduled dispatcher resumes from the durable outbox */ }
  return ALWAYS_OK;
});

app.get("/internal/builder-password-reset-email-operations", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId || !await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET)) {
    return c.json({ error_code: "forbidden" }, 403);
  }
  const status = c.req.query("status") ?? null;
  if (status && !["pending", "sending", "accepted", "ambiguous", "failed", "cancelled"].includes(status)) {
    return c.json({ error_code: "invalid_status" }, 400);
  }
  const rawLimit = Number(c.req.query("limit") ?? 25);
  const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 25;
  const rows = await c.env.PLATFORM_DB.prepare(
    `SELECT operation_id, status, attempt_count, next_attempt_at, last_error_code, provider_receipt_id,
            created_at, updated_at, accepted_at
       FROM builder_password_reset_email_outbox
      WHERE tenant_id = ? AND (? IS NULL OR status = ?)
      ORDER BY created_at DESC, operation_id LIMIT ?`
  ).bind(tenantId, status, status, limit).all();
  return c.json({ operations: rows.results ?? [] });
});

// ── POST /reset-password ─────────────────────────────────────────────────────
// Bumps token_version alongside the password change — same "a password change invalidates every
// existing session, not just future logins" precedent as /revoke, since a lost/compromised
// password is exactly the scenario an attacker may already hold a live token for.
app.post("/reset-password", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (typeof body.token !== "string" || typeof body.new_password !== "string" || !body.token || !body.new_password || body.new_password.length < 8) {
    throw badRequest("token and a new_password (min 8 characters) are required");
  }
  if (new TextEncoder().encode(body.new_password).byteLength > MAX_PASSWORD_BYTES) throw badRequest("password exceeds the 1 KiB limit");
  if (new TextEncoder().encode(body.token).byteLength > MAX_RESET_TOKEN_BYTES) throw badRequest("reset token is invalid or too large");

  const tokenHash = await sha256Hex(body.token);
  const row = await c.env.PLATFORM_DB.prepare(
    `SELECT id, user_id, expires_at, used_at FROM builder_password_reset_tokens WHERE token_hash = ?1`
  ).bind(tokenHash).first<{ id: string; user_id: string; expires_at: string; used_at: string | null }>();
  const expiresAtMs = row ? Date.parse(row.expires_at) : Number.NaN;
  if (!row || row.used_at || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw badRequest("This reset link is invalid or has expired");
  }

  const passwordHash = await hashPassword(body.new_password);
  // Hashing is asynchronous, so two requests can both observe the token as unused above. Claim
  // it and update the password in one serialized D1 batch; a per-attempt marker makes the user
  // update conditional on THIS request winning the claim.
  const claimMarker = `${new Date().toISOString()}:${crypto.randomUUID()}`;
  const results = await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(
      `UPDATE builder_password_reset_tokens SET used_at = ?1
       WHERE id = ?2 AND used_at IS NULL AND expires_at > ?3`
    ).bind(claimMarker, row.id, new Date().toISOString()),
    c.env.PLATFORM_DB.prepare(
      `UPDATE users SET password_hash = ?1, token_version = token_version + 1
       WHERE id = ?2 AND EXISTS (
         SELECT 1 FROM builder_password_reset_tokens WHERE id = ?3 AND used_at = ?4
       )`
    ).bind(passwordHash, row.user_id, row.id, claimMarker),
    c.env.PLATFORM_DB.prepare(
      `UPDATE builder_password_reset_tokens SET used_at = ?1
       WHERE user_id = ?2 AND id != ?3 AND used_at IS NULL AND EXISTS (
         SELECT 1 FROM builder_password_reset_tokens WHERE id = ?3 AND used_at = ?1
       )`
    ).bind(claimMarker, row.user_id, row.id),
  ]);
  if (!results[0] || results[0].meta.changes === 0 || !results[1] || results[1].meta.changes === 0) {
    throw badRequest("This reset link is invalid or has expired");
  }

  return c.json({ ok: true, message: "Password updated. Sign in with your new password." });
});

// ── POST /revoke — G-AD02: Increment token_version to revoke ALL user tokens ──
app.post("/revoke", async (c) => {
  const authHeader = c.req.header("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) throw unauthorized("Missing Authorization header");
  const token = authHeader.slice(7);
  let claims;
  try {
    claims = await verifyJwt(token, c.env.JWT_SECRET);
  } catch (err) {
    if (err instanceof AuthError) throw unauthorized(err.message);
    throw err;
  }
  // Only the current token epoch may revoke sessions. Otherwise a stolen/revoked JWT
  // could repeatedly increment the epoch and invalidate every later login.
  const revoked = await c.env.PLATFORM_DB.prepare(
    `UPDATE users SET token_version = token_version + 1 WHERE id = ?1 AND token_version = ?2`
  ).bind(claims.sub, claims.tv ?? 0).run();
  if (revoked.meta.changes === 0) throw unauthorized("JWT has been revoked");
  return c.json({ revoked: true, request_id: c.get("requestId") });
});

// ── POST /verify ──────────────────────────────────────────────────────────────
app.post("/verify", async (c) => {
  const authHeader = c.req.header("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) throw unauthorized("Missing Authorization header");
  const token = authHeader.slice(7);
  try {
    const claims = await verifyJwt(token, c.env.JWT_SECRET);
    const user = await c.env.PLATFORM_DB.prepare(
      "SELECT token_version FROM users WHERE id = ?1"
    ).bind(claims.sub).first<{ token_version: number }>();
    if (!user || (claims.tv ?? 0) !== user.token_version) {
      throw new AuthError("invalid_token", "JWT has been revoked");
    }
    return c.json({ data: { valid: true, claims }, request_id: c.get("requestId") });
  } catch (err) {
    if (err instanceof AuthError) throw unauthorized(err.message);
    throw err;
  }
});

// ── 11.G7 public API keys (owner creates; keys are scoped, hashed, expiring, revocable and metered per day) ──
const PUBLIC_API_KEY_MAX_DAILY_LIMIT = 1_000_000;

async function requireTenantOwner(c: Context<{ Bindings: AuthEnv }>) {
  const claims = await requireCurrentSession(c);
  const row = await c.env.PLATFORM_DB.prepare("SELECT role FROM org_members WHERE org_id = ?1 AND user_id = ?2")
    .bind(claims.tid, claims.sub).first<{ role: string }>();
  if (!row || !canCreatePublicApiKey(row.role)) throw new HttpError(403, "forbidden", "Only the workspace owner can manage public API keys");
  return claims;
}

app.post("/api-keys", async (c) => {
  const claims = await requireTenantOwner(c);
  const body = await readJsonObject(c.req.raw);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) throw badRequest("name must be 1 to 120 characters");
  const scopes = normalizeScopes(body.scopes);
  if (!scopes) throw badRequest("scopes must be a non-empty list of catalogued scopes");
  let expiresAt: string | null = null;
  if (body.expires_at !== undefined && body.expires_at !== null) {
    const parsed = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed <= Date.now()) throw badRequest("expires_at must be a future ISO time");
    expiresAt = new Date(parsed).toISOString();
  }
  let dailyLimit = PUBLIC_API_KEY_DEFAULT_DAILY_LIMIT;
  if (body.daily_request_limit !== undefined) {
    if (!Number.isSafeInteger(body.daily_request_limit) || (body.daily_request_limit as number) < 1 || (body.daily_request_limit as number) > PUBLIC_API_KEY_MAX_DAILY_LIMIT) {
      throw badRequest("daily_request_limit must be an integer from 1 to 1000000");
    }
    dailyLimit = body.daily_request_limit as number;
  }
  const key = await generatePublicApiKey();
  await c.env.PLATFORM_DB.prepare(`INSERT INTO public_api_keys (id, tenant_id, created_by, name, key_prefix, key_hash, scopes_json, status, expires_at, daily_request_limit, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?9, ?10)`)
    .bind(key.keyId, claims.tid, claims.sub, name, key.keyPrefix, key.keyHash, JSON.stringify(scopes), expiresAt, dailyLimit, new Date().toISOString()).run();
  // The plaintext is returned exactly once; only the hash is stored.
  return c.json({ id: key.keyId, name, key_prefix: key.keyPrefix, scopes, expires_at: expiresAt, daily_request_limit: dailyLimit, plaintext: key.plaintext, request_id: c.get("requestId") }, 201);
});

app.get("/api-keys", async (c) => {
  const claims = await requireTenantOwner(c);
  const rows = await c.env.PLATFORM_DB.prepare(`SELECT id, name, key_prefix, scopes_json, status, expires_at, daily_request_limit, created_at, revoked_at
      FROM public_api_keys WHERE tenant_id = ?1 ORDER BY created_at, id`).bind(claims.tid)
    .all<{ id: string; name: string; key_prefix: string; scopes_json: string; status: string; expires_at: string | null; daily_request_limit: number; created_at: string; revoked_at: string | null }>();
  return c.json({ keys: (rows.results ?? []).map((row) => ({ id: row.id, name: row.name, key_prefix: row.key_prefix, scopes: JSON.parse(row.scopes_json) as unknown,
    status: row.status, expires_at: row.expires_at, daily_request_limit: row.daily_request_limit, created_at: row.created_at, revoked_at: row.revoked_at })), request_id: c.get("requestId") });
});

app.delete("/api-keys/:id", async (c) => {
  const claims = await requireTenantOwner(c);
  const result = await c.env.PLATFORM_DB.prepare("UPDATE public_api_keys SET status = 'revoked', revoked_at = ?1 WHERE id = ?2 AND tenant_id = ?3 AND status = 'active'")
    .bind(new Date().toISOString(), c.req.param("id"), claims.tid).run();
  if (result.meta.changes === 0) return c.json({ error_code: "not_found", message: "No active public API key with that id." }, 404);
  return c.json({ revoked: true, request_id: c.get("requestId") });
});

// Key-authenticated check for a single scope. Counts a request against the key's minute and UTC-day allowances only
// when the key is active, unexpired and carries the scope; the counter updates are conditional so a limit cannot be
// overrun. A Space-bound key also stops working when its creator no longer owns the Space.
app.post("/api-keys/authorize", async (c) => {
  const body = await readJsonObject(c.req.raw);
  const scope = normalizeScopes([body.scope]);
  if (!scope) throw badRequest("scope must be a catalogued scope");
  type Row = StoredPublicApiKey & { daily_request_limit: number; per_minute_limit: number; space_id: string | null; bot_id: string | null; created_by: string };
  let row: Row | null = null;
  const result = await authorizePublicApiKey({
    header: c.req.header("authorization"),
    requiredScope: scope[0]!,
    now: new Date(),
    lookup: async (keyId) => {
      row = await c.env.PLATFORM_DB.prepare(`SELECT id, tenant_id, key_hash, scopes_json, status, expires_at, daily_request_limit, per_minute_limit, space_id, bot_id, created_by
          FROM public_api_keys WHERE id = ?1`).bind(keyId).first<Row>();
      return row;
    },
  });
  if (!result.ok) {
    return c.json({ ok: false, reason: result.reason }, result.reason === "scope_denied" ? 403 : 401);
  }
  const key = row as unknown as Row;
  if (key.space_id && !(await isLiveSpaceOwner(c.env.PLATFORM_DB, key.tenant_id, key.space_id, key.created_by))) {
    return c.json({ ok: false, reason: "owner_changed" }, 401);
  }
  const now = new Date().toISOString();
  const minute = now.slice(0, 16);
  const inMinute = await c.env.PLATFORM_DB.prepare(`INSERT INTO public_api_key_minute (key_id, minute, request_count) VALUES (?1, ?2, 1)
      ON CONFLICT(key_id, minute) DO UPDATE SET request_count = request_count + 1 WHERE request_count < ?3`)
    .bind(result.keyId, minute, key.per_minute_limit).run();
  if (inMinute.meta.changes === 0) {
    return c.json({ ok: false, reason: "minute_limit", error_code: "public_api_key_minute_limit" }, 429);
  }
  await c.env.PLATFORM_DB.prepare("DELETE FROM public_api_key_minute WHERE key_id = ?1 AND minute < ?2").bind(result.keyId, minute).run();
  // D10.M11.9: the plan's calls a day, across all of the account's keys.
  const plan = await planLimitCheck(c.env.BILLING_WORKER, c.env.PLATFORM_SECRET, key.tenant_id, key.space_id ?? "", "api_calls");
  if (plan && !plan.allowed) return c.json({ ok: false, reason: "daily_limit", error_code: "plan_limit_reached", message: plan.message }, 429);
  const counted = await c.env.PLATFORM_DB.prepare(`INSERT INTO public_api_key_usage (key_id, tenant_id, usage_date, request_count) VALUES (?1, ?2, ?3, 1)
      ON CONFLICT(key_id, usage_date) DO UPDATE SET request_count = request_count + 1 WHERE request_count < ?4`)
    .bind(result.keyId, result.tenantId, now.slice(0, 10), key.daily_request_limit).run();
  if (counted.meta.changes === 0) {
    return c.json({ ok: false, reason: "daily_limit", error_code: "public_api_key_daily_limit" }, 429);
  }
  return c.json({ ok: true, key_id: result.keyId, tenantId: result.tenantId, scopes: result.scopes, space_id: key.space_id, bot_id: key.bot_id,
    created_by: key.created_by, request_id: c.get("requestId") });
});

registerSpaceApiKeyRoutes(app);

// ── 11.G12 unified audit view (owners and admins of the caller's workspace only) ──
app.get("/audit", async (c) => {
  const claims = await requireCurrentSession(c);
  const db = c.env.PLATFORM_DB;
  const membership = await db.prepare("SELECT role FROM org_members WHERE org_id = ?1 AND user_id = ?2")
    .bind(claims.tid, claims.sub).first<{ role: string }>();
  if (!membership || !canViewUnifiedAudit(membership.role)) throw new HttpError(403, "forbidden", "Owners and admins can view the audit log");
  const url = new URL(c.req.url);
  let categories: AuditViewCategory[] | undefined;
  const rawCategories = url.searchParams.get("category");
  if (rawCategories) {
    categories = rawCategories.split(",").map((value) => value.trim()).filter(Boolean) as AuditViewCategory[];
    if (categories.length === 0 || !categories.every((value) => (AUDIT_VIEW_CATEGORIES as readonly string[]).includes(value))) {
      throw badRequest("category must be one or more of the audit view categories");
    }
  }
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw badRequest("limit must be an integer from 1 to 200");
  let cursor: { createdAt: string; id: string } | null = null;
  const rawCursor = url.searchParams.get("cursor");
  if (rawCursor) {
    const separator = rawCursor.indexOf("|");
    if (separator < 1 || separator === rawCursor.length - 1) throw badRequest("cursor is invalid");
    cursor = { createdAt: rawCursor.slice(0, separator), id: rawCursor.slice(separator + 1) };
  }
  const query = buildUnifiedAuditQuery({ tenantId: claims.tid, ...(categories ? { categories } : {}), limit: limit + 1, cursor, viewerId: claims.sub });
  const rows = await db.prepare(query.sql).bind(...query.params).all<{ id: string; actor_id: string | null; actor_type: string; event_type: string; resource_type: string | null; resource_id: string | null; event_data: string; created_at: string }>();
  const list = rows.results ?? [];
  const page = list.slice(0, limit);
  const last = page[page.length - 1];
  const parseEventData = (value: string): unknown => { try { return JSON.parse(value) as unknown; } catch { return {}; } };
  return c.json({
    events: page.map((row) => ({ id: row.id, actor_id: row.actor_id, actor_type: row.actor_type, event_type: row.event_type,
      resource_type: row.resource_type, resource_id: row.resource_id, event_data: parseEventData(row.event_data), created_at: row.created_at })),
    next_cursor: list.length > limit && last ? `${last.created_at}|${last.id}` : null,
    request_id: c.get("requestId"),
  });
});

// ── Error handler ─────────────────────────────────────────────────────────────
app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));

export default traceHandlers({
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: AuthEnv): Promise<void> {
    try {
      const result = await dispatchPendingBuilderPasswordResetEmails(env.PLATFORM_DB, env);
      console.log(`[builder-password-reset-outbox] accepted=${result.accepted} deferred=${result.deferred}`);
    } catch {
      // Do not log reset tokens, recipient data or provider payloads.
      console.error("[builder-password-reset-outbox] dispatch pass failed");
    }
  },
}) satisfies ExportedHandler<AuthEnv>;
