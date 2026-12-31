#!/usr/bin/env node
// D19.M3.4: the eval release gate CI runs. Replays committed traces through the deterministic trace grader
// (workers/eval/src/trace-checks.ts) and compares the scores with the committed baseline scores using
// evaluateReleaseGate (workers/eval/src/release-gate.ts). No model calls, no network.
//
// Usage: node scripts/qa/eval-gate.mjs [directory]     (default tests/eval-datasets/gate-traces)
// Exit 0 when every suite passes; 1 on a regression, a malformed suite or nothing to replay.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** Import a dependency-free TypeScript module from source, so CI needs no build of workers/eval. */
async function importSource(path) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
}

const { gradeTrace, isValidTraceCheck, isValidTraceStep } = await importSource("workers/eval/src/trace-checks.ts");
const { evaluateReleaseGate } = await importSource("workers/eval/src/release-gate.ts");

function replay(suite) {
  if (suite.provenance !== "synthetic" && suite.provenance !== "recorded") throw new Error('invalid: provenance must be "synthetic" or "recorded"');
  if (!Array.isArray(suite.cases) || suite.cases.length === 0) throw new Error("invalid: no cases");
  const baseline = [];
  const candidate = [];
  const failures = [];
  const seen = new Set();
  for (const item of suite.cases) {
    const where = `invalid case ${item?.id}`;
    if (typeof item?.id !== "string" || seen.has(item.id)) throw new Error(`${where}: id must be a unique string`);
    seen.add(item.id);
    if (typeof item.baselineScore !== "number" || !(item.baselineScore >= 0 && item.baselineScore <= 10)) throw new Error(`${where}: baselineScore must be 0-10`);
    // gradeTrace tolerates bad input at runtime; a committed suite with bad input is a broken suite.
    if (!Array.isArray(item.checks) || item.checks.length === 0 || item.checks.length > 32 || !item.checks.every(isValidTraceCheck)) throw new Error(`${where}: missing or malformed checks`);
    if (!Array.isArray(item.run?.trace) || !item.run.trace.every(isValidTraceStep)) throw new Error(`${where}: malformed trace`);
    const grade = gradeTrace(item.checks, item.run.trace, item.run);
    baseline.push({ caseId: item.id, score: item.baselineScore });
    candidate.push({ caseId: item.id, score: grade.score });
    for (const result of grade.results.filter((r) => !r.passed)) failures.push(`${item.id}: ${result.check}: ${result.detail}`);
  }
  const gate = evaluateReleaseGate({ model: "baseline", cases: baseline }, { model: "replay", cases: candidate });
  return { gate, failures };
}

const directory = process.argv[2] ?? fileURLToPath(new URL("../../tests/eval-datasets/gate-traces", import.meta.url));
let ok = true;
try {
  const files = readdirSync(directory).filter((name) => name.endsWith(".json")).sort();
  if (files.length === 0) throw new Error(`no suites in ${directory}`);
  for (const file of files) {
    try {
      const suite = JSON.parse(readFileSync(join(directory, file), "utf8"));
      const { gate, failures } = replay(suite);
      console.log(`${gate.pass ? "PASS" : "FAIL"} ${file} (${suite.provenance}, ${suite.cases.length} cases): ${gate.reason}`);
      if (!gate.pass) {
        ok = false;
        if (gate.regressedCases.length) console.log(`  regressed: ${gate.regressedCases.join(", ")}`);
        for (const line of failures) console.log(`  ${line}`);
      }
    } catch (error) {
      ok = false;
      console.log(`FAIL ${file}: ${error.message}`);
    }
  }
} catch (error) {
  ok = false;
  console.log(`FAIL: ${error.message}`);
}
process.exitCode = ok ? 0 : 1;
