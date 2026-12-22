import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error plain ESM script without types
import { compare, preparedStatements, REPO_ROOT, scan, tenantTables, unscoped } from "../../infra/scripts/check-tenant-predicates.mjs";

// D14.M6.1: no new D1 statement on a tenant table may leave the tenant out. Older ones are a baseline that only shrinks.
describe("D14-16 tenant predicates", () => {
  it("flags a statement on a tenant table that names no tenant", () => {
    const tables: Set<string> = tenantTables();
    expect(tables.has("spaces")).toBe(true);
    const [bad, good] = preparedStatements('db.prepare("SELECT * FROM spaces WHERE id = ?"); db.prepare<Row>(`SELECT * FROM spaces WHERE id = ? AND tenant_id = ?`)');
    expect(unscoped(bad, tables)).toBe(true);
    expect(unscoped(good, tables)).toBe(false);
  });

  it("finds nothing beyond the baseline in workers", () => {
    const baseline = JSON.parse(readFileSync(join(REPO_ROOT, "infra/scripts/tenant-predicate-baseline.json"), "utf8"));
    expect(compare(scan(), baseline)).toEqual([]);
  });
});
