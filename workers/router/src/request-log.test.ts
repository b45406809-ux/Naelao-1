import { afterEach, describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import router, { type Env } from "./index";

// D19.M1.1: the router's request log line carries the same trace id as the downstream call.

const secret = "request-log-router-test-secret";
const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;
const incoming = "4bf92f3577b34da6a3ce929d0e0e4736";

async function call(headers: Record<string, string>) {
  const logged = vi.spyOn(console, "log").mockImplementation(() => {});
  const downstream: Array<string | null> = [];
  const env = {
    ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB,
    SPACES_WORKER: { fetch: async (request: Request) => { downstream.push(request.headers.get("traceparent")); return Response.json({}); } },
  } as unknown as Env;
  const token = await signJwt({ sub: "u1", tid: "t1", email: "a@b.test", role: "owner", scopes: [] }, secret);
  const response = await router.fetch!(
    new Request("https://router.test/v1/spaces?q=private", { headers: { authorization: `Bearer ${token}`, ...headers } }) as never,
    env, {} as ExecutionContext,
  );
  const lines = logged.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("router_request"));
  return { response, lines, entry: JSON.parse(lines[0] ?? "{}") as Record<string, unknown>, downstreamTrace: downstream[0]?.split("-")[1] };
}

describe("router request log (D19.8.4)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs the incoming trace id, which the downstream call also carries", async () => {
    const { response, lines, entry, downstreamTrace } = await call({ traceparent: `00-${incoming}-00f067aa0ba902b7-01`, "x-request-id": "req-1" });
    expect(lines).toHaveLength(1);
    expect(entry).toMatchObject({ event: "router_request", trace_id: incoming, request_id: "req-1", method: "GET", status: response.status });
    expect(downstreamTrace).toBe(incoming);
    expect(lines[0]).not.toContain("private");
  });

  it.each([{}, { traceparent: "garbage" }])("mints one trace id for the log and the downstream call (%o)", async (headers) => {
    const { entry, downstreamTrace } = await call(headers as Record<string, string>);
    expect(entry.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(downstreamTrace).toBe(entry.trace_id);
  });
});
