import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DECISION_TOOLS,
  DEFAULT_MAX_TOKENS,
  aggregateResults,
  buildChatRequest,
  loadDataset,
  loadPromptFixture,
  parseMaxTokens,
  planSummary,
  scoreChoice,
  scoreDetailed,
} from "../../scripts/glm-tool-choice-bench.mjs";

// D06.8.13 (offline): the 60-task tool-choice dataset is valid, the request is built the way production
// builds a first decision step, scoring and aggregation explain failures, and the bench refuses a live
// run without a spend reservation. No model call and no network are made here.
const ROOT = join(__dirname, "../..");
const BENCH = join(ROOT, "scripts/glm-tool-choice-bench.mjs");
const FIXTURE = join(ROOT, "tests/eval-datasets/tool-choice-prompt-v1.json");
const datasetText = readFileSync(join(ROOT, "tests/eval-datasets/tool-choice-v1.jsonl"), "utf8");

describe("D06.8.13 tool-choice benchmark (offline)", () => {
  it("loads 60 valid tasks with six per decision tool", () => {
    const rows = loadDataset(datasetText);
    expect(rows).toHaveLength(60);
    expect(new Set(rows.map((row) => row.id)).size).toBe(60);
    const plan = planSummary(rows, 3);
    expect(plan.calls).toBe(180);
    for (const tool of DECISION_TOOLS) expect(plan.perTool[tool]).toBe(6);
  });

  it("rejects a malformed or undersized dataset before any call", () => {
    const good = JSON.stringify({ id: "x-1", input: "Open a file.", expected_tool: "Read", tags: [] });
    expect(() => loadDataset(good)).toThrow("tool_choice_dataset_size_1");
    expect(() => loadDataset(`${good}\n{"id":"x-2","input":"hi","expected_tool":"NotATool","tags":[]}`)).toThrow("tool_choice_dataset_tool_invalid_line_2");
    expect(() => loadDataset(`${good}\n${good}`)).toThrow("tool_choice_dataset_id_invalid_line_2");
    expect(() => loadDataset(datasetText.replace("\"expected_tool\": \"Bash\"", "\"expected_tool\": \"Shell\""))).toThrow("tool_choice_dataset_tool_invalid");
  });

  it("builds the request the way production does: production system prompt, decision tools, 1024 tokens", () => {
    const fixture = loadPromptFixture(readFileSync(FIXTURE, "utf8"));
    const request = buildChatRequest({ id: "tc-001", input: "Run the test suite.", expected_tool: "Bash" }, fixture);
    expect(request.model).toBe("z-ai/glm-5.3-flash");
    expect(request.max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(DEFAULT_MAX_TOKENS).toBe(1024);
    expect(request.tool_choice).toBe("auto");
    expect(request.messages).toEqual([
      { role: "system", content: fixture.system },
      { role: "user", content: "Run the test suite." },
    ]);
    expect(request.tools.map((tool) => tool.function.name)).toEqual(DECISION_TOOLS);
    expect(request.provider.sort).toBe("price");
    expect(request.provider.require_parameters).toBe(true);
    expect(request.messages[0].content).not.toBe("Choose the single tool that fits the request.");
  });

  it("parses --max-tokens and refuses a value outside 1..8000", () => {
    expect(parseMaxTokens(undefined)).toBe(1024);
    expect(parseMaxTokens("2048")).toBe(2048);
    expect(() => parseMaxTokens("0")).toThrow("tool_choice_max_tokens_invalid");
    expect(() => parseMaxTokens("abc")).toThrow("tool_choice_max_tokens_invalid");
    expect(() => parseMaxTokens("9000")).toThrow("tool_choice_max_tokens_invalid");
  });

  it("scores the first tool call only; a reply without a tool call is wrong", () => {
    expect(scoreChoice("Read", { choices: [{ message: { tool_calls: [{ function: { name: "Read" } }, { function: { name: "Bash" } }] } }] })).toBe(true);
    expect(scoreChoice("Read", { choices: [{ message: { tool_calls: [{ function: { name: "Bash" } }] } }] })).toBe(false);
    expect(scoreChoice("Read", { choices: [{ message: { content: "I would read the file." } }] })).toBe(false);
  });

  it("records the outcome of each call: correct, wrong_tool, no_tool_call, reasoning-only", () => {
    const usage = { prompt_tokens: 9000, completion_tokens: 1024, total_tokens: 10024 };
    const correct = scoreDetailed("Read", { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "Read" } }] }, }], usage });
    expect(correct).toMatchObject({ outcome: "correct", chosen: "Read", finishReason: "tool_calls", hadToolCall: true, reasoningOnly: false });
    expect(correct.usage).toEqual({ promptTokens: 9000, completionTokens: 1024, totalTokens: 10024 });

    const wrong = scoreDetailed("Read", { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "Bash" } }] } }] });
    expect(wrong).toMatchObject({ outcome: "wrong_tool", chosen: "Bash", hadToolCall: true });

    const prose = scoreDetailed("Read", { choices: [{ finish_reason: "stop", message: { content: "I would read it." } }] });
    expect(prose).toMatchObject({ outcome: "no_tool_call", chosen: null, hadToolCall: false, reasoningOnly: false });

    const thinking = scoreDetailed("Read", { choices: [{ finish_reason: "length", message: { content: null, reasoning: "Let me think about which tool..." } }],
      usage: { prompt_tokens: 9000, completion_tokens: 1024, total_tokens: 10024, completion_tokens_details: { reasoning_tokens: 1000 } } });
    expect(thinking).toMatchObject({ outcome: "no_tool_call", chosen: null, finishReason: "length", reasoningOnly: true });
    expect(thinking.usage.reasoningTokens).toBe(1000);
  });

  it("aggregates accuracy overall and per tool, with counts of no_tool_call and wrong_tool", () => {
    const records = [
      { id: "a", expected: "Read", outcome: "correct", chosen: "Read", finishReason: "tool_calls", reasoningOnly: false, usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
      { id: "b", expected: "Read", outcome: "no_tool_call", chosen: null, finishReason: "length", reasoningOnly: true, usage: { promptTokens: 10, completionTokens: 1024, totalTokens: 1034 } },
      { id: "c", expected: "Glob", outcome: "wrong_tool", chosen: "Grep", finishReason: "tool_calls", reasoningOnly: false, usage: { promptTokens: 10, completionTokens: 3, totalTokens: 13 } },
      { id: "d", expected: "Glob", outcome: "correct", chosen: "Glob", finishReason: "tool_calls", reasoningOnly: false, usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
    ];
    const summary = aggregateResults(records);
    expect(summary).toMatchObject({ total: 4, correct: 2, accuracy: 0.5 });
    expect(summary.outcomes).toEqual({ correct: 2, wrong_tool: 1, no_tool_call: 1 });
    expect(summary.perTool.Read).toEqual({ total: 2, correct: 1, accuracy: 0.5, no_tool_call: 1, wrong_tool: 0 });
    expect(summary.perTool.Glob).toEqual({ total: 2, correct: 1, accuracy: 0.5, no_tool_call: 0, wrong_tool: 1 });
    expect(summary.finishReasons).toEqual({ tool_calls: 3, length: 1 });
    expect(summary.reasoningOnly).toBe(1);
    expect(summary.usage).toEqual({ promptTokens: 40, completionTokens: 1031, totalTokens: 1071 });
  });

  it("the default run is a dry run that prints the plan and makes no call", () => {
    const result = spawnSync(process.execPath, [BENCH], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const plan = JSON.parse(result.stdout);
    expect(plan).toMatchObject({ mode: "dry-run", tasks: 60, calls: 180, maxTokens: 1024, promptRole: "planner" });
    expect(plan.upperBoundInputTokens).toBeGreaterThan(60 * 3 * 1000);
  });

  it("a live run without a spend reservation id refuses before any network call", () => {
    const result = spawnSync(process.execPath, [BENCH, "--live"],
      { encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "" } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("tool_choice_live_requires_reservation_id");
  });
});
