// D19.M3 hardening (found while mapping D19): the eval worker's /evals routes trusted the
// x-naelao-tenant-id header alone. Every route except /health now requires the internal HMAC that
// the router already sends on every proxied request.
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "../../workers/eval/src/index.js";

const SECRET = "eval-test-secret";

function env() {
  const db = {
    prepare() {
      return {
        bind() { return this; },
        async first() { return null; },
        async all() { return { results: [] }; },
        async run() { return { success: true }; },
      };
    },
    batch() { return Promise.resolve([]); },
  };
  return {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: SECRET,
    EVAL_LLM_KEY: "key",
    PLATFORM_DB: db,
  } as never;
}

describe("eval worker — internal HMAC on /evals routes (D19 hardening)", () => {
  it("rejects GET /evals with a tenant header but no internal token", async () => {
    const res = await app.request("/evals", { headers: { "x-naelao-tenant-id": "tenant-a" } }, env());
    expect(res.status).toBe(403);
  });

  it("rejects POST /evals with a tenant header but no internal token, before touching the database", async () => {
    let touched = false;
    const base = env() as { PLATFORM_DB: { prepare: () => unknown } };
    const probe = { ...base, PLATFORM_DB: { ...base.PLATFORM_DB, prepare: () => { touched = true; return base.PLATFORM_DB.prepare(); } } };
    const res = await app.request("/evals", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ name: "x", cases: [] }),
    }, probe as never);
    expect(res.status).toBe(403);
    expect(touched).toBe(false);
  });

  it("rejects a token minted for another tenant", async () => {
    const token = await mintInternalToken(SECRET, "tenant-b");
    const res = await app.request("/evals", {
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
    }, env());
    expect(res.status).toBe(403);
  });

  it("accepts a valid token for the same tenant", async () => {
    const token = await mintInternalToken(SECRET, "tenant-a");
    const res = await app.request("/evals", {
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
    }, env());
    expect(res.status).not.toBe(403);
  });

  it("leaves /health open for probes", async () => {
    const res = await app.request("/health", {}, env());
    expect(res.status).toBe(200);
  });
});
