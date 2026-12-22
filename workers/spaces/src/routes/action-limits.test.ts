import { mintInternalToken } from "@naelao/http";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

const roles: Record<string, string> = { olive: "owner", adam: "admin" };
vi.mock("../space-auth.js", () => ({
  requireSpaceMembership: () => async (_c: unknown, next: () => Promise<void>) => next(),
  resolveEndUserSpaceRole: async (_db: unknown, _space: string, user: string) => roles[user] ?? null,
}));
import { registerActionLimitRoutes } from "./action-limits.js";

function harness() {
  let limits: string | undefined;
  const revisions: unknown[][] = [];
  const statement = (sql: string) => {
    let args: unknown[] = [];
    const run = () => { if (sql.startsWith("INSERT INTO space_action_limits ")) limits = String(args[2]); else revisions.push(args); };
    const api = { bind: (...next: unknown[]) => { args = next; return api; }, first: async () => (limits ? { limits_json: limits } : null), run };
    return api;
  };
  const env = { PLATFORM_SECRET: "secret", PLATFORM_DB: { prepare: statement, batch: async (all: Array<{ run(): void }>) => { all.forEach((item) => item.run()); return []; } } };
  const app = new Hono<{ Bindings: typeof env }>();
  registerActionLimitRoutes(app as never);
  const put = async (user: string, next: unknown, confirm = false, role = "product_end_user") => app.request("/spaces/s/action-limits", {
    method: "PUT", body: JSON.stringify({ limits: next, confirm_loosening: confirm }),
    headers: { "x-naelao-tenant-id": "t", "x-naelao-user-id": user, "x-naelao-role": role, "x-naelao-internal-token": await mintInternalToken("secret", "t") },
  }, env);
  return { put, revisions, stored: () => limits };
}

describe("D14.M1.4 limit changes", () => {
  it("tightens at once, and loosens only with the owner's confirmation, recording each change", async () => {
    const h = harness();
    expect((await h.put("adam", { maxAmountMinor: 100, currency: "usd" })).status).toBe(200);
    expect((await h.put("adam", { maxAmountMinor: 200, currency: "USD" }, true)).status).toBe(403);
    expect((await h.put("olive", { maxAmountMinor: 200, currency: "USD" })).status).toBe(409);
    expect(h.stored()).toContain("100");
    expect((await h.put("olive", { maxAmountMinor: 200, currency: "USD" }, true)).status).toBe(200);
    expect(h.stored()).toContain("200");
    expect(h.revisions).toHaveLength(2);
    expect(h.revisions[1]).toContain("olive");
  });
  it("refuses non-human callers and unknown fields", async () => {
    const h = harness();
    expect((await h.put("olive", {}, true, "agent")).status).toBe(403);
    expect((await h.put("olive", { surprise: 1 }, true)).status).toBe(400);
    expect((await h.put("olive", { quietHours: { start: "25:00", end: "01:00" } }, true)).status).toBe(400);
  });
});
