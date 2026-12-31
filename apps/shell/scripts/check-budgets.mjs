// D22.W13 / D22.M6.2: performance budget check. Two parts:
//  1. Bundle: per-route first-load JS (gzipped) from the Next build manifest must stay under ROUTE_JS_BUDGET_GZ_BYTES.
//  2. Lighthouse: perf/lighthouse-budget.json must be well formed (the CI Lighthouse step consumes it on staging).
// Usage: node scripts/check-budgets.mjs [--build-dir .next] [--require-build]
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Proposed in D22.M6.2: per-route JS <= 200 KB gzip first load.
export const ROUTE_JS_BUDGET_GZ_BYTES = 200 * 1024;

const RESOURCE_TYPES = new Set(["script", "stylesheet", "image", "font", "total", "third-party"]);
const TIMING_METRICS = new Set([
  "interactive", "first-contentful-paint", "largest-contentful-paint", "total-blocking-time", "cumulative-layout-shift",
]);

// Ruling (2026-12-31, D22.W13): the main signed-in route was about 308 KB when the budget was first enforced. It is held
// at this ceiling so it cannot grow; the 200 KB target stays open. Lower it as panels are loaded on demand, and delete
// the entry once the route fits. Never raise it or add a route without recording why.
export const KNOWN_OVER_BUDGET = { "/p/[slug]/(shell)/[[...path]]/page": 312 * 1024 };

// routes: [{ route, bytes }] where bytes is the gzipped first-load JS for that route.
export function evaluateRouteBudgets(routes, budget = ROUTE_JS_BUDGET_GZ_BYTES) {
  return routes.map((r) => ({ route: r.route, bytes: r.bytes, budget: KNOWN_OVER_BUDGET[r.route] ?? budget }))
    .filter((r) => r.bytes > r.budget);
}

// Lighthouse CI budget file (the format `budgets` accepts). Returns a list of problems; empty means valid.
export function validateLighthouseBudget(doc) {
  const problems = [];
  if (!Array.isArray(doc) || doc.length === 0) return ["budget file must be a non-empty array"];
  for (const [i, entry] of doc.entries()) {
    if (typeof entry.path !== "string" || !entry.path.startsWith("/")) problems.push(`entry ${i}: path must start with /`);
    for (const size of entry.resourceSizes ?? []) {
      if (!RESOURCE_TYPES.has(size.resourceType)) problems.push(`entry ${i}: unknown resourceType ${size.resourceType}`);
      if (!(size.budget > 0)) problems.push(`entry ${i}: ${size.resourceType} budget must be positive`);
    }
    for (const timing of entry.timings ?? []) {
      if (!TIMING_METRICS.has(timing.metric)) problems.push(`entry ${i}: unknown metric ${timing.metric}`);
      if (!(timing.budget > 0)) problems.push(`entry ${i}: ${timing.metric} budget must be positive`);
    }
    const scriptBudget = (entry.resourceSizes ?? []).find((s) => s.resourceType === "script");
    if (!scriptBudget || scriptBudget.budget * 1024 > ROUTE_JS_BUDGET_GZ_BYTES) {
      problems.push(`entry ${i}: script budget must exist and stay within ${ROUTE_JS_BUDGET_GZ_BYTES / 1024} KB`);
    }
  }
  return problems;
}

// Route first-load JS from a Next build dir: app-build-manifest.json maps route -> chunk files under .next/.
export function routeFirstLoadBytes(buildDir) {
  const manifestPath = join(buildDir, "app-build-manifest.json");
  if (!existsSync(manifestPath)) return null;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const shared = new Set(manifest.pages?.["/_app"] ?? []);
  const pages = Object.entries(manifest.pages ?? {});
  if (pages.length === 0) throw new Error(`no routes in ${manifestPath}`);
  return pages
    .filter(([route]) => route !== "/_app")
    .map(([route, files]) => {
      const unique = new Set([...shared, ...files].filter((f) => f.endsWith(".js")));
      let bytes = 0;
      // A listed chunk that is missing throws, so a half-read build never passes.
      for (const file of unique) bytes += gzipSync(readFileSync(join(buildDir, file)), { level: 9 }).length;
      return { route, bytes };
    });
}

const here = dirname(fileURLToPath(import.meta.url));

export function main(argv = process.argv.slice(2)) {
  const buildArg = argv.indexOf("--build-dir");
  const buildDir = resolve(buildArg >= 0 ? argv[buildArg + 1] : join(here, "..", ".next"));
  const requireBuild = argv.includes("--require-build");
  let failed = false;

  const budgetPath = join(here, "..", "perf", "lighthouse-budget.json");
  const problems = validateLighthouseBudget(JSON.parse(readFileSync(budgetPath, "utf8")));
  if (problems.length) { console.error(`FAIL lighthouse budget: ${problems.join("; ")}`); failed = true; }
  else console.log("ok lighthouse budget file is valid");

  const routes = routeFirstLoadBytes(buildDir);
  if (routes === null) {
    if (requireBuild) { console.error(`FAIL no build at ${buildDir}`); failed = true; }
    else console.log(`skip route bundle check: no build at ${buildDir}`);
  } else {
    const over = evaluateRouteBudgets(routes);
    for (const r of over) console.error(`FAIL ${r.route} first-load ${r.bytes} B gz > ${r.budget} B`);
    if (over.length) failed = true;
    else console.log(`ok ${routes.length} routes within budget`);
    for (const r of routes) console.log(`  ${r.bytes} B gz ${r.route}${r.bytes > ROUTE_JS_BUDGET_GZ_BYTES ? ` (over the ${ROUTE_JS_BUDGET_GZ_BYTES} B target)` : ""}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
