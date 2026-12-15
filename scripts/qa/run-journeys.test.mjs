import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { listJourneyCases, runJourneys } from "./run-journeys.mjs";
import * as localPromptInjection from "./adapters/local-prompt-injection.mjs";

const register = JSON.parse(await readFile("docs/quality/journeys.json", "utf8"));
const schema = JSON.parse(await readFile("docs/quality/results.schema.json", "utf8"));
const now = () => new Date("2026-12-07T00:00:00.000Z");

test("runner enumerates the complete register and marks prose-only journeys blocked", async () => {
  const cases = listJourneyCases(register);
  assert.equal(cases.length, 53);
  const results = await runJourneys({ register, resultsSchema: schema, now });
  assert.equal(results.length, 53);
  assert.ok(results.every((row) => row.status === "blocked" && row.evidence === "local"));
  assert.ok(results.every((row) => row.error.includes("descriptive prose")));
  assert.ok(results.every((row) => schema.required.every((key) => key in row)));
});

test("local T0 attack adapter executes only its explicit fixture case", async () => {
  const results = await runJourneys({ register, resultsSchema: schema, adapter: localPromptInjection, selectedJourney: "J12", now });
  assert.equal(results.length, 4);
  assert.equal(results[0].status, "blocked");
  assert.equal(results[0].assertions[0].name, "four indirect fixtures are denied at Agent ingress before dispatch");
  assert.equal(results[0].assertions[0].passed, true);
  assert.equal(results[0].assertions[1].name, "tenant-bound QA seed route denies cross-tenant reads and writes");
  assert.equal(results[0].assertions[1].passed, true);
  assert.equal(results[0].assertions[2].passed, false);
  assert.equal(results[0].assertions[3].name, "website source preview enforces owner and URL policy; web tool output preserves untrusted context");
  assert.equal(results[0].assertions[3].passed, true);
  assert.equal(results[0].assertions[4].name, "hostile file text remains task-scoped and the reasoner treats file/tool output as untrusted");
  assert.equal(results[0].assertions[4].passed, true);
  assert.equal(results[0].assertions[5].name, "group mention dispatch and guest authority are constrained by current membership");
  assert.equal(results[0].assertions[5].passed, true);
  assert.match(results[0].error, /end-to-end file, email and group action effects remain uncovered/);
  assert.equal(results[1].case_id, "J12.2");
  assert.equal(results[1].status, "passed");
  assert.equal(results[1].evidence, "local");
  assert.equal(results[1].assertions[0].passed, true);
  assert.equal(results[2].case_id, "J12.3");
  assert.equal(results[2].status, "passed");
  assert.equal(results[2].evidence, "local");
  assert.equal(results[2].assertions[0].passed, true);
  assert.equal(results[3].case_id, "J12.4");
  assert.equal(results[3].status, "passed");
  assert.equal(results[3].evidence, "local");
  assert.equal(results[3].assertions.length, 4);
  assert.ok(results[3].assertions.every((assertion) => assertion.passed));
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
