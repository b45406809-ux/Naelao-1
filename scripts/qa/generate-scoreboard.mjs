#!/usr/bin/env node

import { readFile, readdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const CAPABILITIES = "docs/quality/capabilities.json";
const COMPARATORS = "docs/quality/comparators.json";
const OUTPUT = "docs/quality/scoreboard.md";
const OPEN_SOURCE = new Set(["hermes", "openclaw"]);
const CLOSED_SOURCE = new Set(["grok_bot"]);

const esc = (value) => String(value ?? "—").replaceAll("|", "\\|").replaceAll("\n", " ");
const supportRank = (support) => ({ yes: 3, partial: 2, no: 1 })[support] ?? 0;

function bestComparator(capability, names, versions) {
  return Object.entries(capability.comparators ?? {})
    .filter(([name, item]) => names.has(name) && item && typeof item === "object")
    .sort((a, b) => supportRank(b[1].support) - supportRank(a[1].support) || a[0].localeCompare(b[0]))
    .map(([name, item]) => ({ name, item, version: versions[name]?.version ?? "version unrecorded" }))[0] ?? null;
}

function formatComparator(comparator) {
  if (!comparator) return "No documented comparator";
  const source = String(comparator.item.source ?? "#").split(/;\s*/)[0];
  return `${comparator.name} ${comparator.version}; documented support: ${comparator.item.support}; [source](${source})`;
}

// Latest result per journey case across every committed results file (spec 4.5 / W0.8).
export function latestJourneyResults(records) {
  const latest = new Map();
  for (const record of records) {
    if (!record || typeof record.case_id !== "string" || typeof record.status !== "string") continue;
    const prior = latest.get(record.case_id);
    if (!prior || String(record.started_at ?? "") >= String(prior.started_at ?? "")) latest.set(record.case_id, record);
  }
  const order = (id) => id.replace(/^J/, "").split(".").map(Number);
  return [...latest.values()].sort((a, b) => {
    const [x, y] = [order(a.case_id), order(b.case_id)];
    return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0);
  });
}

function renderJourneys(journeyResults) {
  if (journeyResults.length === 0) return [];
  const count = (status) => journeyResults.filter((record) => record.status === status).length;
  return [
    "## Journeys (latest result per case)",
    "",
    `${count("passed")} passed, ${count("failed")} failed, ${count("blocked")} blocked by a later wave, of ${journeyResults.length} cases with a recorded run. Source: docs/quality/journey-results/*.jsonl.`,
    "",
    "| Case | Status | Evidence | Run date | Detail |",
    "|---|---|---|---|---|",
    ...journeyResults.map((record) => `| ${esc(record.case_id)} | ${esc(record.status)} | ${esc(record.evidence)} | ${esc(String(record.started_at ?? "").slice(0, 10))} | ${esc(record.status === "passed" ? `${(record.assertions ?? []).length} assertions` : String(record.error ?? "").slice(0, 160))} |`),
    "",
  ];
}

export function renderScoreboard({ capabilities, comparators, benchmarkResults = [], journeyResults = [], asOf }) {
  if (!Array.isArray(capabilities) || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error("scoreboard_input_invalid");
  const rows = capabilities.map((capability) => {
    if (typeof capability.id !== "string" || typeof capability.outcome !== "string") throw new Error("scoreboard_capability_invalid");
    const open = bestComparator(capability, OPEN_SOURCE, comparators);
    const closed = bestComparator(capability, CLOSED_SOURCE, comparators);
    const next = capability.next_action ? `${asOf}: ${capability.next_action}` : `${asOf}: collect a comparable benchmark and record a dated plan`;
    return `| ${esc(capability.id)} | ${esc(capability.outcome)} | ${esc(capability.naelao_status ?? "unmeasured")} | ${esc(formatComparator(open))} | ${esc(formatComparator(closed))} | Plan required — ${esc(next)} | ${asOf} |`;
  });
  return [
    "# Capability Scoreboard",
    "",
    `Updated: ${asOf}. Generated from docs/quality/capabilities.json and docs/quality/comparators.json by scripts/qa/generate-scoreboard.mjs.`,
    "",
    `Comparator entries report documented support, not matched benchmark values. ${benchmarkResults.length} benchmark result records were read; ${benchmarkResults.filter((record) => typeof (record.capability_id ?? record.capability) === "string").length} include a capability ID. No matched competitor measurements are present, so no capability is marked matched or beaten. Each row carries a dated next action until comparable results are recorded.`,
    "",
    "| ID | Capability | Naelao value/status | Best open-source documented comparator | Best closed-product claim | Status and dated plan | Date |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
    ...renderJourneys(journeyResults),
  ].join("\n");
}

export async function generateScoreboard({ check = false, date } = {}) {
  const [capabilitiesDoc, comparators] = await Promise.all([
    readFile(CAPABILITIES, "utf8").then(JSON.parse), readFile(COMPARATORS, "utf8").then(JSON.parse),
  ]);
  const resultFiles = (await readdir("docs/quality/benchmarks")).filter((name) => /^results.*\.jsonl$/.test(name)).sort();
  const benchmarkResults = [];
  for (const name of resultFiles) {
    const lines = (await readFile(`docs/quality/benchmarks/${name}`, "utf8")).split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      try { benchmarkResults.push(JSON.parse(line)); }
      catch { throw new Error(`scoreboard_result_invalid:${name}:${index + 1}`); }
    }
  }
  const journeyRecords = [];
  const journeyFiles = (await readdir("docs/quality/journey-results").catch(() => [])).filter((name) => name.endsWith(".jsonl")).sort();
  for (const name of journeyFiles) {
    for (const [index, line] of (await readFile(`docs/quality/journey-results/${name}`, "utf8")).split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try { journeyRecords.push(JSON.parse(line)); }
      catch { throw new Error(`scoreboard_journey_result_invalid:${name}:${index + 1}`); }
    }
  }
  let asOf = date;
  if (!asOf) {
    try { asOf = (await readFile(OUTPUT, "utf8")).match(/^Updated: (\d{4}-\d{2}-\d{2})/m)?.[1]; } catch { /* first generation supplies --date */ }
  }
  if (!asOf) throw new Error("scoreboard_date_required_on_first_generation");
  const output = renderScoreboard({ capabilities: capabilitiesDoc.capabilities, comparators, benchmarkResults,
    journeyResults: latestJourneyResults(journeyRecords), asOf });
  if (check) {
    const existing = await readFile(OUTPUT, "utf8").catch(() => "");
    if (existing !== output) throw new Error("scoreboard_stale_run_node_scripts_qa_generate_scoreboard_mjs");
    return "scoreboard_current";
  }
  await writeFile(OUTPUT, output);
  return `scoreboard_written:${capabilitiesDoc.capabilities.length}`;
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") options.check = true;
    else if (arg === "--date" && args[i + 1]) options.date = args[++i];
    else throw new Error("scoreboard_usage");
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(`${await generateScoreboard(parseArgs(process.argv.slice(2)))}\n`); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : "scoreboard_failed"}\n`); process.exitCode = 1; }
}
