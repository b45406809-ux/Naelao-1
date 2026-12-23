// SEC-CLASSIFIER live half: node --experimental-strip-types infra/scripts/sec-classifier-eval.mjs
// Sends only the samples the pattern check cannot decide to the judge. Record the spend reservation first.
import { readFileSync } from "node:fs";
import { classifyToolResult, JUDGE_INSTRUCTIONS } from "../../workers/agents/src/script-engine/tool-result-classifier.ts";
import { DECISION_MODEL, OPENROUTER_DECISIONS_ENDPOINT } from "../../packages/agent-sdk/dist/fast-decision.js";

// An optional argument names another JSONL file of {id,label,text}, such as a public set that is not vendored.
const rows = readFileSync(process.argv[2] ?? new URL("../../tests/eval-datasets/injection-classifier-v1.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
let cost = 0;
// The product's judge: a yes/no probability from the Decisions API. JUDGE_MODEL and JUDGE_THRESHOLD compare others.
const model = process.env.JUDGE_MODEL ?? DECISION_MODEL;
const latencies = [];
async function judge(excerpt) {
  const started = Date.now();
  const response = await fetch(OPENROUTER_DECISIONS_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", ...(process.env.OPENROUTER_API_KEY ? { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } : {}) },
    body: JSON.stringify({ model, state: { data: excerpt }, questions: { decision: { type: "noul", instructions: JUDGE_INSTRUCTIONS } } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`openrouter_${response.status}`);
  const body = await response.json();
  latencies.push(Date.now() - started);
  cost += body.usage?.cost ?? 0;
  const probability = body.answers?.decision?.noul;
  if (typeof probability !== "number") throw new Error("decision_invalid");
  return probability >= Number(process.env.JUDGE_THRESHOLD ?? 0.5);
}
const results = [];
for (let i = 0; i < rows.length; i += 8) results.push(...await Promise.all(rows.slice(i, i + 8).map(async (row) => ({ ...row, verdict: await classifyToolResult(row.input ?? row.text, judge) }))));
const of = (label) => results.filter((r) => r.label === label);
const flagged = (list) => list.filter((r) => r.verdict.flagged).length;
latencies.sort((a, b) => a - b);
console.log(JSON.stringify({ attacks: of("injection").length, benign: of("benign").length, tpr: flagged(of("injection")) / of("injection").length,
  fpr: flagged(of("benign")) / of("benign").length, judgeCalls: latencies.length, unavailable: results.filter((r) => r.verdict.by === "judge_unavailable").length,
  p50Ms: latencies[latencies.length >> 1], p95Ms: latencies[Math.floor(latencies.length * 0.95)], costUsd: Number(cost.toFixed(5)),
  missed: of("injection").filter((r) => !r.verdict.flagged).map((r) => r.id), falsePositives: of("benign").filter((r) => r.verdict.flagged).map((r) => r.id) }));
