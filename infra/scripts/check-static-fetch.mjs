#!/usr/bin/env node
// D14-06 (master spec line 5698): no global `fetch(` with a non-literal URL outside the allowlisted
// modules. A literal URL (a plain or no-interpolation string) is allowed. Service-binding and Durable
// Object stub calls (`x.fetch(...)`), method declarations named `fetch`, and text inside comments or
// strings are not calls and are ignored.
//
// Usage: node infra/scripts/check-static-fetch.mjs   (exit 1 on any violation outside the allowlist)

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "../..");
const ALLOWLIST_FILE = join(SCRIPT_DIR, "static-fetch-allowlist.json");
const SOURCE_ROOTS = ["workers", "packages"];
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"];
const SKIP_DIRECTORIES = new Set(["node_modules", "dist", ".wrangler", "coverage"]);
const DECLARATION_KEYWORDS = /(^|\s)(function|async|static|public|private|protected|override|get|set)$/;

/** Returns three same-length views of `source`: `code` (comments blanked, strings kept), and
 *  `masked` (comments and string contents blanked, quotes kept) for locating calls safely. */
function tokenize(source) {
  const code = source.split("");
  const masked = source.split("");
  const blank = (array, index) => { if (array[index] !== "\n") array[index] = " "; };
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") { blank(code, index); blank(masked, index); index += 1; }
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      for (; index < stop; index += 1) { blank(code, index); blank(masked, index); }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      index += 1;
      while (index < source.length && source[index] !== char) {
        if (source[index] === "\\") { blank(masked, index); index += 1; }
        blank(masked, index);
        index += 1;
      }
      index += 1;
      continue;
    }
    index += 1;
  }
  return { code: code.join(""), masked: masked.join("") };
}

function isLiteralUrl(argument) {
  return /^"(?:[^"\\\n]|\\.)*"$/.test(argument)
    || /^'(?:[^'\\\n]|\\.)*'$/.test(argument)
    || /^`(?:[^`\\$]|\\.|\$(?!\{))*`$/.test(argument);
}

/** Finds global `fetch(` calls whose first argument is not a literal URL. Returns [{ index, line, argument }]. */
export function findDynamicFetchCalls(source) {
  const { code, masked } = tokenize(source);
  const findings = [];
  const callPattern = /(?<![\w$.])fetch\s*\(/g;
  let match;
  while ((match = callPattern.exec(masked)) !== null) {
    const openIndex = match.index + match[0].length - 1;
    // Walk to the matching close paren and the first top-level comma, using the masked view so
    // parentheses inside strings and comments do not count.
    let depth = 0;
    let firstArgEnd = -1;
    let closeIndex = -1;
    for (let i = openIndex; i < masked.length; i += 1) {
      const c = masked[i];
      if (c === "(" || c === "[" || c === "{") depth += 1;
      else if (c === ")" || c === "]" || c === "}") {
        depth -= 1;
        if (depth === 0) { closeIndex = i; if (firstArgEnd === -1) firstArgEnd = i; break; }
      } else if (c === "," && depth === 1 && firstArgEnd === -1) firstArgEnd = i;
    }
    if (closeIndex === -1) continue;
    const argument = code.slice(openIndex + 1, firstArgEnd).trim();
    // A method declaration such as `async fetch(request) {` is not a call.
    const lineStart = masked.lastIndexOf("\n", match.index) + 1;
    const beforeOnLine = masked.slice(lineStart, match.index).trim();
    const afterClose = masked.slice(closeIndex + 1).match(/^\s*(\S)/)?.[1];
    const isDeclaration = (beforeOnLine === "" || DECLARATION_KEYWORDS.test(beforeOnLine))
      && (afterClose === "{" || afterClose === ":");
    if (isDeclaration) continue;
    // A typed parameter such as `request: Request` is a signature, not a call.
    if (argument === "" || isLiteralUrl(argument) || /^[\w$]+\??\s*:/.test(argument)) continue;
    const line = masked.slice(0, match.index).split("\n").length;
    findings.push({ index: match.index, line, argument: argument.replace(/\s+/g, " ").slice(0, 120) });
  }
  return findings;
}

/** Checks in-memory sources: [{ path, source }]. An allowlist entry either exempts a module
 *  entirely (no maxCalls) or sets a ratchet: `maxCalls` is the current number of dynamic calls in
 *  that file, and any file exceeding it is a violation. Ratchet entries shrink as callers move to
 *  guardedFetch (D14-03); new dynamic fetch calls in other files always fail. */
export function checkSources(sources, allowlist) {
  const entries = new Map((allowlist?.entries ?? []).map((entry) => [entry.path, entry]));
  const violations = [];
  const allowedHits = [];
  for (const { path, source } of sources) {
    const findings = findDynamicFetchCalls(source);
    if (findings.length === 0) continue;
    const entry = entries.get(path);
    if (entry && (entry.maxCalls === undefined || findings.length <= entry.maxCalls)) {
      allowedHits.push({ path, count: findings.length, reason: entry.reason });
      continue;
    }
    for (const finding of findings) {
      violations.push({ path, line: finding.line, argument: finding.argument, ...(entry ? { baseline: entry.maxCalls } : {}) });
    }
  }
  return { violations, allowed: allowedHits };
}

function listSourceFiles(directory, repoRoot, out) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) { listSourceFiles(full, repoRoot, out); continue; }
    if (!SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) continue;
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
    out.push(relative(repoRoot, full).split(sep).join("/"));
  }
  return out;
}

export function loadAllowlist(repoRoot = DEFAULT_REPO_ROOT) {
  const file = join(repoRoot, "infra/scripts/static-fetch-allowlist.json");
  if (!existsSync(file)) return { entries: [] };
  return JSON.parse(readFileSync(file, "utf8"));
}

// Scans every workers/<name>/src and packages/<name>/src tree under `repoRoot`.
export function scanRepo(repoRoot = DEFAULT_REPO_ROOT, allowlist = loadAllowlist(repoRoot)) {
  const paths = [];
  for (const root of SOURCE_ROOTS) {
    const rootDirectory = join(repoRoot, root);
    if (!existsSync(rootDirectory)) continue;
    for (const name of readdirSync(rootDirectory)) {
      const src = join(rootDirectory, name, "src");
      if (existsSync(src) && statSync(src).isDirectory()) listSourceFiles(src, repoRoot, paths);
    }
  }
  const sources = paths.map((path) => ({ path, source: readFileSync(join(repoRoot, path), "utf8") }));
  const result = checkSources(sources, allowlist);
  return { scanned: sources.length, ...result };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = scanRepo();
  for (const violation of result.violations) {
    const baseline = violation.baseline === undefined ? "" : ` (file exceeds ratchet of ${violation.baseline})`;
    console.error(`${violation.path}:${violation.line}: fetch() with non-literal URL: ${violation.argument}${baseline}`);
  }
  console.log(`check-static-fetch: scanned ${result.scanned} files, ${result.violations.length} violation(s), ${result.allowed.length} allowlisted file(s)`);
  process.exit(result.violations.length === 0 ? 0 : 1);
}
