#!/usr/bin/env node
// D14-16 (master spec D14.M6.1): every D1 statement on a tenant table names the tenant. A statement that reaches
// the tenant through a joined or previously verified row is listed, per file, in tenant-predicate-baseline.json.
// The baseline is a ratchet: a file may not gain unnamed statements, and a removed one must lower its count.
//
// Usage: node infra/scripts/check-tenant-predicates.mjs [--update]

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
const BASELINE = join(SCRIPT_DIR, "tenant-predicate-baseline.json");
const TENANT_COLUMN = /\b(tenant_id|org_id)\b/i;

/** Tables that carry a tenant column, read from the D1 migrations. */
export function tenantTables(root = REPO_ROOT) {
  const tables = new Set();
  const directory = join(root, "infra/migrations");
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(directory, file), "utf8").replace(/--[^\n]*/g, "");
    for (const match of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+["`]?(\w+)["`]?\s*\(([\s\S]*?)\)\s*;/gi))
      if (TENANT_COLUMN.test(match[2])) tables.add(match[1].toLowerCase());
    for (const match of sql.matchAll(/ALTER TABLE\s+["`]?(\w+)["`]?\s+ADD(?: COLUMN)?\s+(tenant_id|org_id)\b/gi))
      tables.add(match[1].toLowerCase());
    for (const match of sql.matchAll(/ALTER TABLE\s+["`]?(\w+)["`]?\s+RENAME TO\s+["`]?(\w+)/gi))
      if (tables.has(match[1].toLowerCase())) tables.add(match[2].toLowerCase());
  }
  return tables;
}

/** SQL text of every `.prepare(` whose first argument is a string or template literal. */
export function preparedStatements(source) {
  const statements = [];
  const pattern = /\.prepare\s*(?:<[^()]*?>)?\(\s*(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/g;
  for (const match of source.matchAll(pattern)) statements.push(match[1].slice(1, -1));
  return statements;
}

export function unscoped(sql, tables) {
  const named = [...sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+["`]?(\w+)/gi)].map((m) => m[1].toLowerCase());
  return named.some((name) => tables.has(name)) && !TENANT_COLUMN.test(sql);
}

function* sources(directory) {
  for (const entry of readdirSync(directory)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) yield* sources(path);
    else if (/\.ts$/.test(entry) && !/\.(test|d)\.ts$/.test(entry)) yield path;
  }
}

export function scan(root = REPO_ROOT) {
  const tables = tenantTables(root);
  const counts = {};
  for (const path of sources(join(root, "workers"))) {
    const found = preparedStatements(readFileSync(path, "utf8")).filter((sql) => unscoped(sql, tables)).length;
    if (found) counts[relative(root, path).split(sep).join("/")] = found;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export function compare(counts, baseline) {
  const problems = [];
  for (const file of new Set([...Object.keys(counts), ...Object.keys(baseline)])) {
    const now = counts[file] ?? 0, allowed = baseline[file] ?? 0;
    if (now > allowed) problems.push(`${file}: ${now} statement(s) on a tenant table without tenant_id/org_id, ${allowed} allowed`);
    else if (now < allowed) problems.push(`${file}: baseline says ${allowed}, found ${now}; run with --update to lower it`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const counts = scan();
  if (process.argv.includes("--update")) writeFileSync(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
  const problems = compare(counts, baseline);
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  console.log(`check-tenant-predicates: ${total} baselined statement(s) in ${Object.keys(counts).length} file(s), ${problems.length} problem(s)`);
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
