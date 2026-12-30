import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
// @ts-expect-error mjs script without type declarations
import { discoverPageRoutes, checkUiRoutes, pageRouteFromFile } from "../../infra/scripts/d22-ui-routes.mjs";

// D22.W1 / D22.M3.1: every page.tsx route must appear in ui-routes.json with owner domain, roles and a
// smoke test that exists. Failure fixtures show each rule fails independently.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

type Entry = { id: string; app: string; route: string; ownerDomain: string; roles: string[]; smokeTest: string };

const pages = [
  { app: "shell", route: "/p/[slug]/bots", file: "apps/shell/src/app/p/[slug]/(shell)/bots/page.tsx" },
  { app: "shell", route: "/p/[slug]/login", file: "apps/shell/src/app/p/[slug]/login/page.tsx" },
];

const entryFor = (page: { app: string; route: string }, smokeTest = "tests/e2e/smoke.spec.ts"): Entry => ({
  id: `${page.app}:${page.route}`,
  app: page.app,
  route: page.route,
  ownerDomain: "D22",
  roles: ["owner"],
  smokeTest,
});

const alwaysExists = () => true;

describe("D22.M3.1 page inventory gate", () => {
  it("maps a page file to its route, dropping route groups", () => {
    expect(pageRouteFromFile("shell", "apps/shell/src/app/p/[slug]/(shell)/bots/page.tsx")).toBe(
      "/p/[slug]/bots",
    );
    expect(pageRouteFromFile("shell", "apps/shell/src/app/page.tsx")).toBe("/");
  });

  it("discovers every page.tsx in the repository", () => {
    const found = discoverPageRoutes(ROOT);
    expect(found.length).toBeGreaterThanOrEqual(20);
    expect(found.some((p: { app: string; route: string }) => p.app === "shell" && p.route === "/p/[slug]/login")).toBe(true);
    // Every signed-in page of the app is one page that opens the right session.
    expect(found.some((p: { app: string; route: string }) => p.app === "shell" && p.route === "/p/[slug]/[[...path]]")).toBe(true);
  });

  it("passes when every page has an entry with owner, roles and an existing smoke test", () => {
    const result = checkUiRoutes({ pages, entries: pages.map((p) => entryFor(p)), exists: alwaysExists });
    expect(result.failures).toEqual([]);
  });

  it("fails a page that has no ui-routes entry", () => {
    const result = checkUiRoutes({ pages, entries: [entryFor(pages[0])], exists: alwaysExists });
    expect(result.failures).toEqual([{ id: "shell:/p/[slug]/login", reason: "missing entry" }]);
  });

  it("fails an entry without a smoke test", () => {
    const entries = [entryFor(pages[0]), { ...entryFor(pages[1]), smokeTest: "" }];
    const result = checkUiRoutes({ pages, entries, exists: alwaysExists });
    expect(result.failures).toEqual([{ id: "shell:/p/[slug]/login", reason: "no smoke test" }]);
  });

  it("fails a smoke test path that does not exist", () => {
    const entries = [entryFor(pages[0]), entryFor(pages[1], "tests/e2e/gone.spec.ts")];
    const result = checkUiRoutes({
      pages,
      entries,
      exists: (path: string) => path !== "tests/e2e/gone.spec.ts",
    });
    expect(result.failures).toEqual([{ id: "shell:/p/[slug]/login", reason: "smoke test missing: tests/e2e/gone.spec.ts" }]);
  });

  it("fails an entry missing owner domain or roles", () => {
    const entries = [entryFor(pages[0]), { ...entryFor(pages[1]), ownerDomain: "", roles: [] }];
    const result = checkUiRoutes({ pages, entries, exists: alwaysExists });
    expect(result.failures.map((f: { reason: string }) => f.reason).sort()).toEqual(["no owner domain", "no roles"]);
  });

  it("the repository inventory covers every discovered page once the lead writes ui-routes.json", () => {
    const path = join(ROOT, "docs/quality/inventory/ui-routes.json");
    if (!existsSync(path)) return; // inventory file is lead-owned; gate CLI enforces it in CI
    const data = JSON.parse(readFileSync(path, "utf8")) as { routes: Entry[] };
    const result = checkUiRoutes({ pages: discoverPageRoutes(ROOT), entries: data.routes, exists: (p: string) => existsSync(join(ROOT, p)) });
    expect(result.failures).toEqual([]);
  });
});
