import { describe, expect, it, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import authWorker from "../../workers/auth/src/index.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { STAGING_PERSONAS, personaEmail, stagingSeedAllowed } from "../../workers/auth/src/staging-seed.js";

// D01.W10 (spec D01 section, ordered item 10): staging-only seed endpoint and personas. Synthetic
// example.com addresses only (reserved domain, cannot receive mail). Lead override: example.com, not
// the spec's naelao.test. Refusal is a runtime check, so production refuses even with the token.

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const MIG = (name: string) => readFileSync(join(__dirname, "../../infra/migrations", name), "utf8");
const TOKEN = "staging-seed-token-0123456789abcdefghij";
const RUN = "run-a1";

function stagingEnv(db: ReturnType<typeof createFakeD1>, overrides: Record<string, string | undefined> = {}) {
  return {
    ENVIRONMENT: "staging",
    JWT_SECRET: "test-jwt-secret",
    PLATFORM_SECRET: "test-platform-secret",
    STAGING_SEED_TOKEN: TOKEN,
    PLATFORM_DB: db,
    ...overrides,
  } as unknown as Record<string, unknown>;
}

async function call(env: Record<string, unknown>, path: string, body: unknown, token: string | null = TOKEN): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers["x-naelao-staging-seed-token"] = token;
  return (authWorker as unknown as { fetch: (r: Request, e: unknown, c: ExecutionContext) => Promise<Response> })
    .fetch(new Request(`https://auth.staging.example.com${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env, execCtx);
}

describe("staging seed guard (D01.W10)", () => {
  it("allows only ENVIRONMENT=staging with a token of at least 32 characters that matches", () => {
    expect(stagingSeedAllowed({ ENVIRONMENT: "staging", STAGING_SEED_TOKEN: TOKEN }, TOKEN)).toBe(true);
    expect(stagingSeedAllowed({ ENVIRONMENT: "staging", STAGING_SEED_TOKEN: TOKEN }, TOKEN + "x")).toBe(false);
    expect(stagingSeedAllowed({ ENVIRONMENT: "staging", STAGING_SEED_TOKEN: TOKEN }, undefined)).toBe(false);
    expect(stagingSeedAllowed({ ENVIRONMENT: "staging", STAGING_SEED_TOKEN: "short" }, "short")).toBe(false);
  });

  it.each([
    ["production", TOKEN],
    ["prod", TOKEN],
    ["development", TOKEN],
    ["", TOKEN],
    [undefined, TOKEN],
    ["Staging ", TOKEN],
  ])("refuses ENVIRONMENT=%s even with a matching token", (environment, token) => {
    expect(stagingSeedAllowed({ ENVIRONMENT: environment, STAGING_SEED_TOKEN: token }, token)).toBe(false);
  });

  it("refuses when no seed token is configured", () => {
    expect(stagingSeedAllowed({ ENVIRONMENT: "staging" }, TOKEN)).toBe(false);
  });
});

describe("staging personas (D01.W10)", () => {
  it("builds deterministic synthetic addresses on example.com only", () => {
    expect(personaEmail("builder-owner", RUN)).toBe("qa+builder-owner+run-a1@example.com");
    for (const persona of STAGING_PERSONAS) {
      expect(personaEmail(persona.id, RUN).endsWith("@example.com")).toBe(true);
    }
  });

  it("covers the builder personas named in the spec that this lane owns", () => {
    expect(STAGING_PERSONAS.map((p) => p.id)).toEqual(expect.arrayContaining(["builder-owner", "builder-lapsed", "2fa-user"]));
  });
});

describe("POST /internal/staging/seed and cleanup (D01.W10)", () => {
  let db: ReturnType<typeof createFakeD1>;

  beforeEach(() => {
    db = createFakeD1([
      MIG("0001_users.sql"),
      MIG("0002_orgs.sql"),
      MIG("0004_billing.sql"),
      MIG("0030_token_version.sql"),
      readFileSync(join(__dirname, "../../infra/migrations/0347_builder_totp.sql"), "utf8"),
    ]);
  });

  it("returns 404 in production with the right token, and writes nothing", async () => {
    const env = stagingEnv(db, { ENVIRONMENT: "production" });
    const res = await call(env, "/internal/staging/seed", { run_id: RUN });
    expect(res.status).toBe(404);
    const users = await db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    expect(users?.n).toBe(0);
  });

  it("returns 404 on staging without the token, leaking nothing about the route", async () => {
    const env = stagingEnv(db);
    const res = await call(env, "/internal/staging/seed", { run_id: RUN }, null);
    expect(res.status).toBe(404);
  });

  it("rejects malformed run ids", async () => {
    const env = stagingEnv(db);
    for (const run_id of ["", "A", "has space", "x".repeat(40), "../etc"]) {
      expect((await call(env, "/internal/staging/seed", { run_id })).status).toBe(400);
    }
  });

  it("seeds builder personas on staging, once per run, and cleanup removes only that run", async () => {
    const env = stagingEnv(db);
    const first = await call(env, "/internal/staging/seed", { run_id: RUN });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { personas: Array<{ id: string; email: string }> };
    expect(body.personas.map((p) => p.id)).toEqual(expect.arrayContaining(["builder-owner", "builder-lapsed", "2fa-user"]));
    for (const p of body.personas) expect(p.email.endsWith("@example.com")).toBe(true);

    await call(env, "/internal/staging/seed", { run_id: RUN });
    const count = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'qa+%@example.com'").first<{ n: number }>();
    expect(count?.n).toBe(STAGING_PERSONAS.filter((p) => p.kind === "builder").length);

    await call(env, "/internal/staging/seed", { run_id: "run-b2" });
    const cleaned = await call(env, "/internal/staging/cleanup", { run_id: RUN });
    expect(cleaned.status).toBe(200);
    const left = await db.prepare("SELECT email FROM users WHERE email LIKE 'qa+%@example.com'").all<{ email: string }>();
    expect(left.results.every((r) => r.email.includes("+run-b2@"))).toBe(true);
    expect(left.results.length).toBeGreaterThan(0);
  });

  it("lapsed persona has a past_due subscription so billing_state is exercised", async () => {
    const env = stagingEnv(db);
    await call(env, "/internal/staging/seed", { run_id: RUN });
    const row = await db.prepare(
      "SELECT s.status FROM subscriptions s JOIN orgs o ON o.id = s.org_id JOIN users u ON u.org_id = o.id WHERE u.email = ?1"
    ).bind(personaEmail("builder-lapsed", RUN)).first<{ status: string }>();
    expect(row?.status).toBe("past_due");
  });
});
