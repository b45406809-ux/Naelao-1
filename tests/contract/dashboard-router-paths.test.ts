import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../apps/dashboard/src/lib/api";
import { callPathLiterals, concretePath, read, sourceFiles } from "./helpers/repo";
import { routerConcreteServes, routerServesAnyMethod } from "./helpers/router-routes";

// D-001: the dashboard called bare paths (/auth/login, /spaces, /billing/...) but the router only
// serves /v1/*, so every login/reset/billing call returned "Route not found". Contract: the URL that
// the REAL dashboard `apiFetch` puts on the wire, for every literal path the dashboard passes to it,
// must be served by a route registered on the REAL router app. Renaming either side fails here.

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

async function wirePath(path: string): Promise<string> {
  let seen = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seen = new URL(String(input)).pathname;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await apiFetch(path);
  return seen;
}

const dashboardFiles = sourceFiles("apps/dashboard/src");
const calls = dashboardFiles.flatMap((file) =>
  callPathLiterals(read(file), ["apiFetch"]).literals
    .filter(({ literal }) => literal.startsWith("/"))
    .map(({ literal, line }) => ({ file, line, path: concretePath(literal) })),
);

describe("dashboard apiFetch paths resolve to router routes (D-001)", () => {
  it("finds the dashboard's call sites (guards against the scanner silently matching nothing)", () => {
    expect(calls.length).toBeGreaterThan(40);
    expect(new Set(calls.map((c) => c.path)).has("/auth/login")).toBe(true);
  });

  it("every apiFetch literal, as sent on the wire, is served by the router", async () => {
    const unresolved: string[] = [];
    for (const call of calls) {
      const wire = await wirePath(call.path);
      if (!routerServesAnyMethod(wire)) unresolved.push(`${call.file}:${call.line} ${call.path} -> ${wire}`);
    }
    expect(unresolved).toEqual([]);
  });

  it("an unversioned path is NOT a router route (so the /v1 prefix is load-bearing)", () => {
    for (const bare of ["/auth/login", "/spaces", "/billing/checkout", "/me/preferences"]) {
      expect(routerServesAnyMethod(bare)).toBe(false);
      expect(routerServesAnyMethod(`/v1${bare}`)).toBe(true);
    }
  });

  it("direct fetch() calls in the dashboard that name /v1 or /health hit real routes", () => {
    const direct = dashboardFiles.flatMap((file) =>
      [...read(file).matchAll(/\$\{[^}]*\}(\/(?:v1\/|health)[A-Za-z0-9/_-]*)/g)].map((m) => ({ file, path: m[1] as string })),
    );
    expect(direct.length).toBeGreaterThan(0);
    for (const { file, path } of direct) expect(routerServesAnyMethod(path), `${file} ${path}`).toBe(true);
  });
});

describe("dashboard call coverage", () => {
  it("records how many literal paths are pinned to a concrete router route vs only a wildcard proxy", async () => {
    let concrete = 0;
    let proxied = 0;
    for (const call of calls) (routerConcreteServes(await wirePath(call.path)) ? concrete++ : proxied++);
    // Wildcard-proxied paths (/spaces/*, /builder/*, /evals/*) are only verified up to the router;
    // the downstream worker's route table is not fully captured by routes.json (eval worker, auth
    // worker are absent/partial), so this is reported, not asserted, per spec 8.6 contract coverage.
    expect(concrete + proxied).toBe(calls.length);
    expect(concrete).toBeGreaterThan(0);
  });
});
