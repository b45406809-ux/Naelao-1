import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";

const secret = "space-usage-test";
function env(role: string | null) {
  const db = { prepare() { return { bind() { return { async first() { return role ? { role } : null; } }; } }; } } as unknown as D1Database;
  const billing = { fetch: vi.fn(async (_request: Request) => Response.json({ totals: { cost_credits: 1, events: 1 },
    window_usage: { as_of: "2026-12-09T00:00:00.000Z", windows: [{ window: "day", status: "unavailable", used_micros: null, limit_micros: null, resets_at: null }] } })) };
  return { PLATFORM_DB: db, PLATFORM_SECRET: secret, BILLING_WORKER: billing };
}
async function get(e: ReturnType<typeof env>, spaceId = "space-1") {
  return worker.fetch(new Request(`https://spaces.test/spaces/${spaceId}/usage?from=2026-11-01&tenant_id=evil`, { headers: {
    "x-naelao-tenant-id": "tenant-1", "x-naelao-role": "product_end_user", "x-naelao-user-id": "u1", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1") } }), e as never, {} as never);
}
describe("GET /spaces/:spaceId/usage", () => {
  it("refuses non-members and plain members", async () => {
    for (const role of [null, "member", "viewer"]) {
      const e = env(role);
      expect((await get(e)).status).toBe(403);
      expect(e.BILLING_WORKER.fetch).not.toHaveBeenCalled();
    }
  });
  it("admin gets the summary scoped to its tenant and the path Space only", async () => {
    const e = env("admin");
    expect((await get(e, "space-1")).status).toBe(200);
    const url = new URL(e.BILLING_WORKER.fetch.mock.calls[0]![0].url);
    expect(url.searchParams.get("tenant_id")).toBe("tenant-1");
    expect(url.searchParams.get("space_id")).toBe("space-1");
    const result = await (await get(env("admin"), "space-1")).json() as { window_usage?: unknown };
    expect(result.window_usage).toEqual({ as_of: "2026-12-09T00:00:00.000Z", windows: [
      { window: "day", status: "unavailable", used_micros: null, limit_micros: null, resets_at: null },
    ] });
  });
});
