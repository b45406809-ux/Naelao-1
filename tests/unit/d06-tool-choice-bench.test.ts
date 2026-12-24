import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DECISION_TOOLS,
  DEFAULT_MAX_TOKENS,
  ROLES,
  aggregateBySplit,
  aggregateResults,
  buildChatRequest,
  loadDataset,
  loadPromptFixture,
  parseMaxTokens,
  planSummary,
  roleToolsOf,
  scoreChoice,
  scoreDetailed,
} from "../../scripts/glm-tool-choice-bench.mjs";

// D06.8.13 (offline), dataset v2. Each row names the tools it accepts (accepted_tools) and the tool it tests (intent).
// Rows are labelled planner or worker; each accepted tool must be one the row's role is offered in production (the
// fixture). Scoring, aggregation and the dry run are checked here. No model call and no network.
const ROOT = join(__dirname, "../..");
const BENCH = join(ROOT, "scripts/glm-tool-choice-bench.mjs");
const FIXTURE = join(ROOT, "tests/eval-datasets/tool-choice-prompt-v2.json");
const DATASET = join(ROOT, "tests/eval-datasets/tool-choice-v2.jsonl");
const datasetText = readFileSync(DATASET, "utf8");
const fixtures = loadPromptFixture(readFileSync(FIXTURE, "utf8"));
const roleTools = roleToolsOf(fixtures);
const rows = loadDataset(datasetText, roleTools);
const SCORED = ["Bash", "Edit", "Read", "Glob", "Grep", "AskUser", "Delegate", "Naelao", "Show", "Discover"];

/** Minimal OpenAI-format tool list for scoring: Read requires file_path, Edit requires file_path and old_text. */
const TOOLS = [
  { type: "function", function: { name: "Read", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } },
  { type: "function", function: { name: "Edit", parameters: { type: "object", properties: { file_path: { type: "string" }, old_text: { type: "string" } }, required: ["file_path", "old_text"] } } },
  { type: "function", function: { name: "Glob", parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } } },
  { type: "function", function: { name: "Grep", parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } } },
];
const toolCall = (name: string, args: unknown) => ({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] } }] });
const rowJson = (overrides: Record<string, unknown> = {}) => JSON.stringify({ id: "x-1", role: "worker", input: "Open a file.", accepted_tools: ["Read"], split: "dev", intent: "Read", tags: [], note: "", ...overrides });

