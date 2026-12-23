import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";

/**
 * Run admission used to await ~8 independent D1/service reads one after another. These tests pin
 * that the reads now overlap while every refusal keeps its meaning and precedence.
 */
const SECRET = "agent-admission-latency-secret";

function harness(opts: { active?: boolean; tokensUsed?: number; tier?: string; usageFails?: boolean; overage?: number } = {}) {
  let inFlight = 0;
  let maxInFlight = 0;
  const sqls: string[] = [];
  const lag = async <T,>(value: T | (() => T)): Promise<T> => {
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 20));
    inFlight -= 1;
    return typeof value === "function" ? (value as () => T)() : value;
  };
  const DB = {
    prepare(sql: string) {
      return { bind() { return { first: async () => {
        sqls.push(sql);
        if (sql.includes("SELECT s.id FROM spaces s")) return lag(opts.active === false ? null : { id: "space-a" });
        if (sql.includes("SELECT * FROM spaces")) return lag({ id: "space-a", tenant_id: "tenant-a", name: "A", status: "active", config_json: "{}" });
        if (sql.includes("SELECT allow_quota_overage FROM orgs")) return lag({ allow_quota_overage: opts.overage ?? 0 });
        if (sql.includes("SELECT plan_tier FROM orgs")) return lag({ plan_tier: opts.tier ?? "free" });
        if (sql.includes("FROM usage_events")) return lag(() => { if (opts.usageFails) throw new Error("d1 down"); return { total: opts.tokensUsed ?? 0 }; });
        return null;
      } }; } };
    },
  };
  const spaces = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname;
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (path.endsWith("/compact-scope")) return Response.json({ project_id: null, private_scratchpad: false });
    return Response.json({ data: [{ role: "user", content: "hello from the session" }] });
  });
  const env = { PLATFORM_SECRET: SECRET, OPENROUTER_API_KEY: "test-key", PLATFORM_DB: DB, SPACES_WORKER: { fetch: spaces } } as never;
  return { env, spaces, sqls, get maxInFlight() { return maxInFlight; } };
}

async function run(env: never, body: Record<string, unknown> = { goal: "Run a normal task" }) {
  return worker.fetch(new Request("https://agents.test/spaces/space-a/sessions/session-a/agent/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "owner-a", "x-naelao-role": "owner",
      "x-naelao-internal-token": await mintInternalToken(SECRET, "tenant-a"),
    },
    body: JSON.stringify(body),
  }), env, { waitUntil() {}, passThroughException() {} } as never);
}

describe("agent run admission read overlap", () => {
  it("lets an organisation that allows overage keep working past its plan", async () => {
    const response = await run(harness({ tokensUsed: 10_000_000_000, overage: 1 }).env);
    expect(response.status).not.toBe(429);
  });

  it("starts the space, scope, plan and usage reads together and still refuses an exhausted quota", async () => {
    const ctx = harness({ tokensUsed: 10_000_000_000 });
    const response = await run(ctx.env);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error_code: "quota_exceeded" });
    expect(ctx.maxInFlight).toBeGreaterThanOrEqual(4);
    // One plan read for the tier and one for the model gate; the space row is read once.
    expect(ctx.sqls.filter((sql) => sql.includes("SELECT * FROM spaces"))).toHaveLength(1);
  });

  it("keeps the inactive-space refusal first even though the other reads already started", async () => {
    const ctx = harness({ active: false, tokensUsed: 10_000_000_000 });
    const response = await run(ctx.env);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "tenant_suspended" });
  });

  it("derives the goal from the session while the other reads run", async () => {
    const ctx = harness({ tokensUsed: 10_000_000_000 });
    const response = await run(ctx.env, {});
    expect(response.status).toBe(429); // goal resolved ("hello from the session"), quota refused
    const paths = ctx.spaces.mock.calls.map(([request]) => new URL((request as Request).url).pathname);
    expect(paths.some((path) => path.endsWith("/messages"))).toBe(true);
  });

  it("does not refuse a run when the usage read fails (best-effort quota check)", async () => {
    const ctx = harness({ usageFails: true });
    const response = await run(ctx.env);
    expect(response.status).not.toBe(429);
    expect(response.status).not.toBe(403);
  });
});
