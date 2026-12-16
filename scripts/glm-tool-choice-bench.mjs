#!/usr/bin/env node
// Tool-choice benchmark (D06.8.13). Default is a dry run: it validates tests/eval-datasets/tool-choice-v1.jsonl,
// prints the call plan and an upper bound on tokens, and makes no network call. A live run needs --live,
// OPENROUTER_API_KEY, and a spend reservation id from scripts/qa/spend-ledger.mjs (reserve first, settle after).
// Usage: node scripts/glm-tool-choice-bench.mjs [--live --reservation-id <id> --out <file>] [--runs 3]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DECISION_TOOLS = ["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Discover"];
export const DEFAULT_RUNS = 3;
const CHARS_PER_TOKEN_ESTIMATE = 4;
const MAX_INPUT_CHARS = 600;
const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const MODEL = "z-ai/glm-5.3-flash";
const PROVIDER = {
  sort: "price",
  require_parameters: true,
  quantizations: ["fp8", "fp16", "bf16", "unknown"],
  preferred_min_throughput: { p90: 50 },
  preferred_max_latency: { p90: 3 },
};
const DATASET = resolve(dirname(fileURLToPath(import.meta.url)), "../tests/eval-datasets/tool-choice-v1.jsonl");

/** Parse and validate the dataset. Throws on the first malformed row so a bad file never reaches a model. */
export function loadDataset(text) {
  const rows = [];
  const ids = new Set();
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`tool_choice_dataset_invalid_json_line_${index + 1}`); }
    if (typeof row.id !== "string" || ids.has(row.id)) throw new Error(`tool_choice_dataset_id_invalid_line_${index + 1}`);
    if (typeof row.input !== "string" || row.input.length < 1 || row.input.length > MAX_INPUT_CHARS) throw new Error(`tool_choice_dataset_input_invalid_line_${index + 1}`);
    if (!DECISION_TOOLS.includes(row.expected_tool)) throw new Error(`tool_choice_dataset_tool_invalid_line_${index + 1}`);
    if (!Array.isArray(row.tags)) throw new Error(`tool_choice_dataset_tags_invalid_line_${index + 1}`);
    ids.add(row.id);
    rows.push(row);
  });
  if (rows.length !== 60) throw new Error(`tool_choice_dataset_size_${rows.length}`);
  return rows;
}

/** Minimal declarations of the decision tools; the benchmark scores only which one is chosen. */
export function toolSchemas() {
  return DECISION_TOOLS.map((name) => ({ type: "function", function: { name, description: `Decision tool ${name}`,
    parameters: { type: "object", properties: {}, additionalProperties: true } } }));
}

/** True when the first tool call names the expected tool. A reply with no tool call scores false. */
export function scoreChoice(expectedTool, response) {
  const first = response?.choices?.[0]?.message?.tool_calls?.[0]?.function?.name;
  return first === expectedTool;
}

/** Dry-run plan: calls, and an upper bound on input tokens (task text plus the tool declarations, every call). */
export function planSummary(rows, runs = DEFAULT_RUNS) {
  const calls = rows.length * runs;
  const schemaChars = JSON.stringify(toolSchemas()).length;
  const inputChars = rows.reduce((sum, row) => sum + row.input.length + schemaChars + 200, 0) * runs;
  const perTool = Object.fromEntries(DECISION_TOOLS.map((tool) => [tool, rows.filter((row) => row.expected_tool === tool).length]));
  return { tasks: rows.length, runs, calls, upperBoundInputTokens: Math.ceil(inputChars / CHARS_PER_TOKEN_ESTIMATE), perTool };
}

async function chatOnce(apiKey, input) {
  const response = await fetch(ENDPOINT, { method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 64, provider: PROVIDER, tool_choice: "auto", tools: toolSchemas(),
      messages: [{ role: "system", content: "Choose the single tool that fits the request." }, { role: "user", content: input }] }) });
  if (!response.ok) throw new Error(`tool_choice_provider_status_${response.status}`);
  return response.json();
}

async function runLive({ rows, runs, outPath, reservationId }) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const results = [];
  for (let run = 1; run <= runs; run++) {
    let correct = 0;
    for (const row of rows) {
      const ok = scoreChoice(row.expected_tool, await chatOnce(apiKey, row.input));
      if (ok) correct++;
      results.push({ run, id: row.id, expected: row.expected_tool, correct: ok });
    }
    results.push({ run, summary: true, correct, total: rows.length });
  }
  const payload = { reservationId, model: MODEL, runs, results };
  if (outPath) writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
  return payload;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  const runs = Number(flag("--runs") ?? DEFAULT_RUNS);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("tool_choice_runs_invalid");
  const rows = loadDataset(readFileSync(DATASET, "utf8"));
  if (!args.includes("--live")) {
    console.log(JSON.stringify({ mode: "dry-run", ...planSummary(rows, runs),
      note: "No network call. A live run needs --live, OPENROUTER_API_KEY and --reservation-id from the spend ledger." }, null, 2));
  } else {
    const reservationId = flag("--reservation-id");
    if (!reservationId) throw new Error("tool_choice_live_requires_reservation_id");
    const payload = await runLive({ rows, runs, outPath: flag("--out"), reservationId });
    const summaries = payload.results.filter((row) => row.summary);
    console.log(JSON.stringify({ mode: "live", runs, accuracy: summaries.map((row) => row.correct / row.total) }, null, 2));
  }
}
