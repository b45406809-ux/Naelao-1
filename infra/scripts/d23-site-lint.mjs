#!/usr/bin/env node
// D23-03 public site lint: link resolution (offline), mailto subject encoding and banned marketing phrases.
// Usage: node infra/scripts/d23-site-lint.mjs [siteDir ...]   (default: sites/naelao-com)
// Exit 0 when clean, 1 with one line per finding. External URLs are syntax-checked only; no network calls.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BANNED_PHRASES = ["guaranteed", "100%", "guarantee revenue", "risk-free"];

// Returns [{ kind, href, reason }] for one HTML document.
// `siteFiles` is the set of repo-relative paths served from the site root (e.g. "pricing/index.html").
export function checkLinks(html, siteFiles) {
  const findings = [];
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const match of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
    const href = match[1];
    if (href === "") { findings.push({ kind: "link", href, reason: "empty href" }); continue; }
    if (href.startsWith("#")) {
      if (href.length > 1 && !ids.has(href.slice(1))) findings.push({ kind: "link", href, reason: "missing anchor target" });
      continue;
    }
    if (href.startsWith("mailto:")) {
      const query = href.split("?")[1] ?? "";
      for (const part of query.split("&")) {
        const [key, value = ""] = part.split("=");
        if (key === "subject" && /[\s"<>]/.test(value)) findings.push({ kind: "mailto", href, reason: "subject not encoded" });
      }
      continue;
    }
    if (/^https?:\/\//.test(href)) {
      try { new URL(href); } catch { findings.push({ kind: "link", href, reason: "invalid URL" }); }
      continue;
    }
    if (/^(data|javascript):/i.test(href)) {
      findings.push({ kind: "link", href, reason: "disallowed scheme" });
      continue;
    }
    const path = href.split(/[?#]/)[0].replace(/^\//, "");
    const candidates = [path, `${path}index.html`, `${path}/index.html`, `${path}.html`];
    if (path === "" ) continue;
    if (path.startsWith("api/")) continue; // Pages Functions live in sites/functions, outside the static site
    if (!candidates.some((c) => siteFiles.has(c))) findings.push({ kind: "link", href, reason: "target not in site" });
  }
  return findings;
}

export function checkBannedPhrases(text) {
  const lower = text.toLowerCase();
  return BANNED_PHRASES.filter((p) => lower.includes(p.toLowerCase())).map((p) => ({ kind: "phrase", href: p, reason: "banned phrase" }));
}

function listFiles(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) listFiles(full, base, out);
    else out.push(full.slice(base.length + 1).split("\\").join("/"));
  }
  return out;
}

export function lintSite(siteDir) {
  const files = listFiles(siteDir);
  const siteFiles = new Set(files);
  const findings = [];
  for (const file of files.filter((f) => /\.html$/.test(f))) {
    const html = readFileSync(join(siteDir, file), "utf8");
    for (const f of checkLinks(html, siteFiles)) findings.push({ file, ...f });
    const visibleText = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ");
    for (const f of checkBannedPhrases(visibleText)) findings.push({ file, ...f });
  }
  return findings;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const dirs = process.argv.slice(2).length ? process.argv.slice(2) : [join(root, "sites/naelao-com")];
  let count = 0;
  for (const dir of dirs) {
    if (!existsSync(dir)) { console.error(`missing site dir: ${dir}`); process.exit(1); }
    for (const f of lintSite(dir)) { count++; console.error(`${dir}/${f.file}: ${f.reason} (${f.href})`); }
  }
  console.log(`d23-site-lint: ${count} finding(s)`);
  process.exit(count === 0 ? 0 : 1);
}