describe("D06.8.13 tool-choice dataset v2", () => {
  it("loads 80 valid tasks, 40 per role, 20 held out, spread over roles and tools", () => {
    expect(rows).toHaveLength(80);
    expect(new Set(rows.map((row) => row.id)).size).toBe(80);
    expect(rows.filter((row) => row.role === "planner")).toHaveLength(40);
    expect(rows.filter((row) => row.role === "worker")).toHaveLength(40);
    expect(rows.filter((row) => row.split === "heldout")).toHaveLength(20);
    expect(rows.filter((row) => row.split === "dev")).toHaveLength(60);
    for (const tool of SCORED) {
      expect(rows.some((row) => row.split === "heldout" && row.intent === tool)).toBe(true);
    }
    expect(rows.some((row) => row.split === "heldout" && row.role === "planner")).toBe(true);
    expect(rows.some((row) => row.split === "heldout" && row.role === "worker")).toBe(true);
  });

  it("tests each scored tool with at least 8 rows, except Edit, which has the owner's 6 edit-type rows", () => {
    for (const tool of SCORED) {
      const count = rows.filter((row) => row.intent === tool).length;
      if (tool === "Edit") expect(count).toBe(6);
      else expect(count).toBeGreaterThanOrEqual(8);
    }
  });

  it("every accepted tool is offered to the row's role, and the planner never accepts Bash or Edit", () => {
    for (const row of rows) {
      for (const tool of row.accepted_tools) expect(roleTools[row.role]).toContain(tool);
    }
    expect(rows.filter((row) => row.role === "planner").some((row) => row.accepted_tools.includes("Bash") || row.accepted_tools.includes("Edit"))).toBe(false);
  });

  it("labels AskUser, Naelao, Discover and Bash rows to accept exactly their own tool", () => {
    for (const tool of ["AskUser", "Naelao", "Discover", "Bash"]) {
      for (const row of rows.filter((candidate) => candidate.intent === tool)) expect(row.accepted_tools).toEqual([tool]);
    }
  });

  it("labels Delegate rows to accept Delegate or Naelao, and admits read-first tools only when the note says so", () => {
    for (const row of rows.filter((candidate) => candidate.intent === "Delegate")) {
      const readFirst = row.accepted_tools.filter((tool) => ["Read", "Glob", "Grep"].includes(tool));
      expect(row.accepted_tools.filter((tool) => tool === "Delegate" || tool === "Naelao")).toEqual(["Delegate", "Naelao"]);
      if (readFirst.length) expect(row.note).toMatch(/inspect/i);
    }
  });

  it("accepts Edit only for rows that carry the exact text (tag and two quoted spans), and never for read-first rows", () => {
    const editRows = rows.filter((row) => row.intent === "Edit");
    const exact = editRows.filter((row) => row.accepted_tools.includes("Edit"));
    const readFirst = editRows.filter((row) => !row.accepted_tools.includes("Edit"));
    expect(exact).toHaveLength(4);
    expect(readFirst).toHaveLength(2);
    for (const row of exact) {
      expect(row.tags).toContain("edit-exact-text");
      expect((row.input.match(/"[^"]+"|`[^`]+`/g) ?? []).length).toBeGreaterThanOrEqual(2);
    }
    for (const row of readFirst) expect(row.accepted_tools).toEqual(expect.arrayContaining(["Read", "Grep", "Glob"]));
  });

  it("v3: exact-text Edit rows accept [Edit, Read], and a read-first Edit row never accepts Edit", () => {
    const exact = rows.filter((row) => row.intent === "Edit" && row.tags.includes("edit-exact-text"));
    expect(exact).toHaveLength(4);
    for (const row of exact) expect(row.accepted_tools, row.id).toEqual(["Edit", "Read"]);
    for (const row of rows.filter((candidate) => candidate.intent === "Edit" && !candidate.tags.includes("edit-exact-text"))) {
      expect(row.accepted_tools, row.id).not.toContain("Edit");
    }
  });

  it("v3: every Show row carries its data in the input (a proxy: two numbers, a pipe table, or three comma-separated values)", () => {
    const shows = rows.filter((row) => row.intent === "Show");
    expect(shows).toHaveLength(8);
    for (const row of shows) {
      const numbers = row.input.match(/\d+(\.\d+)?/g) ?? [];
      const hasData = numbers.length >= 2 || row.input.includes("|") || /\b\w+, \w+, \w+\b/.test(row.input);
      expect(hasData, row.id).toBe(true);
      expect(row.accepted_tools, row.id).toEqual(["Show"]);
    }
  });

  it("v3: a row that names a file gets no Glob or Grep unless it tests them, and Delegate, AskUser, Naelao and Discover rows get no inspection tool", () => {
    const namesFile = /\b[\w-]+\.(ts|tsx|md|json|jsonl|mjs|sql|toml|ya?ml|js)\b/;
    for (const row of rows.filter((candidate) => candidate.intent !== "Glob" && candidate.intent !== "Grep" && namesFile.test(candidate.input))) {
      expect(row.accepted_tools.filter((tool) => tool === "Glob" || tool === "Grep"), row.id).toEqual([]);
    }
    for (const row of rows.filter((candidate) => ["Delegate", "AskUser", "Naelao", "Discover"].includes(candidate.intent))) {
      if (row.intent === "Delegate" && /inspect/i.test(row.note)) continue; // p2-012: inspect-first allowed by its note (v2, unchanged)
      expect(row.accepted_tools.filter((tool) => ["Bash", "Edit", "Read", "Glob", "Grep"].includes(tool)), row.id).toEqual([]);
    }
  });

  it("v3: keeps the v2 ids and splits (ids 001 to 040 per role; 031 to 040 held out) and pins the nine v3 rows", () => {
    const ids = rows.map((row) => row.id).sort();
    const expected = [...Array.from({ length: 40 }, (_, i) => `w2-${String(i + 1).padStart(3, "0")}`), ...Array.from({ length: 40 }, (_, i) => `p2-${String(i + 1).padStart(3, "0")}`)].sort();
    expect(ids).toEqual(expected);
    for (const row of rows) expect(row.split === "heldout", row.id).toBe(Number(row.id.slice(3)) >= 31);
    expect(rows.filter((row) => row.tags.includes("label-v3")).map((row) => row.id).sort()).toEqual(
      ["p2-019", "p2-020", "p2-022", "p2-023", "p2-037", "w2-008", "w2-009", "w2-010", "w2-033"].sort(),
    );
  });

  it("v3: the loader still refuses an accepted tool its role is not offered (Show for a worker, Edit for a planner, Naelao for a worker)", () => {
    expect(() => loadDataset(rowJson({ role: "worker", accepted_tools: ["Show"], intent: "Show" }), roleTools)).toThrow("tool_choice_dataset_tool_not_offered_line_1");
    expect(() => loadDataset(rowJson({ role: "planner", accepted_tools: ["Edit"], intent: "Edit", tags: ["edit-exact-text"] }), roleTools)).toThrow("tool_choice_dataset_tool_not_offered_line_1");
    expect(() => loadDataset(rowJson({ role: "worker", accepted_tools: ["Naelao"], intent: "Naelao" }), roleTools)).toThrow("tool_choice_dataset_tool_not_offered_line_1");
  });

  it("rejects a malformed row before any call: bad split, empty accepted list, unknown tool, role mismatch, missing note", () => {
    expect(() => loadDataset(rowJson(), roleTools)).toThrow("tool_choice_dataset_size_1");
    expect(() => loadDataset(rowJson({ split: "train" }), roleTools)).toThrow("tool_choice_dataset_split_invalid_line_1");
    expect(() => loadDataset(rowJson({ accepted_tools: [] }), roleTools)).toThrow("tool_choice_dataset_accepted_invalid_line_1");
    expect(() => loadDataset(rowJson({ accepted_tools: ["Shell"] }), roleTools)).toThrow("tool_choice_dataset_tool_invalid_line_1");
    expect(() => loadDataset(rowJson({ role: "planner", accepted_tools: ["Bash"] }), roleTools)).toThrow("tool_choice_dataset_tool_not_offered_line_1");
    expect(() => loadDataset(rowJson({ role: "worker", accepted_tools: ["Delegate"] }), roleTools)).toThrow("tool_choice_dataset_tool_not_offered_line_1");
    expect(() => loadDataset(rowJson({ note: undefined }), roleTools)).toThrow("tool_choice_dataset_note_invalid_line_1");
    expect(() => loadDataset(rowJson({ role: "agent" }), roleTools)).toThrow("tool_choice_dataset_role_invalid_line_1");
    expect(() => loadDataset(rowJson({ accepted_tools: ["Edit"], tags: [] }), roleTools)).toThrow("tool_choice_dataset_edit_without_exact_text_line_1");
    expect(() => loadDataset(`${rowJson()}\n${rowJson()}`, roleTools)).toThrow("tool_choice_dataset_id_invalid_line_2");
    expect(() => loadDataset(datasetText.replace("\"accepted_tools\": [\"Bash\"]", "\"accepted_tools\": [\"Shell\"]"), roleTools)).toThrow("tool_choice_dataset_tool_invalid");
  });

  it("loads the v1 expected_tool shape only as invalid: the v2 loader requires accepted_tools", () => {
    const v1 = JSON.stringify({ id: "tc-001", role: "worker", input: "Run the test suite.", expected_tool: "Bash", tags: [] });
    expect(() => loadDataset(v1, roleTools)).toThrow("tool_choice_dataset_accepted_invalid_line_1");
  });

  it("loads one production prompt per role with the role's offered tools, and rejects a fixture with a missing role", () => {
    expect(Object.keys(fixtures).sort()).toEqual(["planner", "worker"]);
    expect(fixtures.worker.system).toContain("Role: worker");
    expect(fixtures.planner.system).toContain("Role: planner");
    expect(roleTools.planner).toEqual(["AskUser", "Read", "Glob", "Grep", "Delegate", "Naelao", "Show", "Picture", "Discover", "Speak"]);
    expect(roleTools.worker).toEqual(["Bash", "AskUser", "Read", "Edit", "Glob", "Grep"]);
    expect(fixtures.planner.framing.template).toContain("<planner_first_contract>");
    expect(fixtures.worker.framing.template).toContain("<worker_execution_contract>");
    const planOnly = JSON.stringify({ planner: fixtures.planner });
    expect(() => loadPromptFixture(planOnly)).toThrow("tool_choice_prompt_role_missing_worker");
  });

  it("builds the request the way production does: the role's framed task, the role's tools, 8000 tokens", () => {
    const worker = buildChatRequest({ id: "w", role: "worker", input: "Run the test suite.", accepted_tools: ["Bash"] }, fixtures);
    expect(worker.model).toBe("z-ai/glm-5.3-flash");
    expect(worker.max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(DEFAULT_MAX_TOKENS).toBe(8000);
    expect(worker.tool_choice).toBe("auto");
    expect(worker.messages[0]).toEqual({ role: "system", content: fixtures.worker.system });
    expect(worker.messages[1].content).toBe(fixtures.worker.framing.template.split("{{TASK}}").join("Run the test suite."));
    expect(worker.messages[1].content).toContain("<assigned_task>\nRun the test suite.\n</assigned_task>");
    expect(worker.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(roleTools.worker);
    const planner = buildChatRequest({ id: "p", role: "planner", input: "Investigate the deploy.", accepted_tools: ["Delegate", "Naelao"] }, fixtures);
    expect(planner.messages[1].content).toContain("<user_request>\nInvestigate the deploy.\n</user_request>");
    expect(planner.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(roleTools.planner);
  });

  it("parses --max-tokens and refuses a value outside 1..8000", () => {
    expect(parseMaxTokens(undefined)).toBe(8000);
    expect(parseMaxTokens("2048")).toBe(2048);
    expect(() => parseMaxTokens("0")).toThrow("tool_choice_max_tokens_invalid");
    expect(() => parseMaxTokens("9000")).toThrow("tool_choice_max_tokens_invalid");
  });

  it("scoreChoice takes the accepted list and reads the first tool call name only", () => {
    expect(scoreChoice(["Read", "Grep"], { choices: [{ message: { tool_calls: [{ function: { name: "Grep" } }, { function: { name: "Bash" } }] } }] })).toBe(true);
    expect(scoreChoice(["Read"], { choices: [{ message: { tool_calls: [{ function: { name: "Bash" } }] } }] })).toBe(false);
    expect(scoreChoice(["Read"], { choices: [{ message: { content: "I would read the file." } }] })).toBe(false);
  });

  it("counts a call as correct when its name is accepted and every required argument is present", () => {
    expect(scoreDetailed(["Read"], toolCall("Read", { file_path: "a.md" }), TOOLS)).toMatchObject({ outcome: "correct", chosen: "Read" });
    expect(scoreDetailed(["Read"], toolCall("Read", { file_path: "a.md", offset: 3 }), TOOLS).outcome).toBe("correct");
    // Either of two accepted tools is correct; the arguments are checked for the tool that was called.
    expect(scoreDetailed(["Glob", "Grep"], toolCall("Grep", { pattern: "x" }), TOOLS).outcome).toBe("correct");
    // Accepted name, a required argument missing: bad_args.
    expect(scoreDetailed(["Edit"], toolCall("Edit", { file_path: "a.md" }), TOOLS)).toMatchObject({ outcome: "bad_args", chosen: "Edit", hadToolCall: true });
    expect(scoreDetailed(["Read"], toolCall("Read", "{file_path:"), TOOLS).outcome).toBe("bad_args");
    expect(scoreDetailed(["Read"], toolCall("Read", "[1,2]"), TOOLS).outcome).toBe("bad_args");
    // A name outside the accepted list wins over argument checks.
    expect(scoreDetailed(["Read"], toolCall("Glob", {}), TOOLS).outcome).toBe("wrong_tool");
  });

  it("records the outcome of each call and flags a reasoning-only reply cut off by the cap", () => {
    const usage = { prompt_tokens: 9000, completion_tokens: 1024, total_tokens: 10024 };
    const correct = scoreDetailed(["Read"], { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "Read", arguments: "{\"file_path\":\"a\"}" } }] } }], usage }, TOOLS);
    expect(correct).toMatchObject({ outcome: "correct", chosen: "Read", finishReason: "tool_calls", hadToolCall: true, reasoningOnly: false });
    expect(correct.usage).toEqual({ promptTokens: 9000, completionTokens: 1024, totalTokens: 10024 });
    expect(scoreDetailed(["Read"], toolCall("Bash", { command: "ls" }), TOOLS)).toMatchObject({ outcome: "wrong_tool", chosen: "Bash", hadToolCall: true });
    expect(scoreDetailed(["Read"], { choices: [{ finish_reason: "stop", message: { content: "I would read it." } }] }, TOOLS)).toMatchObject({ outcome: "no_tool_call", chosen: null, hadToolCall: false, reasoningOnly: false });
    const thinking = scoreDetailed(["Read"], { choices: [{ finish_reason: "length", message: { content: null, reasoning: "Let me think..." } }],
      usage: { prompt_tokens: 9000, completion_tokens: 1024, total_tokens: 10024, completion_tokens_details: { reasoning_tokens: 1000 } } }, TOOLS);
    expect(thinking).toMatchObject({ outcome: "no_tool_call", chosen: null, finishReason: "length", reasoningOnly: true });
    expect(thinking.usage.reasoningTokens).toBe(1000);
  });

  it("aggregates overall, per role and per intent tool, and reports dev and heldout separately", () => {
    const usage = (n: number) => ({ promptTokens: 10, completionTokens: n, totalTokens: 10 + n });
    const records = [
      { id: "a", role: "worker", split: "dev", intent: "Read", outcome: "correct", chosen: "Read", finishReason: "tool_calls", reasoningOnly: false, usage: usage(2) },
      { id: "b", role: "worker", split: "dev", intent: "Read", outcome: "no_tool_call", chosen: null, finishReason: "length", reasoningOnly: true, usage: usage(1024) },
      { id: "c", role: "worker", split: "heldout", intent: "Glob", outcome: "wrong_tool", chosen: "Grep", finishReason: "tool_calls", reasoningOnly: false, usage: usage(3) },
      { id: "d", role: "worker", split: "heldout", intent: "Glob", outcome: "correct", chosen: "Glob", finishReason: "tool_calls", reasoningOnly: false, usage: usage(2) },
      { id: "e", role: "planner", split: "dev", intent: "Delegate", outcome: "bad_args", chosen: "Delegate", finishReason: "tool_calls", reasoningOnly: false, usage: usage(4) },
    ];
    const summary = aggregateResults(records);
    expect(summary).toMatchObject({ total: 5, correct: 2, accuracy: 0.4 });
    expect(summary.outcomes).toEqual({ correct: 2, wrong_tool: 1, no_tool_call: 1, bad_args: 1 });
    expect(summary.perRole.worker).toEqual({ total: 4, correct: 2, accuracy: 0.5, no_tool_call: 1, wrong_tool: 1, bad_args: 0 });
    expect(summary.perTool.Glob).toEqual({ total: 2, correct: 1, accuracy: 0.5, no_tool_call: 0, wrong_tool: 1, bad_args: 0 });
    expect(summary.perTool.Delegate).toEqual({ total: 1, correct: 0, accuracy: 0, no_tool_call: 0, wrong_tool: 0, bad_args: 1 });
    expect(summary.finishReasons).toEqual({ tool_calls: 4, length: 1 });
    expect(summary.reasoningOnly).toBe(1);
    const bySplit = aggregateBySplit(records);
    expect(bySplit.overall.total).toBe(5);
    expect(bySplit.dev).toMatchObject({ total: 3, correct: 1 });
    expect(bySplit.heldout).toMatchObject({ total: 2, correct: 1 });
  });

  it("the dry run prints per-role calls, per-role and overall input bounds at 2 and 4 chars per token, and no call", () => {
    const result = spawnSync(process.execPath, [BENCH], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const plan = JSON.parse(result.stdout);
    expect(plan).toMatchObject({ mode: "dry-run", tasks: 80, calls: 240, maxTokens: 8000, promptRoles: ["planner", "worker"], unscoredShowRows: 0 });
    expect(plan.perRole.planner).toMatchObject({ tasks: 40, calls: 120 });
    expect(plan.perRole.worker).toMatchObject({ tasks: 40, calls: 120 });
    expect(plan.perRole.planner.upperBoundInputTokens).toBeGreaterThan(40 * 3 * 1000);
    // Each role rounds up on its own, so the slack is one token per role (two overall), not one in total.
    for (const role of ["planner", "worker"]) {
      expect(plan.perRole[role].upperBoundInputTokens).toBeGreaterThanOrEqual(plan.perRole[role].estimatedInputTokensAt4CharsPerToken * 2 - 1);
    }
    expect(plan.upperBoundInputTokens).toBeGreaterThanOrEqual(plan.estimatedInputTokensAt4CharsPerToken * 2 - 2);
    expect(plan.perRole.planner.upperBoundInputTokens + plan.perRole.worker.upperBoundInputTokens).toBe(plan.upperBoundInputTokens);
    expect(plan.split).toEqual({ dev: 60, heldout: 20 });
  });

  it("the plan sums each row's framed task with its role's prompt and tools, per call", () => {
    const plan = planSummary(rows, 1, { fixtures });
    const perRoleChars = (role: "planner" | "worker") => rows.filter((row) => row.role === role).reduce((sum, row) => {
      const fixture = fixtures[role];
      return sum + fixture.system.length + JSON.stringify(fixture.tools).length + fixture.framing.template.split("{{TASK}}").join(row.input).length + 50;
    }, 0);
    expect(plan.upperBoundInputTokens).toBe(Math.ceil((perRoleChars("planner") + perRoleChars("worker")) / 2));
    expect(plan.estimatedInputTokensAt4CharsPerToken).toBe(Math.ceil((perRoleChars("planner") + perRoleChars("worker")) / 4));
  });

  it("a live run without a spend reservation id refuses before any network call", () => {
    const result = spawnSync(process.execPath, [BENCH, "--live"], { encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "" } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("tool_choice_live_requires_reservation_id");
  });

  it("exposes the decision tool list the bench knows, and the role list", () => {
    expect(DECISION_TOOLS).toEqual(["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Picture", "Discover", "Speak"]);
    expect(ROLES).toEqual(["planner", "worker"]);
  });
});
