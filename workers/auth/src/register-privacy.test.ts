import { describe, expect, it, vi } from "vitest";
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
    const measure = async (call: () => Promise<Response>) => {
      const samples: number[] = [];
      for (let i = 0; i < 200; i++) {
        const start = performance.now();
        const response = await call();
        expect(response.status).toBe(202);
        await response.body?.cancel();
        samples.push(performance.now() - start);
      }
      return samples.sort((a, b) => a - b)[100]!;
    };
    const existingMedian = await measure(existing.call);
    const freshMedian = await measure(fresh.call);
    expect(Math.abs(existingMedian - freshMedian) / Math.max(existingMedian, freshMedian)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(existingMedian - freshMedian)).toBeLessThanOrEqual(20);
  }, 30_000);
});
