import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";

const secret = "deferred-price-review-route-secret";

function harness() {
  const calls: Array<{ name: string; request: Request }> = [];
  const env = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ first: async () => {
      if (sql.includes("FROM spaces")) return { id: values[0] };
      if (sql.includes("FROM projects")) return values[0] === "project-a" ? { id: values[0] } : null;
      return null;
    } }) }) },
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => {
      calls.push({ name, request });
      return Response.json({ items: [{ run_id: "run-a", reason: "generation_id_missing" }] });
    } }) },
  } as never;
  return { env, calls };
}

describe("deferred price review route", () => {
  it("requires internal auth and forwards to the validated project actor", async () => {
    const { env, calls } = harness();
    const path = "/internal/billing/deferred-price-reviews?space_id=space-a&project_id=project-a&limit=25";
    expect((await app.request(path, { method: "GET" }, env)).status).toBe(403);
    const response = await app.request(path, { method: "GET", headers: {
      "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    } }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ run_id: "run-a" }] });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.request.url).search).toBe("?limit=25");
    expect(calls[0]!.request.headers.get("x-naelao-tenant-id")).toBe("tenant-a");
    expect(new URL(calls[0]!.request.url).pathname).toBe("/internal/billing/deferred-price-reviews");
  });

  it("rejects a Project outside the requested Space and tenant", async () => {
    const { env, calls } = harness();
    const response = await app.request("/internal/billing/deferred-price-reviews?space_id=space-a&project_id=foreign", {
      method: "GET", headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
    }, env);
    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
  });
});
