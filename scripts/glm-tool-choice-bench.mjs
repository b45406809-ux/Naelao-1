#!/usr/bin/env node
// Tool-choice benchmark (D06.8.13, spec D06-B1 TC), dataset v2. Each call is the production first decision step for the
// row's role: the planner or worker system prompt, the decision tools that role is offered by production, and the task
// framed as NaelaoAgentDO.ts frames it (planner-first.ts framePlannerFirstGoal). All of that is drift-guarded against
// source by workers/agents/src/script-engine/d06-tool-choice-fixture.test.ts (tests/eval-datasets/tool-choice-prompt-v2.json).
// Each row lists the tools it accepts (accepted_tools) and the tool it tests (intent); labelling rules are in
// docs/quality/components/D06/D06-8-13-tool-choice-bench.md.
// Default is a dry run: it validates the dataset and the prompt fixture, prints the call plan per role and upper and
// estimated bounds on input tokens, and makes no network call. A live run needs --live, OPENROUTER_API_KEY and a spend
// reservation id from scripts/qa/spend-ledger.mjs (reserve first, settle after).
// Usage: node scripts/glm-tool-choice-bench.mjs [--dataset <file>] [--live --reservation-id <id> --out <file>] [--runs 3] [--max-tokens 8000]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DECISION_TOOLS = ["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Picture", "Discover", "Speak"];
export const ROLES = ["planner", "worker"];
export const SPLITS = ["dev", "heldout"];
export const DEFAULT_RUNS = 3;
// Production's decision cap (reasoner.ts, max_tokens 8000). Reasoning shares this cap, so a smaller cap can end a reply
// with no call at all: at 1024, 15 of 240 baseline calls were cut off while reasoning.
export const DEFAULT_MAX_TOKENS = 8000;
export const MAX_TOKENS_CEILING = 8000;
export const TASK_PLACEHOLDER = "{{TASK}}";
// Upper bound: 2 characters per token is conservative for JSON, English and most scripts (a 4-char estimate is shown too).
const CHARS_PER_TOKEN_UPPER_BOUND = 2;
const CHARS_PER_TOKEN_ESTIMATE = 4;
// Chat envelope around each call (role markers, JSON keys, model and routing fields), counted per call.
const CHAT_ENVELOPE_CHARS = 50;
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
const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATASET = resolve(HERE, "../tests/eval-datasets/tool-choice-v2.jsonl");
const PROMPT_FIXTURE = resolve(HERE, "../tests/eval-datasets/tool-choice-prompt-v2.json");
const OUTCOMES = ["correct", "wrong_tool", "bad_args", "no_tool_call"];
const EXACT_TEXT_TAG = "edit-exact-text";

/** The tool names each role is offered in the fixture, in production order: { planner: [...], worker: [...] }. */
export function roleToolsOf(fixtures) {
  return Object.fromEntries(ROLES.map((role) => [role, fixtures[role].tools.map((tool) => tool.function.name)]));
}

/**
 * Parse and validate the dataset (v2). Throws on the first malformed row so a bad file never reaches a model. A row's
 * accepted tools must be offered to its role in the fixture (roleTools), so no row can be scored on a tool production
 * never shows that role. An Edit is accepted only on a row tagged edit-exact-text, which carries the old and new text.
 */
