// @ts-expect-error the Worker build has no Node types; vitest runs from the package directory
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSyntheticChecks, runSyntheticCycle } from "./index";

const api = "https://api.example.test";
const ok = async () => new Response("ok");
type Write = { sql: string; values: unknown[] };

function fakeDb(scheduler: { overdue: number; recent: number } | null, writes: Write[] = []) {
  return {
    prepare: (sql: string) => ({
      run: async () => undefined,
      bind: (...values: unknown[]) => ({
        run: async () => { writes.push({ sql, values }); },
        first: async () => sql.includes("FROM scheduled_jobs") ? scheduler : null,
      }),
    }),
  } as never;
}

const binding = (seen: Request[], status: (url: string) => number) => ({
  fetch: async (input: RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    seen.push(request);
    return new Response("", { status: status(request.url) });
  },
}) as never;

describe("status component probes", () => {
  it("adds the sign-in probe only where it is configured", () => {
    expect(buildSyntheticChecks(api).map((check) => check.name)).toEqual(["router_health", "platform_dependencies"]);
    expect(buildSyntheticChecks(api, undefined, true)).toContainEqual(
      expect.objectContaining({ name: "sign_in", url: `${api}/v1/auth/login`, method: "POST", expect: 401 }));
  });

  it("records all six components, signing in through the router and reaching chat through its binding", async () => {
    const router: Request[] = [];
    const agents: Request[] = [];
    const results = await runSyntheticCycle({
      PLATFORM_DB: fakeDb({ overdue: 0, recent: 0 }), PLATFORM_API_URL: api, SHELL_URL: "https://shell.example.test",
      SIGN_IN_PROBE: "true", SCHEDULER_PROBE: "true",
      ROUTER: binding(router, (url) => url.endsWith("/login") ? 401 : 200), AGENTS_WORKER: binding(agents, () => 200),
    }, ok);
    expect(Object.fromEntries(results.map((r) => [r.check_name, r.success]))).toEqual({
      router_health: true, shell_page: true, sign_in: true, chat_service: true, scheduled_jobs: true, platform_dependencies: true,
    });
    const signIn = router.find((request) => request.url.endsWith("/v1/auth/login"))!;
    expect(signIn.method).toBe("POST");
    expect(signIn.headers.get("content-type")).toBe("application/json");
    expect(await signIn.json()).toEqual({ email: "synthetic-probe@example.invalid", password: "not-a-real-password" });
    expect(agents.map((request) => [request.method, request.url])).toEqual([["GET", "http://agents/health"]]);
  });

  it.each([200, 429, 503])("counts a sign-in answered with %s as failed", async (status) => {
    const results = await runSyntheticCycle({ PLATFORM_DB: fakeDb(null), PLATFORM_API_URL: api, SIGN_IN_PROBE: "true" },
      async () => new Response("", { status }));
    expect(results.find((r) => r.check_name === "sign_in")?.success).toBe(false);
  });

  it.each([[1, 0, false], [1, 1, true], [0, 0, true]])("scheduler with overdue=%s recent=%s is healthy=%s", async (overdue, recent, healthy) => {
    const results = await runSyntheticCycle({ PLATFORM_DB: fakeDb({ overdue, recent }), PLATFORM_API_URL: api, SCHEDULER_PROBE: "true" }, ok);
    expect(results.find((r) => r.check_name === "scheduled_jobs")?.success).toBe(healthy);
  });

  it("fails the scheduler check when its state cannot be read", async () => {
    const results = await runSyntheticCycle({ PLATFORM_DB: fakeDb(null), PLATFORM_API_URL: api, SCHEDULER_PROBE: "true" }, ok);
    expect(results.find((r) => r.check_name === "scheduled_jobs")).toMatchObject({ success: false, error: "scheduler_state_missing" });
  });

  it("keeps a daily total per check for the status page", async () => {
    const writes: Write[] = [];
    await runSyntheticCycle({ PLATFORM_DB: fakeDb(null, writes), PLATFORM_API_URL: api },
      async (input) => new Response("", { status: String(input).endsWith("/health") ? 200 : 503 }));
    const daily = writes.filter((w) => w.sql.includes("INSERT INTO synthetic_daily"));
    const day = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
    expect(daily.map((w) => w.values.slice(0, 4))).toEqual([
      ["router_health", day, 1, 1], ["platform_dependencies", day, 0, 0],
    ]);
  });

  it("turns the new probes on in staging only", () => {
    const toml = String(readFileSync("wrangler.toml", "utf8"));
    const staging = toml.slice(toml.indexOf("[env.staging]"), toml.indexOf("[env.production]"));
    expect(staging).toContain('SIGN_IN_PROBE = "true"');
    expect(staging).toContain('SCHEDULER_PROBE = "true"');
    expect(staging).toContain('service = "naelao-agents-staging"');
    expect(toml.slice(toml.indexOf("[env.production]"))).not.toContain("PROBE");
  });
});
