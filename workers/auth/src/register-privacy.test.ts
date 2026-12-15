import { describe, expect, it, vi } from "vitest";
import { verifyJwt } from "@naelao/auth";
import worker from "./index.js";

const accepted = { ok: true, message: "If registration can proceed, check your email for next steps." };

function fixture(existingEmail?: string) {
  const batches: unknown[][] = [];
  const database = {
    prepare: vi.fn((sql: string) => ({
      bind: (..._values: unknown[]) => ({
        first: async () => sql.includes("SELECT id FROM users WHERE lower(email)") && existingEmail ? { id: "existing-user" } : null,
      }),
    })),
    batch: vi.fn(async (statements: unknown[]) => { batches.push(statements); return []; }),
  };
  const agentportFetch = vi.fn(async () => new Response("{}", { status: 201 }));
  const env = { ENVIRONMENT: "test", JWT_SECRET: "synthetic-jwt-secret", PLATFORM_SECRET: "synthetic-platform-secret",
    PLATFORM_DB: database, AGENTPORT_WORKER: { fetch: agentportFetch } } as never;
  const call = async (email = "synthetic@example.invalid") => worker.fetch(new Request("https://auth.test/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "synthetic-password" }),
  }), env, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as never);
  return { call, database, agentportFetch, batches };
}

describe("POST /register privacy response", () => {
  it("returns the identical accepted status and body for an existing and new synthetic address", async () => {
    const existing = fixture("synthetic@example.invalid");
    const fresh = fixture();
    const existingResponse = await existing.call();
    const freshResponse = await fresh.call();
    expect([existingResponse.status, await existingResponse.json()]).toEqual([202, accepted]);
    expect([freshResponse.status, await freshResponse.json()]).toEqual([202, accepted]);
    expect(existing.agentportFetch).not.toHaveBeenCalled();
    expect(existing.batches).toHaveLength(0);
    expect(fresh.agentportFetch).toHaveBeenCalledTimes(1);
    expect(fresh.batches).toHaveLength(1);
  });

  it("keeps median response time within the specified 15% band on 200 mocked requests per path", async () => {
    const existing = fixture("synthetic@example.invalid");
    const fresh = fixture();
    const existingSamples: number[] = [], freshSamples: number[] = [];
    for (let i = 0; i < 210; i++) {
      const ordered = i % 2 === 0 ? [[existing.call, existingSamples], [fresh.call, freshSamples]] as const : [[fresh.call, freshSamples], [existing.call, existingSamples]] as const;
      for (const [call, samples] of ordered) {
        const start = performance.now();
        const response = await call();
        expect(response.status).toBe(202);
        await response.body?.cancel();
        if (i >= 10) samples.push(performance.now() - start);
      }
    }
    const existingMedian = existingSamples.sort((a, b) => a - b)[100]!;
    const freshMedian = freshSamples.sort((a, b) => a - b)[100]!;
    expect(Math.abs(existingMedian - freshMedian) / Math.max(existingMedian, freshMedian)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(existingMedian - freshMedian)).toBeLessThanOrEqual(20);
  }, 30_000);
});

describe("POST /login with an inactive subscription", () => {
  it("returns a valid token marked billing-only instead of locking the owner out", async () => {
    const password = "synthetic-password";
    const salt = "ab".repeat(32);
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "PBKDF2" }, false, ["deriveBits"]);
    const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: Uint8Array.from(salt.match(/.{2}/g)!, (part) => parseInt(part, 16)), iterations: 100_000 }, material, 256));
    const passwordHash = JSON.stringify({ hash: [...derived].map((byte) => byte.toString(16).padStart(2, "0")).join(""), salt, iterations: 100_000 });
    const database = {
      prepare: (sql: string) => ({
        bind: (..._values: unknown[]) => ({
          all: async () => ({ results: [{ id: "synthetic-user", email: "synthetic@example.invalid", password_hash: passwordHash,
            status: "active", org_id: "synthetic-tenant", token_version: 4, role: "owner", plan_tier: null }] }),
          run: async () => ({ meta: { changes: 1 } }),
        }),
      }),
    };
    const env = { ENVIRONMENT: "test", JWT_SECRET: "synthetic-jwt-secret", PLATFORM_SECRET: "synthetic-platform-secret", PLATFORM_DB: database } as never;
    const response = await worker.fetch(new Request("https://auth.test/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "synthetic@example.invalid", password }) }), env, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as never);
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { token: string; user: { plan_tier: string | null; billing_state?: string } } };
    expect(body.data.user).toMatchObject({ plan_tier: null, billing_state: "inactive" });
    const claims = await verifyJwt(body.data.token, "synthetic-jwt-secret");
    expect(claims).toMatchObject({ sub: "synthetic-user", tid: "synthetic-tenant", tv: 4, billing_state: "inactive" });
  });
});
