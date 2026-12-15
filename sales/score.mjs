#!/usr/bin/env node
// Naelao sprint pipeline: score, dedupe and rank prospects.
// Usage: node sales/score.mjs [sales/prospects.csv] [--top 20]
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const file = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "sales/prospects.csv";
const topIdx = process.argv.indexOf("--top");
const top = topIdx > -1 ? Number(process.argv[topIdx + 1]) : 20;
if (!existsSync(file)) { console.error(`Missing ${file}. Copy sales/prospects.template.csv to start.`); process.exit(1); }

const WEIGHTS = { has_revenue: 20, documented_problem: 20, urgent: 15, can_afford: 15, solvable_in_week: 15, decision_maker_reachable: 10, recurring_potential: 5 };
const STATUSES = ["new", "drafted", "approved", "sent", "replied", "call", "proposal", "won", "lost", "skip"];

function parse(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some(Boolean)) rows.push(row); row = []; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); if (row.some(Boolean)) rows.push(row); }
  return rows;
}
const esc = (v) => (/[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""));
const yes = (v) => /^(y|yes|true|1|x)$/i.test(String(v).trim());
const norm = (u) => String(u || "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/+$/, "");

const [header, ...data] = parse(readFileSync(file, "utf8"));
const H = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
const get = (r, k) => r[H[k]] ?? "";
const set = (r, k, v) => { r[H[k]] = String(v); };

const seen = new Map(); const kept = []; const dupes = []; const warn = [];
for (const r of data) {
  const key = norm(get(r, "url_company")) || norm(get(r, "url_source")) || `${get(r, "name")}|${get(r, "company")}`.toLowerCase();
  if (seen.has(key)) { dupes.push(`${get(r, "id")} duplicates ${get(seen.get(key), "id")}`); continue; }
  seen.set(key, r);
  const score = Object.entries(WEIGHTS).reduce((s, [k, w]) => s + (yes(get(r, k)) ? w : 0), 0);
  set(r, "score", score);
  if (!get(r, "status")) set(r, "status", "new");
  if (!STATUSES.includes(get(r, "status"))) warn.push(`${get(r, "id")}: unknown status "${get(r, "status")}"`);
  if (!get(r, "url_source")) warn.push(`${get(r, "id")}: no source URL (unverifiable lead)`);
  kept.push(r);
}
kept.sort((a, b) => Number(get(b, "score")) - Number(get(a, "score")));
writeFileSync(file, [header, ...kept].map((r) => r.map(esc).join(",")).join("\n") + "\n");

const by = (k) => kept.reduce((m, r) => ((m[get(r, k) || "?"] = (m[get(r, k) || "?"] || 0) + 1), m), {});
console.log(`Prospects: ${kept.length} (removed ${dupes.length} duplicates)`);
console.log("By status:", by("status"));
console.log("By segment:", by("segment"));
console.log(`80+: ${kept.filter((r) => Number(get(r, "score")) >= 80).length}`);
console.log(`\nTop ${top} open:`);
for (const r of kept.filter((r) => !["won", "lost", "skip"].includes(get(r, "status"))).slice(0, top))
  console.log(`${String(get(r, "score")).padStart(3)}  ${get(r, "status").padEnd(8)} ${get(r, "segment").padEnd(12)} ${get(r, "company") || get(r, "name")} — ${get(r, "problem_summary")}`);
if (dupes.length) console.log("\nDuplicates removed:\n " + dupes.join("\n "));
if (warn.length) console.log("\nWarnings:\n " + warn.join("\n "));
