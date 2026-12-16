import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DECISION_TOOLS, loadDataset, planSummary, scoreChoice } from "../../scripts/glm-tool-choice-bench.mjs";

// D06.8.13 T1 (offline): the 60-task tool-choice dataset is valid, covers every decision tool, scores
// correctly, and the bench refuses a live run without a spend reservation. No model call is made here.
const ROOT = join(__dirname, "../..");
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

  it("scores the first tool call only; a reply without a tool call is wrong", () => {
    expect(scoreChoice("Read", { choices: [{ message: { tool_calls: [{ function: { name: "Read" } }, { function: { name: "Bash" } }] } }] })).toBe(true);
    expect(scoreChoice("Read", { choices: [{ message: { tool_calls: [{ function: { name: "Bash" } }] } }] })).toBe(false);
    expect(scoreChoice("Read", { choices: [{ message: { content: "I would read the file." } }] })).toBe(false);
  });

  it("the default run is a dry run that prints the plan and makes no call", () => {
    const result = spawnSync(process.execPath, [join(ROOT, "scripts/glm-tool-choice-bench.mjs")], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "dry-run", tasks: 60, calls: 180 });
  });

  it("a live run without a spend reservation id refuses before any network call", () => {
    const result = spawnSync(process.execPath, [join(ROOT, "scripts/glm-tool-choice-bench.mjs"), "--live"],
      { encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "" } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("tool_choice_live_requires_reservation_id");
  });
});
