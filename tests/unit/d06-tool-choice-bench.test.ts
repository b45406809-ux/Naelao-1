import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DECISION_TOOLS,
  DEFAULT_MAX_TOKENS,
  ROLES,
  aggregateResults,
  buildChatRequest,
  loadDataset,
  loadPromptFixture,
  parseMaxTokens,
  planSummary,
  scoreChoice,
  scoreDetailed,
} from "../../scripts/glm-tool-choice-bench.mjs";

// D06.8.13 (offline): the 60-task tool-choice dataset is labelled by role (30 worker, 30 planner), the request is
// built from the production system prompt for the row's role, scoring and aggregation explain failures (including
// bad arguments), and the bench refuses a live run without a spend reservation. No model call and no network here.
const ROOT = join(__dirname, "../..");
const BENCH = join(ROOT, "scripts/glm-tool-choice-bench.mjs");
const FIXTURE = join(ROOT, "tests/eval-datasets/tool-choice-prompt-v1.json");
const datasetText = readFileSync(join(ROOT, "tests/eval-datasets/tool-choice-v1.jsonl"), "utf8");
const WORKER_TOOLS = ["Bash", "Read", "Edit", "Glob", "Grep"];
const PLANNER_TOOLS = ["Delegate", "AskUser", "Naelao", "Show", "Discover"];

/** Minimal OpenAI-format tool list for scoring tests: Read requires file_path, Edit requires file_path and old_string. */
const TOOLS = [
  { type: "function", function: { name: "Read", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } },
  { type: "function", function: { name: "Edit", parameters: { type: "object", properties: { file_path: { type: "string" }, old_string: { type: "string" } }, required: ["file_path", "old_string"] } } },
  { type: "function", function: { name: "Glob", parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } } },
];

const toolCall = (name: string, args: unknown) => ({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] } }] });

