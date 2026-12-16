import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateRouteBudgets, ROUTE_JS_BUDGET_GZ_BYTES, routeFirstLoadBytes, validateLighthouseBudget } from "../../apps/shell/scripts/check-budgets.mjs";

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
});