export function loadDataset(text, roleTools) {
  const rows = [];
  const ids = new Set();
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const at = index + 1;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`tool_choice_dataset_invalid_json_line_${at}`); }
    if (typeof row.id !== "string" || ids.has(row.id)) throw new Error(`tool_choice_dataset_id_invalid_line_${at}`);
    if (!ROLES.includes(row.role)) throw new Error(`tool_choice_dataset_role_invalid_line_${at}`);
    if (typeof row.input !== "string" || row.input.length < 1 || row.input.length > MAX_INPUT_CHARS) throw new Error(`tool_choice_dataset_input_invalid_line_${at}`);
    if (!Array.isArray(row.accepted_tools) || row.accepted_tools.length === 0 || new Set(row.accepted_tools).size !== row.accepted_tools.length) {
      throw new Error(`tool_choice_dataset_accepted_invalid_line_${at}`);
    }
    for (const tool of row.accepted_tools) {
      if (!DECISION_TOOLS.includes(tool)) throw new Error(`tool_choice_dataset_tool_invalid_line_${at}`);
      if (!roleTools?.[row.role]?.includes(tool)) throw new Error(`tool_choice_dataset_tool_not_offered_line_${at}`);
    }
    if (!SPLITS.includes(row.split)) throw new Error(`tool_choice_dataset_split_invalid_line_${at}`);
    if (!DECISION_TOOLS.includes(row.intent) || !roleTools?.[row.role]?.includes(row.intent)) throw new Error(`tool_choice_dataset_intent_invalid_line_${at}`);
    if (!Array.isArray(row.tags)) throw new Error(`tool_choice_dataset_tags_invalid_line_${at}`);
    if (typeof row.note !== "string") throw new Error(`tool_choice_dataset_note_invalid_line_${at}`);
    if (row.accepted_tools.includes("Edit") && !row.tags.includes(EXACT_TEXT_TAG)) throw new Error(`tool_choice_dataset_edit_without_exact_text_line_${at}`);
    ids.add(row.id);
    rows.push(row);
  });
  if (rows.length !== 80) throw new Error(`tool_choice_dataset_size_${rows.length}`);
  return rows;
}

/**
 * Parse the production prompt fixtures: { planner: {...}, worker: {...} }. Each role carries its system message, the
 * OpenAI-format decision tools it is offered (a subset of DECISION_TOOLS in production order), and the framing template
 * with one TASK_PLACEHOLDER where the row's task goes.
 */
export function loadPromptFixture(text) {
  const fixtures = JSON.parse(text);
  const loaded = {};
  for (const role of ROLES) {
    const fixture = fixtures?.[role];
    if (!fixture || typeof fixture !== "object") throw new Error(`tool_choice_prompt_role_missing_${role}`);
    if (fixture.role !== role) throw new Error(`tool_choice_prompt_role_invalid_${role}`);
    if (typeof fixture.system !== "string" || fixture.system.length < 1000) throw new Error(`tool_choice_prompt_system_invalid_${role}`);
    if (!Array.isArray(fixture.tools)) throw new Error(`tool_choice_prompt_tools_invalid_${role}`);
    const names = fixture.tools.map((tool) => tool?.function?.name);
    const inOrder = DECISION_TOOLS.filter((name) => names.includes(name));
    if (names.length === 0 || JSON.stringify(names) !== JSON.stringify(inOrder)) throw new Error(`tool_choice_prompt_tools_mismatch_${role}`);
    const template = fixture.framing?.template;
    if (typeof template !== "string" || template.split(TASK_PLACEHOLDER).length !== 2) throw new Error(`tool_choice_prompt_framing_invalid_${role}`);
    loaded[role] = fixture;
  }
  return loaded;
}

/** The --max-tokens value: default 8000 (production's cap), an integer from 1 to 8000. */
export function parseMaxTokens(value) {
  if (value === undefined) return DEFAULT_MAX_TOKENS;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_TOKENS_CEILING) throw new Error("tool_choice_max_tokens_invalid");
  return parsed;
}

/** The user message for one task: the role's production framing with the task text in place of the placeholder. */
export function frameTask(fixture, input) {
  return fixture.framing.template.split(TASK_PLACEHOLDER).join(input);
}

