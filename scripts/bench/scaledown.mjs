// A first look at ScaleDown's models against what Naelao uses today, on public or made-up data only.
//   extract:       Talon's plain-text quotation cases (B11). Today: code (workers/email/src/quote-strip.ts).
//   toolcall-fast: the D06-B1 tool-choice rows. Today: GLM 5.3 Flash with the same prompt and tools.
// One attempt a call, so failed calls show. Usage: node scripts/bench/scaledown.mjs <talon-cases.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { buildChatRequest, loadDataset, loadPromptFixture, roleToolsOf, scoreDetailed } from "../glm-tool-choice-bench.mjs";
import { pool } from "./or.mjs";

const [casesPath, out] = process.argv.slice(2);
const MAX_USD = 0.15;
let spent = 0;

async function once(body) {
  const started = Date.now();
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(60_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      body: JSON.stringify({ ...body, usage: { include: true } }),
    });
    const json = await res.json();
    const cost = json.usage?.cost ?? 0;
    spent += cost;
    const error = !res.ok || json.error ? `${res.status} ${json.error?.message ?? ""}`.slice(0, 160) : undefined;
    return { json: error ? undefined : json, error, ms: Date.now() - started, cost };
  } catch (error) {
    return { error: String(error).slice(0, 160), ms: Date.now() - started, cost: 0 };
  }
}

function summary(name, calls) {
  const times = calls.filter((c) => !c.error).map((c) => c.ms).sort((a, b) => a - b);
  const at = (p) => times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? 0;
  const cost = calls.reduce((n, c) => n + c.cost, 0);
  console.log(`${name}: failed ${calls.filter((c) => c.error).length}/${calls.length}; p50 ${at(0.5)} ms, p95 ${at(0.95)} ms; cost $${cost.toFixed(4)}`);
  const first = calls.find((c) => c.error);
  if (first) console.log(`  first error: ${first.error}`);
}

// Extract
const cases = JSON.parse(readFileSync(casesPath, "utf8"));
const extracted = [];
await pool(cases, 4, async (item, i) => {
  const call = await once({
    model: "scaledown/extract",
    messages: [{ role: "user", content: item.body || " " }],
    provider: { options: { scaledown: { entities: { new_message: "The text the sender newly wrote in this email, without quoted earlier messages, forwarded headers or signature" } } } },
  });
  let text = "";
  try { text = (JSON.parse(call.json.choices[0].message.content).entities ?? []).map((e) => e.text ?? e.value ?? "").join(" "); } catch { /* counted as empty */ }
  extracted[i] = { name: item.name, text, error: call.error, ms: call.ms, cost: call.cost, raw: call.json?.choices?.[0]?.message?.content?.slice(0, 600) };
});
const words = (text) => text.split(/\s+/).filter(Boolean);
let hit = 0, got = 0, wanted = 0;
cases.forEach((item, i) => {
  const output = words(extracted[i].text), want = words(item.expected), left = new Map();
  for (const word of want) left.set(word, (left.get(word) ?? 0) + 1);
  for (const word of output) { const n = left.get(word) ?? 0; if (n > 0) { hit++; left.set(word, n - 1); } }
  got += output.length;
  wanted += want.length;
});
const precision = hit / (got || 1), recall = hit / wanted;
console.log(`EXTRACT cases=${cases.length} precision=${precision.toFixed(3)} recall=${recall.toFixed(3)} F1=${(2 * precision * recall / (precision + recall || 1)).toFixed(3)}`);
console.log(`EXTRACT sample: ${extracted.find((e) => e.raw)?.raw}`);
summary("extract", extracted);

// Tool choice
const fixtures = loadPromptFixture(readFileSync("tests/eval-datasets/tool-choice-prompt-v2.json", "utf8"));
const rows = loadDataset(readFileSync("tests/eval-datasets/tool-choice-v2.jsonl", "utf8"), roleToolsOf(fixtures));
const arms = {
  "glm-5.3-flash": (request) => request,
  "toolcall-fast": ({ provider, ...request }) => ({ ...request, model: "scaledown/toolcall-fast" }),
  "toolcall-fast, task only": ({ provider, messages, ...request }) => ({ ...request, model: "scaledown/toolcall-fast", messages: messages.slice(1) }),
};
const tools = {};
for (const [arm, change] of Object.entries(arms)) {
  const calls = [];
  await pool(rows, arm === "glm-5.3-flash" ? 8 : 4, async (row) => {
    if (spent > MAX_USD) return;
    const call = await once(change(buildChatRequest(row, fixtures)));
    const detail = call.json ? scoreDetailed(row.accepted_tools, call.json, fixtures[row.role].tools) : { outcome: "no_tool_call", chosen: null };
    calls.push({ id: row.id, role: row.role, outcome: detail.outcome, chosen: detail.chosen, error: call.error, ms: call.ms, cost: call.cost });
  });
  tools[arm] = calls;
  for (const role of ["planner", "worker"]) {
    const answered = calls.filter((c) => c.role === role && !c.error);
    console.log(`TOOLS ${arm} ${role}: ${answered.filter((c) => c.outcome === "correct").length}/${answered.length} answered calls correct`);
  }
  summary(arm, calls);
}
writeFileSync(out, JSON.stringify({ extracted, tools, spent }));
console.log(`total cost $${spent.toFixed(4)}`);
