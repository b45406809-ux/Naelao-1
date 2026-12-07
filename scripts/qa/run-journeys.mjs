#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REGISTER_PATH = "docs/quality/journeys.json";
const SCHEMA_PATH = "docs/quality/results.schema.json";

export function listJourneyCases(register, selected = null) {
  if (!register || !Array.isArray(register.journeys)) throw new Error("journey_register_invalid");
  const groupIds = new Set();
  const caseIds = new Set();
  const cases = [];
  for (const journey of register.journeys) {
    if (!journey || typeof journey.id !== "string" || groupIds.has(journey.id) || !Array.isArray(journey.cases)) throw new Error("journey_group_invalid");
    groupIds.add(journey.id);
    for (const item of journey.cases) {
      if (!item || typeof item.id !== "string" || caseIds.has(item.id) || typeof item.steps !== "string" || !item.steps.trim() || !Array.isArray(item.assertions)) throw new Error("journey_case_invalid");
      caseIds.add(item.id);
      if (!selected || selected === journey.id) cases.push({ journey, item });
    }
  }
  if (selected && !groupIds.has(selected)) throw new Error("journey_not_found");
  return cases;
}

export function validateJourneyResult(result, schema) {
  if (!result || (schema.required ?? []).some((key) => !(key in result))
    || !schema.properties.status.enum.includes(result.status)
    || !schema.properties.evidence.enum.includes(result.evidence)
    || typeof result.started_at !== "string" || Number.isNaN(Date.parse(result.started_at))
    || !Array.isArray(result.assertions)
    || Object.keys(result).some((key) => !(key in schema.properties))) throw new Error("journey_result_invalid");
  return result;
}

export async function runJourneys({ register, resultsSchema, adapter = null, selectedJourney = null, now = () => new Date() }) {
  const results = [];
  for (const { journey, item } of listJourneyCases(register, selectedJourney)) {
    const startedAt = now().toISOString();
    const outcome = adapter
      ? await adapter.runCase({ journey, case: item })
      : { status: "blocked", evidence: "local", assertions: [], error: "No executable adapter supplied; journey steps remain descriptive prose." };
    results.push(validateJourneyResult({ id: `${journey.id}:${item.id}:${startedAt}`, journey_id: journey.id, case_id: item.id,
      status: outcome.status, evidence: outcome.evidence, started_at: startedAt, finished_at: now().toISOString(),
      assertions: outcome.assertions ?? [], error: outcome.error ?? null }, resultsSchema));
  }
  return results;
}

async function main(args) {
  let selectedJourney = null;
  let outputPath = null;
  let adapterPath = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--journey" && args[i + 1]) selectedJourney = args[++i];
    else if (args[i] === "--output" && args[i + 1]) outputPath = resolve(args[++i]);
    else if (args[i] === "--adapter" && args[i + 1]) adapterPath = resolve(args[++i]);
    else throw new Error("journey_usage");
  }
  const [register, schema] = await Promise.all([readFile(REGISTER_PATH, "utf8").then(JSON.parse), readFile(SCHEMA_PATH, "utf8").then(JSON.parse)]);
  const adapter = adapterPath ? await import(pathToFileURL(adapterPath).href) : null;
  if (adapterPath && typeof adapter.runCase !== "function") throw new Error("journey_adapter_must_export_runCase");
  const results = await runJourneys({ register, resultsSchema: schema, adapter, selectedJourney });
  const jsonl = results.map((row) => JSON.stringify(row)).join("\n") + (results.length ? "\n" : "");
  if (outputPath) {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, jsonl);
    process.stderr.write(`journey_results_written:${results.length}:${outputPath}\n`);
  } else process.stdout.write(jsonl);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : "journey_runner_failed"}\n`); process.exitCode = 1; }
}
