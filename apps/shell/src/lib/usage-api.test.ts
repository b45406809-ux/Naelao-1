import { afterEach, describe, expect, it, vi } from "vitest";
import { getSpaceUsage } from "./usage-api";

afterEach(() => vi.unstubAllGlobals());

describe("getSpaceUsage window response", () => {
  it("reads the active Space usage endpoint and preserves window values", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      totals: { cost_credits: 12, events: 2, unpriced_events: 0 },
      window_usage: { as_of: "2026-12-08T10:00:00Z", windows: [
        { window: "5h", status: "available", used_micros: 750_000, held_micros: 100_000, limit_micros: 1_000_000, resets_at: "2026-12-08T11:00:00Z" },
      ] },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await getSpaceUsage("space fixture/1", { sessionToken: "synthetic-token", endUserId: "synthetic-user" }, "month");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/spaces\/space%20fixture%2F1\/usage\?from=.*&to=/);
    expect(options.cache).toBe("no-store");
    expect(new Headers(options.headers).get("Authorization")).toBe("Bearer synthetic-token");
    expect(result.window_usage.windows[0]).toMatchObject({ used_micros: 750_000, held_micros: 100_000, limit_micros: 1_000_000 });
    expect(result.window_usage.windows[1]?.status).toBe("unavailable");
  });
});
