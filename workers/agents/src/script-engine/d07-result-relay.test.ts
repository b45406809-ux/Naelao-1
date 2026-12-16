import { describe, expect, it } from "vitest";
import { workerAnswers } from "./tool-surface.js";

// D07.8.2 / D07.P4.d: a delegate receipt must lead with the worker's final answer, whichever field
// the worker used, at any nesting depth, without duplicating it.
describe("worker result relay", () => {
  it("extracts final_answer from a nested goal-plan receipt", () => {
    const receipt = { goal_id: "g1", tasks: [{ id: "t1", result: { final_answer: "Supplier A is cheapest at $4.10" } }] };
    expect(workerAnswers(receipt)).toEqual(["Supplier A is cheapest at $4.10"]);
  });

  it("does not repeat an answer that appears twice in the receipt", () => {
    const receipt = { result: { answer: "Report written to reports/q4.md" }, dispatch: { output: "Report written to reports/q4.md" } };
    expect(workerAnswers(receipt)).toEqual(["Report written to reports/q4.md"]);
  });

  it("returns nothing for a receipt with only ids and timing", () => {
    expect(workerAnswers({ worker_id: "w-1", status: "completed", executionMs: 812 })).toEqual([]);
  });
});
