import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { listJourneyCases, runJourneys } from "./run-journeys.mjs";

const register = JSON.parse(await readFile("docs/quality/journeys.json", "utf8"));
const schema = JSON.parse(await readFile("docs/quality/results.schema.json", "utf8"));
const now = () => new Date("2026-12-07T00:00:00.000Z");

test("runner enumerates the complete register and marks prose-only journeys blocked", async () => {
  const cases = listJourneyCases(register);
  assert.equal(cases.length, 50);
  const results = await runJourneys({ register, resultsSchema: schema, now });
  assert.equal(results.length, 50);
  assert.ok(results.every((row) => row.status === "blocked" && row.evidence === "local"));
  assert.ok(results.every((row) => row.error.includes("descriptive prose")));
  assert.ok(results.every((row) => schema.required.every((key) => key in row)));
});

test("runner scopes by journey and delegates executable cases to an explicit adapter", async () => {
  let received = 0;
  const adapter = { async runCase({ case: item }) { received += 1; return { status: "passed", evidence: "mock", assertions: [{ name: item.id, passed: true }] }; } };
  const results = await runJourneys({ register, resultsSchema: schema, adapter, selectedJourney: "J1", now });
  assert.equal(received, 6);
  assert.equal(results.length, 6);
  assert.ok(results.every((row) => row.status === "passed" && row.evidence === "mock"));
  assert.throws(() => listJourneyCases(register, "missing"), /journey_not_found/);
});
