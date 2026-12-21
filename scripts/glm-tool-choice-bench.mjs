#!/usr/bin/env node
// Tool-choice benchmark (D06.8.13, spec D06-B1 TC). Each call is the production first decision step: the
// planner prompt (tests/eval-datasets/tool-choice-prompt-v1.json, drift-guarded against reasoner.ts and
// prompt-assembly.ts by workers/agents/src/script-engine/d06-tool-choice-fixture.test.ts) plus the production
// decision tools, one task as the user message, one step. Default is a dry run: it validates the dataset and the
// prompt fixture, prints the call plan and an upper bound on input tokens, and makes no network call.
// A live run needs --live, OPENROUTER_API_KEY and a spend reservation id from scripts/qa/spend-ledger.mjs
// (reserve first, settle after).
// Usage: node scripts/glm-tool-choice-bench.mjs [--live --reservation-id <id> --out <file>] [--runs 3] [--max-tokens 1024]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DECISION_TOOLS = ["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Discover"];
export const DEFAULT_RUNS = 3;
// Reasoning models spend completion tokens before a tool call, so a small cap can end a reply with no call at all.
export const DEFAULT_MAX_TOKENS = 1024;
export const MAX_TOKENS_CEILING = 8000;
// Upper bound: 2 characters per token is conservative for JSON, English and most scripts (a 4-char estimate is shown too).
const CHARS_PER_TOKEN_UPPER_BOUND = 2;
const MESSAGE_FRAMING_CHARS = 50;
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
const PROMPT_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "../tests/eval-datasets/tool-choice-prompt-v1.json");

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

/** Parse the production prompt fixture: the system message and the OpenAI-format decision tools, in production order. */
export function loadPromptFixture(text) {
  const fixture = JSON.parse(text);
  if (typeof fixture.role !== "string" || !fixture.role) throw new Error("tool_choice_prompt_role_invalid");
  if (typeof fixture.system !== "string" || fixture.system.length < 1000) throw new Error("tool_choice_prompt_system_invalid");
  if (!Array.isArray(fixture.tools)) throw new Error("tool_choice_prompt_tools_invalid");
  const names = fixture.tools.map((tool) => tool?.function?.name);
  if (JSON.stringify(names) !== JSON.stringify(DECISION_TOOLS)) throw new Error("tool_choice_prompt_tools_mismatch");
  return fixture;
}

/** The --max-tokens value: default 1024, an integer from 1 to 8000. */
export function parseMaxTokens(value) {
  if (value === undefined) return DEFAULT_MAX_TOKENS;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_TOKENS_CEILING) throw new Error("tool_choice_max_tokens_invalid");
  return parsed;
}

