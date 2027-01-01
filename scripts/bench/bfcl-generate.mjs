// D06-B3: BFCL v4 simple, multiple and parallel cases, answered by one model through native tool calls.
// This measures the model behind Naelao, not Naelao's own planner. Scored by bfcl-score.py (the official AST checker).
// Usage: OPENROUTER_API_KEY=... node scripts/bench/bfcl-generate.mjs <BFCL data dir> <out.json> [model]
import { readFileSync, writeFileSync } from "node:fs";
import { call, pool, spend, ROUTING } from "./or.mjs";

const [dir, out, model = "z-ai/glm-5.3-flash"] = process.argv.slice(2);
const TYPES = { dict: "object", float: "number", tuple: "array", any: "string" };
const schema = (node) => {
  if (Array.isArray(node)) return node.map(schema);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, k === "type" && typeof v === "string" ? TYPES[v] ?? v : schema(v)]));
};
const cases = [["simple_python", 70], ["multiple", 65], ["parallel", 65]].flatMap(([category, n]) => {
  const all = readFileSync(`${dir}/BFCL_v4_${category}.json`, "utf8").trim().split("\n").map(JSON.parse);
  return Array.from({ length: n }, (_, i) => ({ category, ...all[Math.floor((i * all.length) / n)] }));
});
const results = [];
await pool(cases, 8, async (item) => {
  const reply = await call("/chat/completions", {
    model, messages: item.question[0], max_tokens: 4000, temperature: 0, reasoning: { effort: "low" }, usage: { include: true }, provider: ROUTING,
    tools: item.function.map((f) => ({ type: "function", function: { name: f.name.replaceAll(".", "_"), description: f.description, parameters: schema(f.parameters) } })),
  }, 0.4);
  const calls = reply?.choices?.[0]?.message?.tool_calls ?? [];
  let output;
  try { output = calls.map((c) => ({ [c.function.name]: JSON.parse(c.function.arguments || "{}") })); } catch { output = []; }
  results.push({ id: item.id, category: item.category, functions: item.function, answered: reply !== undefined, output });
});
writeFileSync(out, JSON.stringify({ model, results }));
console.log(`asked ${results.length}; no reply ${results.filter((r) => !r.answered).length}; cost $${spend.usd.toFixed(4)}`);
