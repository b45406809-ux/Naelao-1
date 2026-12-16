#!/usr/bin/env node
// D22.W1 / D22.M3.1 page inventory gate.
// Every apps/*/src/app/**/page.tsx route must have an entry in docs/quality/inventory/ui-routes.json
// with an owner domain, at least one allowed role, and a smoke test path that exists in the repository.
// This script only reads files. It never writes the inventory (lead-owned).
//
// Usage: node infra/scripts/d22-ui-routes.mjs [--inventory <path>] [--root <dir>]
// Exit 0 when every page is covered, 1 when any check fails.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const APPS_DIR = "apps";

// apps/<app>/src/app/<segments>/page.tsx -> "/<segments without route groups>"
export function pageRouteFromFile(app, file) {
  const normalized = file.split(sep).join("/");
  const marker = `apps/${app}/src/app/`;
  const start = normalized.indexOf(marker);
  if (start < 0) throw new Error(`not a page of ${app}: ${file}`);
  const rest = normalized.slice(start + marker.length).replace(/\/?page\.tsx$/, "");
  const segments = rest.split("/").filter((s) => s && !(s.startsWith("(") && s.endsWith(")")));
  return "/" + segments.join("/");
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name === "page.tsx") out.push(full);
  }
  return out;
}

// Lists every page route under apps/*/src/app.
export function discoverPageRoutes(root) {
  const appsRoot = join(root, APPS_DIR);
  const pages = [];
  for (const app of readdirSync(appsRoot).sort()) {
    const appDir = join(appsRoot, app, "src", "app");
    if (!existsSync(appDir) || !statSync(appDir).isDirectory()) continue;
    for (const file of walk(appDir, []).sort()) {
      const rel = relative(root, file).split(sep).join("/");
      pages.push({ app, route: pageRouteFromFile(app, rel), file: rel });
    }
  }
  return pages;
}

// Pure check. `pages` come from discoverPageRoutes; `entries` are ui-routes.json rows;
// `exists(path)` reports whether a repo-relative smoke test path is present.
export function checkUiRoutes({ pages, entries, exists }) {
  const byId = new Map();
  for (const entry of entries ?? []) byId.set(entry.id, entry);
  const failures = [];
  for (const page of pages) {
    const id = `${page.app}:${page.route}`;
    const entry = byId.get(id);
    if (!entry) {
      failures.push({ id, reason: "missing entry" });
      continue;
    }
    if (!entry.ownerDomain) failures.push({ id, reason: "no owner domain" });
    if (!Array.isArray(entry.roles) || entry.roles.length === 0) failures.push({ id, reason: "no roles" });
    if (!entry.smokeTest) failures.push({ id, reason: "no smoke test" });
    else if (!exists(entry.smokeTest)) failures.push({ id, reason: `smoke test missing: ${entry.smokeTest}` });
  }
  return { failures, checked: pages.length };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, "")] = argv[i + 1];
  return args;
}

async function main() {
  const scriptDir = fileURLToPath(new URL(".", import.meta.url));
  const args = parseArgs(process.argv.slice(2));
  const root = args.root ?? join(scriptDir, "..", "..");
  const inventoryPath = args.inventory ?? join(root, "docs/quality/inventory/ui-routes.json");
  if (!existsSync(inventoryPath)) {
    console.error(`ui-routes inventory missing: ${inventoryPath}`);
    process.exit(1);
  }
  const inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
  const pages = discoverPageRoutes(root);
  const result = checkUiRoutes({
    pages,
    entries: inventory.routes ?? [],
    exists: (path) => existsSync(join(root, path)),
  });
  for (const failure of result.failures) console.error(`${failure.id}: ${failure.reason}`);
  console.log(`ui-routes: ${result.checked} pages checked, ${result.failures.length} failure(s)`);
  process.exit(result.failures.length === 0 ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
