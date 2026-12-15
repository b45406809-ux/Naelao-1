import { app } from "../../../workers/router/src/index.js";

export interface RouterRoute { method: string; path: string }

/**
 * Handlers registered on the real router Hono app (including the `/v1` mount). Bare catch-alls
 * (`/*`, `/v1/*`) are middleware (`use("*")`), not routes, so they are excluded.
 */
export function routerRoutes(): RouterRoute[] {
  const routes = (app as unknown as { routes: RouterRoute[] }).routes;
  return routes.filter((route) => route.path !== "/*" && route.path !== "/v1/*" && route.path !== "*");
}

function toRegExp(honoPath: string): RegExp {
  const source = honoPath
    .split("/")
    .map((segment) => (segment === "*" ? ".*" : segment.startsWith(":") ? "[^/]+" : segment.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^${source}$`);
}

/** True when some router route (matching `method` or ALL) serves the concrete path. */
export function routerServes(method: string, path: string): boolean {
  return routerRoutes().some((route) => (route.method === "ALL" || route.method === method.toUpperCase()) && toRegExp(route.path).test(path));
}

/** Like routerServesAnyMethod but only counting routes whose own path has no trailing wildcard proxy. */
export function routerConcreteServes(path: string): boolean {
  return routerRoutes().some((route) => !route.path.endsWith("*") && toRegExp(route.path).test(path));
}

/** Method-agnostic variant for call sites whose HTTP method is not statically known. */
export function routerServesAnyMethod(path: string): boolean {
  return routerRoutes().some((route) => toRegExp(route.path).test(path));
}

import { read } from "./repo";

interface InventoryRoute { worker: string; method: string; path: string }

let inventory: InventoryRoute[] | undefined;
/** Generated worker route table (docs/quality/inventory/routes.json); read-only here. */
export function inventoryRoutes(): InventoryRoute[] {
  inventory ??= (JSON.parse(read("docs/quality/inventory/routes.json")) as { routes: InventoryRoute[] }).routes;
  return inventory;
}

export function pathMatchesPattern(honoPath: string, concrete: string): boolean {
  return toRegExp(honoPath).test(concrete);
}
