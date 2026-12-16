import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";

// Every /evals route requires the router-issued internal HMAC (D19 hardening).
const INTERNAL_TOKEN_A = await mintInternalToken("secret", "tenant-a");

function testEnv(options: { activeSpace?: boolean; suite?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const batchRows: Array<{ values?: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      calls.push(sql);
      return {
        bind(...values: unknown[]) { this.values = values; return this; },
        values: [] as unknown[],
        async first() { return sql.includes("FROM eval_suites WHERE") ? options.suite ?? null : options.activeSpace ? { 1: 1 } : null; },
        async run() { return { success: true }; },
      };
    },
    batch(rows: Array<{ values?: unknown[] }>) { batchRows.push(...rows); return Promise.resolve([]); },
  } as unknown as D1Database;
  return { env: { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", EVAL_LLM_KEY: "key", NAELAO_ACCOUNT_ID: "account", NAELAO_GATEWAY_ID: "gateway", PLATFORM_DB: db, AGENTS_WORKER: undefined as Fetcher | undefined }, calls, batchRows };
}

function post(body: string, headers: Record<string, string> = {}) {
  return app.request("/evals", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A, ...headers },
    body,
  }, testEnv().env);
}

describe("eval suite ingress bounds", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("rejects oversized bodies before database access", async () => {
    const { env, calls } = testEnv({ activeSpace: true });
    const body = JSON.stringify({ name: "big", space_id: "space-a", cases: [], padding: "x".repeat(1024 * 1024) });
    const response = await app.request("/evals", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(new TextEncoder().encode(body).length), "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body,
    }, env);
    expect(response.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("rejects oversized case fields and malformed cases", async () => {
    const response = await post(JSON.stringify({ name: "suite", space_id: "space-a", cases: [{ input: "x".repeat(8_001) }] }));
    expect(response.status).toBe(400);
    expect((await response.json() as { error_code: string }).error_code).toBe("bad_request");
  });

  it("returns a client error for malformed run JSON instead of silently running text mode", async () => {
    const { env } = testEnv({ activeSpace: true, suite: { id: "suite-id", space_id: "space-a", tenant_id: "tenant-a", cases_json: "[]" } });
    const response = await app.request("/evals/suite-id/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body: "{bad json",
    }, env);
    expect(response.status).toBe(400);
  });

  it("does not create suites for suspended, unknown, or cross-tenant Spaces", async () => {
    const { env, calls } = testEnv({ activeSpace: false });
    const response = await app.request("/evals", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body: JSON.stringify({ name: "suite", space_id: "space-b", cases: [{ input: "hello" }] }),
    }, env);
    expect(response.status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("s.tenant_id = ?");
  });

  it("creates a suite only after active tenant and Space ownership is confirmed", async () => {
    const { env, calls } = testEnv({ activeSpace: true });
    const response = await app.request("/evals", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body: JSON.stringify({ name: "  suite  ", space_id: "space-a", cases: [{ input: "hello", tags: ["smoke"] }] }),
    }, env);
    expect(response.status).toBe(201);
    expect((await response.json() as { name: string }).name).toBe("suite");
    expect(calls).toHaveLength(2);
  });

  it("persists the successful agent answer as actual_output", async () => {
    const { env, batchRows } = testEnv({
      activeSpace: true,
      suite: { id: "suite-id", space_id: "space-a", tenant_id: "tenant-a", cases_json: JSON.stringify([{ input: "say hello", expected_output: "hello" }]) },
    });
    env.AGENTS_WORKER = { fetch: async () => Response.json({ status: "completed", runId: "run-id", finalAnswer: "Hello there" }) } as unknown as Fetcher;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ content: [{ type: "text", text: '{"correctness":8,"semantic_validity":9,"reason":"answered"}' }] })));

    const response = await app.request("/evals/suite-id/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body: JSON.stringify({ mode: "agent", session_id: "session-a" }),
    }, env);

    expect(response.status).toBe(200);
    const resultRows = batchRows.filter((row) => row.values);
    expect(resultRows[0]?.values?.[7]).toBe("Hello there");
  });
  it.each(["empty checks", "trace unavailable", "missing run id", "case opts out"])("does not invoke the judge in trace-only mode: %s", async (scenario) => {
    const { env, batchRows } = testEnv({
      activeSpace: true,
      suite: { id: "suite-id", space_id: "space-a", tenant_id: "tenant-a", cases_json: JSON.stringify([{
        input: "say hello",
        ...(scenario === "case opts out" ? { judge: false } : {}),
        ...(scenario === "empty checks" ? {} : { trace_checks: [{ type: "cited_urls_fetched" }] }),
      }]) },
    });
    env.AGENTS_WORKER = { fetch: async (request: Request) => request.url.endsWith("/agent/run")
      ? Response.json({ status: "completed", runId: scenario === "missing run id" ? undefined : "run-id", finalAnswer: "Hello there" })
      : new Response(null, { status: 503 }) } as unknown as Fetcher;
    const judge = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", judge);

    const response = await app.request("/evals/suite-id/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body: JSON.stringify({ mode: "agent", session_id: "session-a", trace_only: scenario !== "case opts out" }),
    }, env);

    expect(response.status).toBe(200);
    expect(judge).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      scored_count: 0, judge_errors: 1, results: [{ judge_error: "trace_unavailable", actual_output: "Hello there" }],
    });
    expect(batchRows[0]?.values?.[9]).toBeNull();
  });

  it("rejects trace-only text mode before running the judge", async () => {
    const { env } = testEnv({
      activeSpace: true,
      suite: { id: "suite-id", space_id: "space-a", tenant_id: "tenant-a", cases_json: JSON.stringify([{ input: "hello" }]) },
    });
    const judge = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", judge);
    const response = await app.request("/evals/suite-id/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": INTERNAL_TOKEN_A },
      body: JSON.stringify({ mode: "text", trace_only: true }),
    }, env);
    expect(response.status).toBe(400);
    expect(judge).not.toHaveBeenCalled();
  });

});
