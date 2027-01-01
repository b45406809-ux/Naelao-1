import { describe, expect, it, vi } from "vitest";
import { verifyInternalRequest } from "@naelao/http";
import { recordWebSearchCost, TAVILY_SEARCH_COST_MICROS } from "./web-search-usage.js";

const SECRET = "test-platform-secret";
const scope = { tenantId: "tenant-1", spaceId: "space-1" };

describe("web search cost (D21-09)", () => {
  it("records what the search costs us and charges nobody", async () => {
    let sent: Request | undefined;
    const BILLING_WORKER = { fetch: async (request: Request) => { sent = request; return Response.json({}, { status: 201 }); } };
    await recordWebSearchCost({ BILLING_WORKER: BILLING_WORKER as unknown as Fetcher, PLATFORM_SECRET: SECRET }, scope,
      TAVILY_SEARCH_COST_MICROS);
    expect(new URL(sent!.url).pathname).toBe("/billing/usage");
    expect(await verifyInternalRequest(sent!.clone(), "tenant-1", SECRET)).toBe(true);
    expect(await sent!.json()).toMatchObject({ event_type: "web_search", space_id: "space-1", provider: "tavily",
      provider_cost_micros: 8_000, charge_micros: 0, decision: "not_billable" });
  });

  it("never fails the search when billing is down", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const BILLING_WORKER = { fetch: async () => { throw new Error("down"); } };
    await expect(recordWebSearchCost({ BILLING_WORKER: BILLING_WORKER as unknown as Fetcher, PLATFORM_SECRET: SECRET }, scope, 1))
      .resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