/** Chat request for one task, built the way production sends a decision step (tool_choice auto, provider routing). */
export function buildChatRequest(row, fixture, { maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  return {
    model: MODEL,
    max_tokens: maxTokens,
    provider: PROVIDER,
    tool_choice: "auto",
    tools: fixture.tools,
    messages: [
      { role: "system", content: fixture.system },
      { role: "user", content: row.input },
    ],
  };
}

/** True when the first tool call names the expected tool. A reply with no tool call scores false. */
export function scoreChoice(expectedTool, response) {
  const first = response?.choices?.[0]?.message?.tool_calls?.[0]?.function?.name;
  return first === expectedTool;
}

/**
 * Explain one call. outcome: "correct" (first tool call is the expected tool), "wrong_tool" (a call, but another
 * tool), or "no_tool_call" (no call at all). reasoningOnly: no call and no visible text, but reasoning was produced,
 * which is the signature of a reply cut off by max_tokens while thinking.
 */
export function scoreDetailed(expectedTool, response) {
  const choice = response?.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const hadToolCall = toolCalls.length > 0;
  const chosen = hadToolCall ? toolCalls[0]?.function?.name ?? null : null;
  const visibleText = typeof message.content === "string" && message.content.trim().length > 0;
  const hasReasoning = [message.reasoning, message.reasoning_content].some((value) => typeof value === "string" && value.trim().length > 0);
  const usage = response?.usage ?? {};
  const outcome = !hadToolCall ? "no_tool_call" : chosen === expectedTool ? "correct" : "wrong_tool";
  return {
    outcome,
    chosen,
    hadToolCall,
    finishReason: choice.finish_reason ?? null,
    reasoningOnly: !hadToolCall && !visibleText && hasReasoning,
    usage: {
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      totalTokens: usage.total_tokens,
      reasoningTokens: usage.completion_tokens_details?.reasoning_tokens,
    },
  };
}

const ratio = (correct, total) => (total === 0 ? 0 : correct / total);

/** Aggregate per-call records (from scoreDetailed plus id, expected) into accuracy, per tool and failure counts. */
export function aggregateResults(records) {
  const outcomes = { correct: 0, wrong_tool: 0, no_tool_call: 0 };
  const perTool = {};
  const finishReasons = {};
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let reasoningTokens = 0;
  let reasoningOnly = 0;
  for (const record of records) {
    outcomes[record.outcome] += 1;
    const tool = (perTool[record.expected] ??= { total: 0, correct: 0, no_tool_call: 0, wrong_tool: 0 });
    tool.total += 1;
    tool[record.outcome === "correct" ? "correct" : record.outcome] += 1;
    if (record.finishReason) finishReasons[record.finishReason] = (finishReasons[record.finishReason] ?? 0) + 1;
    if (record.reasoningOnly) reasoningOnly += 1;
    usage.promptTokens += record.usage?.promptTokens ?? 0;
    usage.completionTokens += record.usage?.completionTokens ?? 0;
    usage.totalTokens += record.usage?.totalTokens ?? 0;
    reasoningTokens += record.usage?.reasoningTokens ?? 0;
  }
  for (const tool of Object.values(perTool)) tool.accuracy = ratio(tool.correct, tool.total);
  const total = records.length;
  return { total, correct: outcomes.correct, accuracy: ratio(outcomes.correct, total), outcomes, perTool, finishReasons, reasoningOnly, reasoningTokens, usage };
}

/** Dry-run plan: calls, output cap and an upper bound on input tokens (system prompt, tools, task text, every call). */
export function planSummary(rows, runs = DEFAULT_RUNS, { fixture, maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  const calls = rows.length * runs;
  const perTool = Object.fromEntries(DECISION_TOOLS.map((tool) => [tool, rows.filter((row) => row.expected_tool === tool).length]));
  const base = fixture ? fixture.system.length + JSON.stringify(fixture.tools).length : 0;
  const inputChars = rows.reduce((sum, row) => sum + base + row.input.length + MESSAGE_FRAMING_CHARS, 0) * runs;
  return {
    tasks: rows.length,
    runs,
    calls,
    maxTokens,
    maxOutputTokens: calls * maxTokens,
    upperBoundInputTokens: Math.ceil(inputChars / CHARS_PER_TOKEN_UPPER_BOUND),
    estimatedInputTokensAt4CharsPerToken: Math.ceil(inputChars / 4),
    perTool,
  };
}

async function chatOnce(apiKey, request) {
  const response = await fetch(ENDPOINT, { method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(request) });
  if (!response.ok) throw new Error(`tool_choice_provider_status_${response.status}`);
  return response.json();
}

async function runLive({ rows, fixture, runs, maxTokens, outPath, reservationId }) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const results = [];
  for (let run = 1; run <= runs; run++) {
    for (const row of rows) {
      const response = await chatOnce(apiKey, buildChatRequest(row, fixture, { maxTokens }));
      results.push({ run, id: row.id, expected: row.expected_tool, ...scoreDetailed(row.expected_tool, response) });
    }
  }
  const summary = aggregateResults(results);
  const payload = { reservationId, model: MODEL, runs, maxTokens, promptRole: fixture.role, summary, results };
  if (outPath) writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
  return payload;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  const runs = Number(flag("--runs") ?? DEFAULT_RUNS);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("tool_choice_runs_invalid");
  const maxTokens = parseMaxTokens(flag("--max-tokens"));
  const rows = loadDataset(readFileSync(DATASET, "utf8"));
  const fixture = loadPromptFixture(readFileSync(PROMPT_FIXTURE, "utf8"));
  if (!args.includes("--live")) {
    const plan = planSummary(rows, runs, { fixture, maxTokens });
    console.log(JSON.stringify({ mode: "dry-run", ...plan, promptRole: fixture.role, promptSource: fixture.source,
      promptChars: fixture.system.length, toolCount: fixture.tools.length,
      note: "No network call. A live run needs --live, OPENROUTER_API_KEY and --reservation-id from the spend ledger." }, null, 2));
  } else {
    const reservationId = flag("--reservation-id");
    if (!reservationId) throw new Error("tool_choice_live_requires_reservation_id");
    const payload = await runLive({ rows, fixture, runs, maxTokens, outPath: flag("--out"), reservationId });
    console.log(JSON.stringify({ mode: "live", runs, maxTokens, promptRole: fixture.role, ...payload.summary }, null, 2));
  }
}
