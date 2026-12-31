import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateRouteBudgets, KNOWN_OVER_BUDGET, ROUTE_JS_BUDGET_GZ_BYTES, routeFirstLoadBytes, validateLighthouseBudget } from "../../apps/shell/scripts/check-budgets.mjs";

// D22.W13 / D22.M6.2: performance budgets are enforced by a script and a Lighthouse budget file.
const SHELL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/shell");

describe("D22.W13 performance budgets", () => {
  it("the shipped Lighthouse budget file is valid and bounds script weight at 200 KB", () => {
    const doc = JSON.parse(readFileSync(join(SHELL, "perf/lighthouse-budget.json"), "utf8"));
    expect(validateLighthouseBudget(doc)).toEqual([]);
    expect(ROUTE_JS_BUDGET_GZ_BYTES).toBe(200 * 1024);
  });

  it("rejects a budget file with an unknown metric, a missing script budget or an oversized script budget", () => {
    const bad = [{ path: "/*", resourceSizes: [{ resourceType: "script", budget: 900 }], timings: [{ metric: "fps", budget: 1 }] }];
    const problems = validateLighthouseBudget(bad);
    expect(problems.some((p: string) => p.includes("unknown metric fps"))).toBe(true);
    expect(problems.some((p: string) => p.includes("script budget must exist"))).toBe(true);
    expect(validateLighthouseBudget([{ path: "/*", resourceSizes: [{ resourceType: "image", budget: 1 }] }]).length).toBeGreaterThan(0);
    expect(validateLighthouseBudget([])).toEqual(["budget file must be a non-empty array"]);
  });

  it("flags only the routes whose gzipped first-load JS exceeds the budget", () => {
    const over = evaluateRouteBudgets([
      { route: "/a", bytes: 100 },
      { route: "/b", bytes: ROUTE_JS_BUDGET_GZ_BYTES + 1 },
    ]);
    expect(over).toEqual([{ route: "/b", bytes: ROUTE_JS_BUDGET_GZ_BYTES + 1, budget: ROUTE_JS_BUDGET_GZ_BYTES }]);
  });

  it("reports no route data when there is no build to measure", async () => {
    expect(routeFirstLoadBytes(join(SHELL, "no-such-build-dir"))).toBeNull();
  });

  it("holds a route already over budget to its recorded ceiling, so it cannot grow", () => {
    const route = "/p/[slug]/(shell)/[[...path]]/page";
    const ceiling = KNOWN_OVER_BUDGET[route]!;
    expect(ceiling).toBeGreaterThan(ROUTE_JS_BUDGET_GZ_BYTES);
    expect(evaluateRouteBudgets([{ route, bytes: ceiling }])).toEqual([]);
    expect(evaluateRouteBudgets([{ route, bytes: ceiling + 1 }])).toEqual([{ route, bytes: ceiling + 1, budget: ceiling }]);
    expect(Object.keys(KNOWN_OVER_BUDGET)).toEqual([route]);
  });

  it("does not pass a build it could not read", () => {
    const dir = mkdtempSync(join(tmpdir(), "budgets-"));
    writeFileSync(join(dir, "app-build-manifest.json"), JSON.stringify({ pages: {} }));
    expect(() => routeFirstLoadBytes(dir)).toThrow(/no routes/);
    writeFileSync(join(dir, "app-build-manifest.json"), JSON.stringify({ pages: { "/a/page": ["static/chunks/gone.js"] } }));
    expect(() => routeFirstLoadBytes(dir)).toThrow(/gone\.js/);
  });
});
