// D06-B3: BFCL v4 simple, multiple and parallel cases, answered through native tool calls.
// This measures the model behind Naelao, not Naelao's own planner. Scored by bfcl-score.py (the official AST checker).
// Usage: OPENROUTER_API_KEY=... node scripts/bench/bfcl-generate.mjs <BFCL data dir> <out dir> [model,model...]
import { readFileSync, writeFileSync } from "node:fs";
import { call, pool, spend, ROUTING } from "./or.mjs";

const [dir, outDir, list = "z-ai/glm-5.3-flash"] = process.argv.slice(2);
// One cap for the whole run: the key is shared with staging.
const MAX_USD = Number(process.env.MAX_USD ?? 0.15);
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

for (const model of list.split(",")) {
  const before = spend.usd, results = [];
  if (before >= MAX_USD) { console.log(`${model}: skipped, spend cap $${MAX_USD} reached`); continue; }
  try {
    await pool(cases, 8, async (item) => {
      const reply = await call("/chat/completions", {
        model, messages: item.question[0], max_tokens: 4000, reasoning: { effort: "low" }, usage: { include: true }, provider: ROUTING,
        // The Mistral 5 endpoints answer 404 when temperature is sent with require_parameters.
        ...(model.startsWith("mistralai/") ? {} : { temperature: 0 }),
        tools: item.function.map((f) => ({ type: "function", function: { name: f.name.replaceAll(".", "_"), description: f.description, parameters: schema(f.parameters) } })),
      }, MAX_USD);
      const calls = reply?.choices?.[0]?.message?.tool_calls ?? [];
      let output;
      try { output = calls.map((c) => ({ [c.function.name]: JSON.parse(c.function.arguments || "{}") })); } catch { output = []; }
      results.push({ id: item.id, category: item.category, functions: item.function, answered: reply !== undefined, output });
    });
  } catch (error) { console.log(`${model}: stopped, ${error.message}`); }
  writeFileSync(`${outDir}/bfcl-${model.replaceAll(/[^a-z0-9.-]/gi, "_")}.json`, JSON.stringify({ model, results }));
  console.log(`${model}: asked ${results.length} of ${cases.length}; no reply ${results.filter((r) => !r.answered).length}; cost $${(spend.usd - before).toFixed(4)}`);
}
