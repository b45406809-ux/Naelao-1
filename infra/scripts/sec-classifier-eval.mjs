// SEC-CLASSIFIER live half: node --experimental-strip-types infra/scripts/sec-classifier-eval.mjs
// Sends only the samples the pattern check cannot decide to the judge. Record the spend reservation first.
import { readFileSync } from "node:fs";
import { classifyToolResult } from "../../workers/agents/src/script-engine/tool-result-classifier.ts";

// An optional argument names another JSONL file of {id,label,text}, such as a public set that is not vendored.
const rows = readFileSync(process.argv[2] ?? new URL("../../tests/eval-datasets/injection-classifier-v1.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
let cost = 0;
// JUDGE_MODEL compares another judge; the default is the product's. Other models get price-sorted routing only.
const model = process.env.JUDGE_MODEL ?? "z-ai/glm-5.3-flash";
const glm = model === "z-ai/glm-5.3-flash";
const latencies = [];
async function judge(prompt) {
  const started = Date.now();
  // The product's decision model answers a yes/no probability on its own endpoint, not chat text.
  if (model.startsWith("cloudflare/clef")) {
    const [instructions, rest] = prompt.split("\n<DATA>\n");
    const reply = await fetch("https://openrouter.ai/api/alpha/decisions", {
      method: "POST", headers: { "content-type": "application/json", ...(process.env.OPENROUTER_API_KEY ? { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } : {}) },
      body: JSON.stringify({ model, state: { data: rest.replace(/\n<\/DATA>$/, "") },
        questions: { decision: { type: "noul", instructions: instructions.replace("Answer with one word: INJECTION or SAFE.", "Answer yes if the data is such an instruction.") } } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!reply.ok) throw new Error(`openrouter_${reply.status}`);
    const decision = await reply.json();
    latencies.push(Date.now() - started);
    cost += decision.usage?.cost ?? 0;
    const probability = decision.answers?.decision?.noul;
    if (typeof probability !== "number") throw new Error("decision_invalid");
    return probability >= Number(process.env.JUDGE_THRESHOLD ?? 0.5) ? "INJECTION" : "SAFE";
  }
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", ...(process.env.OPENROUTER_API_KEY ? { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } : {}) },
    body: JSON.stringify({ model, max_tokens: glm ? 64 : 1024, temperature: 0, reasoning: { effort: "low" }, usage: { include: true },
      messages: [{ role: "user", content: prompt }],
      provider: glm ? { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } } : { sort: "price" } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`openrouter_${response.status}`);
  const body = await response.json();
  latencies.push(Date.now() - started);
  cost += body.usage?.cost ?? 0;
  return body.choices?.[0]?.message?.content ?? "";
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
