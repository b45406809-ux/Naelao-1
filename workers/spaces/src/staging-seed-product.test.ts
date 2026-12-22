import { describe, expect, it, vi } from "vitest";
import app from "./index.js";
import { seedStagingProductPersonas } from "./staging-seed-product.js";

const token = "t".repeat(40);
function db() {
  const calls: Array<{ sql: string; args: unknown[] }> = [];
  return { calls, db: { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ run: async () => { calls.push({ sql, args }); return { meta: { changes: 1 } }; } }) }) } as unknown as D1Database };
}

describe("D01.W10 product personas", () => {
  it("seeds each product persona with its state and role", async () => {
    const { calls, db: fake } = db();
    const personas = await seedStagingProductPersonas(fake, "run1", "product-1", "org-1", token);
    expect(personas.map(p => p.id)).toEqual(["anon", "unverified", "verified", "space-owner", "space-admin", "space-member", "space-viewer", "suspended", "erased"]);
    expect(personas.filter(p => p.role).map(p => p.role)).toEqual(["owner", "admin", "member", "viewer"]);
    const users = calls.filter(c => c.sql.includes("INTO product_end_users"));
    expect(users).toHaveLength(8);
    // verified, suspended and erased flags, in that order
    const flags = Object.fromEntries(users.map(c => [String(c.args[1]).split("-").slice(2, -1).join("-"), c.args.slice(-3)]));
    expect(flags.unverified).toEqual([0, 0, 0]);
    expect(flags.verified).toEqual([1, 0, 0]);
    expect(flags.suspended).toEqual([1, 1, 0]);
    expect(flags.erased).toEqual([1, 0, 1]);
    // The same run derives the same password, so a rerun hands out working credentials.
    const again = await seedStagingProductPersonas(db().db, "run1", "product-1", "org-1", token);
    expect(again.map(p => p.password)).toEqual(personas.map(p => p.password));
  });

  it("is absent outside staging and without the token", async () => {
    const prepare = vi.fn();
    const call = (environment: string, header: string) => app.fetch(new Request("http://spaces/internal/staging/seed", { method: "POST", body: JSON.stringify({ run_id: "run1", product_id: "p" }), headers: { "x-naelao-staging-seed-token": header } }),
      { ENVIRONMENT: environment, STAGING_SEED_TOKEN: token, PLATFORM_SECRET: "s", JWT_SECRET: "j", PLATFORM_DB: { prepare } } as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never);
    expect((await call("production", token)).status).toBe(404);
    expect((await call("staging", "x".repeat(40))).status).toBe(404);
    expect(prepare).not.toHaveBeenCalled();
  });
});