/** Chat request for one task, built the way production sends a decision step for the row's role. */
export function buildChatRequest(row, fixtures, { maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  const fixture = fixtures[row.role];
  if (!fixture) throw new Error(`tool_choice_prompt_role_missing_${row.role}`);
  return {
    model: MODEL,
    max_tokens: maxTokens,
    provider: PROVIDER,
    tool_choice: "auto",
    tools: fixture.tools,
    messages: [
      { role: "system", content: fixture.system },
      { role: "user", content: frameTask(fixture, row.input) },
    ],
  };
}

/** True when the first tool call names one of the accepted tools. A reply with no tool call scores false. */
export function scoreChoice(acceptedTools, response) {
  const accepted = Array.isArray(acceptedTools) ? acceptedTools : [acceptedTools];
  const first = response?.choices?.[0]?.message?.tool_calls?.[0]?.function?.name;
  return accepted.includes(first);
}

/** The required parameter names of a named tool in the OpenAI-format tool list (empty when the tool is unknown). */
function requiredParams(tools, name) {
  const tool = (tools ?? []).find((candidate) => candidate?.function?.name === name);
  const required = tool?.function?.parameters?.required;
  return Array.isArray(required) ? required : [];
}

/** Parse the first call's arguments as a JSON object and check every required parameter is present. */
function argsValid(call, required) {
  const raw = call?.function?.arguments;
  let args;
  if (typeof raw === "string") {
    try { args = JSON.parse(raw); } catch { return false; }
  } else {
    args = raw;
  }
  if (args === null || typeof args !== "object" || Array.isArray(args)) return false;
  return required.every((key) => args[key] !== undefined);
}

/**
 * Explain one call. outcome: "correct" (first tool call is one of the accepted tools and carries every required argument
 * of that tool's schema), "wrong_tool" (a call, but not an accepted tool), "bad_args" (an accepted tool, but its arguments
 * are not a JSON object or miss a required parameter), or "no_tool_call" (no call at all). reasoningOnly: no call and no
 * visible text, but reasoning was produced, the signature of a reply cut off by max_tokens while thinking. `tools` is the
 * OpenAI-format tool list the call was made with (the required parameters come from it).
 */
export function scoreDetailed(acceptedTools, response, tools) {
  const accepted = Array.isArray(acceptedTools) ? acceptedTools : [acceptedTools];
  const choice = response?.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const hadToolCall = toolCalls.length > 0;
  const chosen = hadToolCall ? toolCalls[0]?.function?.name ?? null : null;
  const visibleText = typeof message.content === "string" && message.content.trim().length > 0;
  const hasReasoning = [message.reasoning, message.reasoning_content].some((value) => typeof value === "string" && value.trim().length > 0);
  const usage = response?.usage ?? {};
  let outcome;
  if (!hadToolCall) outcome = "no_tool_call";
  else if (!accepted.includes(chosen)) outcome = "wrong_tool";
  else outcome = argsValid(toolCalls[0], requiredParams(tools, chosen)) ? "correct" : "bad_args";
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

const emptyBucket = () => ({ total: 0, correct: 0, accuracy: 0, no_tool_call: 0, wrong_tool: 0, bad_args: 0 });

function tally(bucket, outcome) {
  bucket.total += 1;
  bucket[outcome] += 1;
}

/**
 * Aggregate per-call records (from scoreDetailed plus id, role, split, intent) into accuracy overall, per role and per
 * intent tool, with counts of every outcome in each bucket.
 */
export function aggregateResults(records) {
  const outcomes = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
  const perRole = {};
  const perTool = {};
  const finishReasons = {};
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let reasoningTokens = 0;
  let reasoningOnly = 0;
  for (const record of records) {
    outcomes[record.outcome] += 1;
    tally(perRole[record.role] ??= emptyBucket(), record.outcome);
    tally(perTool[record.intent] ??= emptyBucket(), record.outcome);
    if (record.finishReason) finishReasons[record.finishReason] = (finishReasons[record.finishReason] ?? 0) + 1;
    if (record.reasoningOnly) reasoningOnly += 1;
    usage.promptTokens += record.usage?.promptTokens ?? 0;
    usage.completionTokens += record.usage?.completionTokens ?? 0;
    usage.totalTokens += record.usage?.totalTokens ?? 0;
    reasoningTokens += record.usage?.reasoningTokens ?? 0;
  }
  for (const bucket of [...Object.values(perRole), ...Object.values(perTool)]) {
    bucket.accuracy = ratio(bucket.correct, bucket.total);
  }
  const total = records.length;
  return { total, correct: outcomes.correct, accuracy: ratio(outcomes.correct, total), outcomes, perRole, perTool, finishReasons, reasoningOnly, reasoningTokens, usage };
}

/** Overall, dev and heldout aggregates. Held-out rows are reported separately and are never used to adjust labels. */
export function aggregateBySplit(records) {
  return {
    overall: aggregateResults(records),
    dev: aggregateResults(records.filter((record) => record.split === "dev")),
    heldout: aggregateResults(records.filter((record) => record.split === "heldout")),
  };
}

/**
 * Dry-run plan: calls per role, per split and per intent tool, the output cap, and upper and estimated bounds on input
 * tokens. Each call counts its role's system prompt, its tool JSON and its framed task, plus the chat envelope.
 */
export function planSummary(rows, runs = DEFAULT_RUNS, { fixtures, roleTools, maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  const calls = rows.length * runs;
  const perIntent = Object.fromEntries(DECISION_TOOLS.map((tool) => [tool, rows.filter((row) => row.intent === tool).length]));
  const split = Object.fromEntries(SPLITS.map((name) => [name, rows.filter((row) => row.split === name).length]));
  const roleChars = (role) => {
    const fixture = fixtures?.[role];
    if (!fixture) return 0;
    const fixed = fixture.system.length + JSON.stringify(fixture.tools).length + CHAT_ENVELOPE_CHARS;
    const framingChars = fixture.framing.template.length - TASK_PLACEHOLDER.length;
    return { fixed, framingChars };
  };
  const perRole = Object.fromEntries(ROLES.map((role) => {
    const roleRows = rows.filter((row) => row.role === role);
    const base = roleChars(role);
    const inputChars = roleRows.reduce((sum, row) => sum + (base ? base.fixed + base.framingChars + row.input.length : 0), 0) * runs;
    return [role, {
      tasks: roleRows.length,
      calls: roleRows.length * runs,
      upperBoundInputTokens: Math.ceil(inputChars / CHARS_PER_TOKEN_UPPER_BOUND),
      estimatedInputTokensAt4CharsPerToken: Math.ceil(inputChars / CHARS_PER_TOKEN_ESTIMATE),
      tools: roleTools?.[role] ?? [],
    }];
  }));
  // Rows whose intent is a tool their role is not offered are kept out of scoring and counted here. The loader refuses
  // such rows, so this stays 0 for a valid dataset; the count is printed so a change is visible.
  const unscoredShowRows = rows.filter((row) => row.intent === "Show" && !roleTools?.[row.role]?.includes("Show")).length;
  return {
    tasks: rows.length,
    runs,
    calls,
    split,
    perRole,
    maxTokens,
    maxOutputTokens: calls * maxTokens,
    upperBoundInputTokens: ROLES.reduce((sum, role) => sum + perRole[role].upperBoundInputTokens, 0),
    estimatedInputTokensAt4CharsPerToken: ROLES.reduce((sum, role) => sum + perRole[role].estimatedInputTokensAt4CharsPerToken, 0),
    perIntent,
    unscoredShowRows,
  };
}

async function chatOnce(apiKey, request) {
  const response = await fetch(ENDPOINT, { method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(request) });
  if (!response.ok) throw new Error(`tool_choice_provider_status_${response.status}`);
  return response.json();
}

async function runLive({ rows, fixtures, runs, maxTokens, outPath, reservationId }) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const results = [];
  for (let run = 1; run <= runs; run++) {
    for (const row of rows) {
      const request = buildChatRequest(row, fixtures, { maxTokens });
      const response = await chatOnce(apiKey, request);
      results.push({ run, id: row.id, role: row.role, split: row.split, intent: row.intent, accepted: row.accepted_tools,
        ...scoreDetailed(row.accepted_tools, response, request.tools) });
    }
  }
  const summary = aggregateBySplit(results);
  const payload = { reservationId, model: MODEL, runs, maxTokens, promptRoles: ROLES, summary, results };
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
  const fixtures = loadPromptFixture(readFileSync(PROMPT_FIXTURE, "utf8"));
  const roleTools = roleToolsOf(fixtures);
  const datasetPath = flag("--dataset") ? resolve(flag("--dataset")) : DEFAULT_DATASET;
  const rows = loadDataset(readFileSync(datasetPath, "utf8"), roleTools);
  if (!args.includes("--live")) {
    const plan = planSummary(rows, runs, { fixtures, roleTools, maxTokens });
    console.log(JSON.stringify({ mode: "dry-run", dataset: datasetPath, ...plan, promptRoles: ROLES,
      promptSources: Object.fromEntries(ROLES.map((role) => [role, fixtures[role].source])),
      promptChars: Object.fromEntries(ROLES.map((role) => [role, fixtures[role].system.length])),
      note: "No network call. A live run needs --live, OPENROUTER_API_KEY and --reservation-id from the spend ledger." }, null, 2));
  } else {
    const reservationId = flag("--reservation-id");
    if (!reservationId) throw new Error("tool_choice_live_requires_reservation_id");
    const payload = await runLive({ rows, fixtures, runs, maxTokens, outPath: flag("--out"), reservationId });
    console.log(JSON.stringify({ mode: "live", runs, maxTokens, promptRoles: ROLES, ...payload.summary }, null, 2));
  }
}