describe("D06.8.13 tool-choice benchmark (offline)", () => {
  it("loads 60 valid tasks, labelled by role: tc-001..030 worker, tc-031..060 planner", () => {
    const rows = loadDataset(datasetText);
    expect(rows).toHaveLength(60);
    expect(new Set(rows.map((row) => row.id)).size).toBe(60);
    rows.forEach((row, index) => {
      expect(row.role).toBe(index < 30 ? "worker" : "planner");
      expect(row.id).toBe(`tc-${String(index + 1).padStart(3, "0")}`);
    });
    expect(rows.filter((row) => row.role === "worker").every((row) => WORKER_TOOLS.includes(row.expected_tool))).toBe(true);
    expect(rows.filter((row) => row.role === "planner").every((row) => PLANNER_TOOLS.includes(row.expected_tool))).toBe(true);
    const plan = planSummary(rows, 3, { fixtures: undefined });
    expect(plan.calls).toBe(180);
    expect(plan.perRole).toEqual({ planner: { tasks: 30, calls: 90 }, worker: { tasks: 30, calls: 90 } });
    for (const tool of DECISION_TOOLS) expect(plan.perTool[tool]).toBe(6);
  });

  it("rejects a row without a valid role, and a malformed or undersized dataset, before any call", () => {
    const good = JSON.stringify({ id: "x-1", role: "worker", input: "Open a file.", expected_tool: "Read", tags: [] });
    expect(ROLES).toEqual(["planner", "worker"]);
    expect(() => loadDataset(good)).toThrow("tool_choice_dataset_size_1");
    expect(() => loadDataset(JSON.stringify({ id: "x-1", input: "Open a file.", expected_tool: "Read", tags: [] }))).toThrow("tool_choice_dataset_role_invalid_line_1");
    expect(() => loadDataset(JSON.stringify({ id: "x-1", role: "agent", input: "Open a file.", expected_tool: "Read", tags: [] }))).toThrow("tool_choice_dataset_role_invalid_line_1");
    expect(() => loadDataset(`${good}\n{"id":"x-2","role":"sub","input":"hi","expected_tool":"Read","tags":[]}`)).toThrow("tool_choice_dataset_role_invalid_line_2");
    expect(() => loadDataset(`${good}\n{"id":"x-2","role":"worker","input":"hi","expected_tool":"NotATool","tags":[]}`)).toThrow("tool_choice_dataset_tool_invalid_line_2");
    expect(() => loadDataset(`${good}\n${good}`)).toThrow("tool_choice_dataset_id_invalid_line_2");
    expect(() => loadDataset(datasetText.replace("\"expected_tool\": \"Bash\"", "\"expected_tool\": \"Shell\""))).toThrow("tool_choice_dataset_tool_invalid");
  });

  it("loads one production prompt per role from the fixture and rejects a fixture with a missing role", () => {
    const fixtures = loadPromptFixture(readFileSync(FIXTURE, "utf8"));
    expect(Object.keys(fixtures).sort()).toEqual(["planner", "worker"]);
    expect(fixtures.planner.role).toBe("planner");
    expect(fixtures.worker.role).toBe("worker");
    expect(fixtures.worker.system).toContain("Role: worker");
    expect(fixtures.planner.system).toContain("Role: planner");
    expect(fixtures.worker.system).not.toBe(fixtures.planner.system);
    for (const role of ROLES) expect(fixtures[role].tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(DECISION_TOOLS);
    const planOnly = JSON.stringify({ planner: fixtures.planner });
    expect(() => loadPromptFixture(planOnly)).toThrow("tool_choice_prompt_role_missing_worker");
  });

  it("builds the request the way production does: the row's role prompt, decision tools, 1024 tokens", () => {
    const fixtures = loadPromptFixture(readFileSync(FIXTURE, "utf8"));
    const worker = buildChatRequest({ id: "tc-001", role: "worker", input: "Run the test suite.", expected_tool: "Bash" }, fixtures);
    expect(worker.model).toBe("z-ai/glm-5.3-flash");
    expect(worker.max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(DEFAULT_MAX_TOKENS).toBe(1024);
    expect(worker.tool_choice).toBe("auto");
    expect(worker.messages).toEqual([
      { role: "system", content: fixtures.worker.system },
      { role: "user", content: "Run the test suite." },
    ]);
    expect(worker.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(DECISION_TOOLS);
    expect(worker.provider.sort).toBe("price");
    expect(worker.provider.require_parameters).toBe(true);

    const planner = buildChatRequest({ id: "tc-031", role: "planner", input: "Investigate the deploy.", expected_tool: "Delegate" }, fixtures);
    expect(planner.messages[0].content).toBe(fixtures.planner.system);
    expect(planner.messages[0].content).not.toBe(worker.messages[0].content);
  });

  it("parses --max-tokens and refuses a value outside 1..8000", () => {
    expect(parseMaxTokens(undefined)).toBe(1024);
    expect(parseMaxTokens("2048")).toBe(2048);
    expect(() => parseMaxTokens("0")).toThrow("tool_choice_max_tokens_invalid");
    expect(() => parseMaxTokens("abc")).toThrow("tool_choice_max_tokens_invalid");
    expect(() => parseMaxTokens("9000")).toThrow("tool_choice_max_tokens_invalid");
  });

  it("scoreChoice still reads the first tool call name only", () => {
    expect(scoreChoice("Read", { choices: [{ message: { tool_calls: [{ function: { name: "Read" } }, { function: { name: "Bash" } }] } }] })).toBe(true);
    expect(scoreChoice("Read", { choices: [{ message: { tool_calls: [{ function: { name: "Bash" } }] } }] })).toBe(false);
    expect(scoreChoice("Read", { choices: [{ message: { content: "I would read the file." } }] })).toBe(false);
  });

  it("counts a call as correct only when the name matches and every required argument is present", () => {
    expect(scoreDetailed("Read", toolCall("Read", { file_path: "a.md" }), TOOLS)).toMatchObject({ outcome: "correct", chosen: "Read" });
    // Extra arguments are allowed; only the required ones are checked.
    expect(scoreDetailed("Read", toolCall("Read", { file_path: "a.md", offset: 3 }), TOOLS).outcome).toBe("correct");
    // Right name, a required argument missing: bad_args, not correct.
    expect(scoreDetailed("Edit", toolCall("Edit", { file_path: "a.md" }), TOOLS)).toMatchObject({ outcome: "bad_args", chosen: "Edit", hadToolCall: true });
    // Right name, arguments that are not JSON: bad_args.
    expect(scoreDetailed("Read", toolCall("Read", "{file_path:"), TOOLS).outcome).toBe("bad_args");
    // Right name, arguments that are JSON but not an object: bad_args.
    expect(scoreDetailed("Read", toolCall("Read", "[1,2]"), TOOLS).outcome).toBe("bad_args");
    // Wrong name wins over argument checks.
    expect(scoreDetailed("Read", toolCall("Glob", {}), TOOLS).outcome).toBe("wrong_tool");
  });

  it("records the outcome of each call: correct, wrong_tool, bad_args, no_tool_call, reasoning-only", () => {
    const usage = { prompt_tokens: 9000, completion_tokens: 1024, total_tokens: 10024 };
    const correct = scoreDetailed("Read", { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "Read", arguments: "{\"file_path\":\"a\"}" } }] } }], usage }, TOOLS);
    expect(correct).toMatchObject({ outcome: "correct", chosen: "Read", finishReason: "tool_calls", hadToolCall: true, reasoningOnly: false });
    expect(correct.usage).toEqual({ promptTokens: 9000, completionTokens: 1024, totalTokens: 10024 });

    const wrong = scoreDetailed("Read", toolCall("Bash", { command: "ls" }), TOOLS);
    expect(wrong).toMatchObject({ outcome: "wrong_tool", chosen: "Bash", hadToolCall: true });

    const prose = scoreDetailed("Read", { choices: [{ finish_reason: "stop", message: { content: "I would read it." } }] }, TOOLS);
    expect(prose).toMatchObject({ outcome: "no_tool_call", chosen: null, hadToolCall: false, reasoningOnly: false });

    const thinking = scoreDetailed("Read", { choices: [{ finish_reason: "length", message: { content: null, reasoning: "Let me think about which tool..." } }],
      usage: { prompt_tokens: 9000, completion_tokens: 1024, total_tokens: 10024, completion_tokens_details: { reasoning_tokens: 1000 } } }, TOOLS);
    expect(thinking).toMatchObject({ outcome: "no_tool_call", chosen: null, finishReason: "length", reasoningOnly: true });
    expect(thinking.usage.reasoningTokens).toBe(1000);
  });

  it("aggregates overall, per role and per tool, with counts of every outcome including bad_args", () => {
    const usage = (n: number) => ({ promptTokens: 10, completionTokens: n, totalTokens: 10 + n });
    const records = [
      { id: "a", role: "worker", expected: "Read", outcome: "correct", chosen: "Read", finishReason: "tool_calls", reasoningOnly: false, usage: usage(2) },
      { id: "b", role: "worker", expected: "Read", outcome: "no_tool_call", chosen: null, finishReason: "length", reasoningOnly: true, usage: usage(1024) },
      { id: "c", role: "worker", expected: "Glob", outcome: "wrong_tool", chosen: "Grep", finishReason: "tool_calls", reasoningOnly: false, usage: usage(3) },
      { id: "d", role: "worker", expected: "Glob", outcome: "correct", chosen: "Glob", finishReason: "tool_calls", reasoningOnly: false, usage: usage(2) },
      { id: "e", role: "planner", expected: "Delegate", outcome: "bad_args", chosen: "Delegate", finishReason: "tool_calls", reasoningOnly: false, usage: usage(4) },
    ];
    const summary = aggregateResults(records);
    expect(summary).toMatchObject({ total: 5, correct: 2, accuracy: 0.4 });
    expect(summary.outcomes).toEqual({ correct: 2, wrong_tool: 1, no_tool_call: 1, bad_args: 1 });
    expect(summary.perRole.worker).toEqual({ total: 4, correct: 2, accuracy: 0.5, no_tool_call: 1, wrong_tool: 1, bad_args: 0 });
    expect(summary.perRole.planner).toEqual({ total: 1, correct: 0, accuracy: 0, no_tool_call: 0, wrong_tool: 0, bad_args: 1 });
    expect(summary.perTool.Read).toEqual({ total: 2, correct: 1, accuracy: 0.5, no_tool_call: 1, wrong_tool: 0, bad_args: 0 });
    expect(summary.perTool.Glob).toEqual({ total: 2, correct: 1, accuracy: 0.5, no_tool_call: 0, wrong_tool: 1, bad_args: 0 });
    expect(summary.perTool.Delegate).toEqual({ total: 1, correct: 0, accuracy: 0, no_tool_call: 0, wrong_tool: 0, bad_args: 1 });
    expect(summary.finishReasons).toEqual({ tool_calls: 4, length: 1 });
    expect(summary.reasoningOnly).toBe(1);
    expect(summary.usage).toEqual({ promptTokens: 50, completionTokens: 1035, totalTokens: 1085 });
  });

  it("the default run is a dry run that prints per-role calls and both input-token bounds, and makes no call", () => {
    const result = spawnSync(process.execPath, [BENCH], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const plan = JSON.parse(result.stdout);
    expect(plan).toMatchObject({ mode: "dry-run", tasks: 60, calls: 180, maxTokens: 1024, promptRoles: ["planner", "worker"] });
    expect(plan.perRole).toEqual({ planner: { tasks: 30, calls: 90 }, worker: { tasks: 30, calls: 90 } });
    expect(plan.upperBoundInputTokens).toBeGreaterThan(60 * 3 * 1000);
    expect(plan.estimatedInputTokensAt4CharsPerToken).toBeGreaterThan(0);
    // 2 chars/token is the safe bound, 4 chars/token the estimate: the bound is never below the estimate.
    expect(plan.upperBoundInputTokens).toBeGreaterThanOrEqual(plan.estimatedInputTokensAt4CharsPerToken * 2 - 1);
  });

  it("the plan sums each role's own prompt and tools per call", () => {
    const fixtures = loadPromptFixture(readFileSync(FIXTURE, "utf8"));
    const rows = loadDataset(datasetText);
    const plan = planSummary(rows, 1, { fixtures });
    const toolChars = JSON.stringify(fixtures.worker.tools).length;
    const expectedChars = rows.reduce((sum, row) => {
      const fixture = fixtures[row.role as "planner" | "worker"];
      return sum + fixture.system.length + JSON.stringify(fixture.tools).length + row.input.length + 50;
    }, 0);
    expect(plan.upperBoundInputTokens).toBe(Math.ceil(expectedChars / 2));
    expect(plan.estimatedInputTokensAt4CharsPerToken).toBe(Math.ceil(expectedChars / 4));
    expect(toolChars).toBeGreaterThan(0);
  });

  it("a live run without a spend reservation id refuses before any network call", () => {
    const result = spawnSync(process.execPath, [BENCH, "--live"],
      { encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "" } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("tool_choice_live_requires_reservation_id");
  });
});
