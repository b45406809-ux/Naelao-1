#!/usr/bin/env node

import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_OUTPUT = "tests/fixtures/company";
const DEFAULT_COUNTS = Object.freeze({ members: 250, bots: 600, groups: 80, jobs: 1500, usageRows: 2_000_000, files: 50_000 });
const MAX_COUNTS = Object.freeze({ members: 250, bots: 600, groups: 80, jobs: 1500, usageRows: 2_000_000, files: 50_000 });
const DAY_MS = 24 * 60 * 60 * 1000;

function randomFor(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function validate({ seed, counts }) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new Error("qa_company_seed_invalid");
  for (const [key, max] of Object.entries(MAX_COUNTS)) {
    const value = counts[key];
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error(`qa_company_${key}_invalid`);
  }
}

async function writeJsonl(path, count, makeRow) {
  const stream = createWriteStream(path, { encoding: "utf8" });
  try {
    for (let index = 0; index < count; index += 1) {
      if (!stream.write(`${JSON.stringify(makeRow(index))}\n`)) await once(stream, "drain");
    }
  } finally {
    stream.end();
    await once(stream, "finish");
  }
}

export async function generateCompanyFixture({ seed = 20261207, counts = DEFAULT_COUNTS, outputDirectory = DEFAULT_OUTPUT } = {}) {
  counts = { ...DEFAULT_COUNTS, ...counts };
  validate({ seed, counts });
  if ((counts.bots > 0 && counts.members === 0) || (counts.groups > 0 && counts.bots < 3)
    || ((counts.jobs > 0 || counts.usageRows > 0 || counts.files > 0) && counts.bots === 0)) {
    throw new Error("qa_company_relationship_counts_invalid");
  }
  const directory = resolve(outputDirectory);
  await mkdir(directory, { recursive: true });
  const random = randomFor(seed);
  const users = Array.from({ length: counts.members }, (_, index) => `member-${String(index + 1).padStart(4, "0")}`);
  const bots = Array.from({ length: counts.bots }, (_, index) => `bot-${String(index + 1).padStart(4, "0")}`);
  const groups = Array.from({ length: counts.groups }, (_, index) => `group-${String(index + 1).padStart(4, "0")}`);
  const jobs = Array.from({ length: counts.jobs }, (_, index) => `job-${String(index + 1).padStart(5, "0")}`);
  const files = [
    ["space.jsonl", 1, () => ({ id: "company-space", tenant_id: "qa-company-tenant", name: "Synthetic Enterprise Lab", type: "company", status: "active", source: "synthetic" })],
    ["members.jsonl", counts.members, index => ({ id: users[index], space_id: "company-space", role: index === 0 ? "owner" : index < 25 ? "admin" : "member", created_at: "2025-01-01T00:00:00.000Z" })],
    ["bots.jsonl", counts.bots, index => ({ id: bots[index], space_id: "company-space", owner_user_id: users[index % Math.max(1, users.length)], name: `Synthetic Bot ${index + 1}`, visibility: "private", status: "active" })],
    ["groups.jsonl", counts.groups, index => ({ id: groups[index], space_id: "company-space", host_bot_id: bots[index % Math.max(1, bots.length)], name: `Synthetic Group ${index + 1}`, member_bot_ids: [bots[(index + 1) % Math.max(1, bots.length)], bots[(index + 2) % Math.max(1, bots.length)]] })],
    ["scheduled-jobs.jsonl", counts.jobs, index => ({ row_id: jobs[index], space_id: "company-space", project_id: bots[index % Math.max(1, bots.length)], name: `Synthetic schedule ${index + 1}`, cron_expression: "0 9 * * 1", enabled: false, created_at: "2025-01-01T00:00:00.000Z" })],
    ["usage-rows.jsonl", counts.usageRows, index => ({ id: `usage-${String(index + 1).padStart(8, "0")}`, space_id: "company-space", project_id: bots[index % Math.max(1, bots.length)], event_type: index % 3 === 0 ? "api_call" : "llm_tokens", quantity: index % 3 === 0 ? 1 : 100 + Math.floor(random() * 5_000), recorded_at: new Date(Date.parse("2025-01-01T00:00:00.000Z") + ((index % 365) * DAY_MS)).toISOString() })],
    ["files.jsonl", counts.files, index => ({ id: `file-${String(index + 1).padStart(6, "0")}`, space_id: "company-space", project_id: bots[index % Math.max(1, bots.length)], path: `docs/generated/${String(index + 1).padStart(6, "0")}.md`, byte_length: 128 + Math.floor(random() * 32_768), updated_at: "2025-12-31T23:59:59.000Z" })],
  ];

  const generated = [];
  for (const [filename, count, makeRow] of files) {
    const path = resolve(directory, filename);
    if (!path.startsWith(`${directory}${sep}`)) throw new Error("qa_company_output_path_invalid");
    await writeJsonl(path, count, makeRow);
    generated.push({ file: filename, rows: count });
  }
  const manifest = { seed, profile: "enterprise-12mo", space_count: 1, counts, files: generated, generated_data_only: true };
  const manifestPath = resolve(directory, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { manifestPath, files: generated };
}

function parseArgs(argv) {
  const options = { seed: 20261207, counts: { ...DEFAULT_COUNTS }, outputDirectory: DEFAULT_OUTPUT };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") return { help: true };
    const value = argv[++index];
    if (!value) throw new Error("qa_company_usage");
    if (flag === "--seed") options.seed = Number(value);
    else if (flag === "--members") options.counts.members = Number(value);
    else if (flag === "--bots") options.counts.bots = Number(value);
    else if (flag === "--groups") options.counts.groups = Number(value);
    else if (flag === "--jobs") options.counts.jobs = Number(value);
    else if (flag === "--usage-rows") options.counts.usageRows = Number(value);
    else if (flag === "--files") options.counts.files = Number(value);
    else if (flag === "--out-dir") {
      const outputDirectory = resolve(value);
      const fixtureRoot = resolve("tests/fixtures");
      if (outputDirectory !== fixtureRoot && !outputDirectory.startsWith(`${fixtureRoot}${sep}`)) throw new Error("qa_company_output_path_invalid");
      options.outputDirectory = outputDirectory;
    } else throw new Error("qa_company_usage");
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) process.stdout.write("Usage: node scripts/qa/gen-company.mjs [--seed N] [--members N] [--bots N] [--groups N] [--jobs N] [--usage-rows N] [--files N] [--out-dir tests/fixtures/<name>]\n");
    else process.stdout.write(`${JSON.stringify(await generateCompanyFixture(args))}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "qa_company_generation_failed"}\n`);
    process.exitCode = 1;
  }
}
