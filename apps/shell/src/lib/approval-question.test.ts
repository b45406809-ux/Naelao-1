import { describe, expect, it } from "vitest";
import { toRunPendingQuestion } from "./approval-question";

const base = {
  id: "question-1",
  run_id: "run-1",
  session_id: "session-1",
  tool_name: "AskUser",
  tool_input: "{}",
  action_description: "Waiting for your answer",
  status: "pending" as const,
  reject_reason: null,
  created_at: "2026-12-03T00:00:00.000Z",
  expires_at: 1_800_000_000_000,
  kind: "question" as const,
  space_id: "space-1",
  space_name: "QA Space",
};

describe("approval inbox question adaptation", () => {
  it("preserves multi-question prompts and their answer options for the shared question card", () => {
    expect(toRunPendingQuestion({
      ...base,
      questions_json: JSON.stringify([
        { question: "Which region?", options: ["North", "South"] },
        { question: "When should it start?" },
      ]),
    })).toMatchObject({
      approval_id: "question-1",
      question_id: "question-1",
      action_name: "AskUser",
      kind: "question",
      questions: [
        { question: "Which region?", options: ["North", "South"] },
        { question: "When should it start?" },
      ],
    });
  });

  it("uses the single-question fields and safely ignores malformed option JSON", () => {
    expect(toRunPendingQuestion({ ...base, question: "Pick one", options_json: "[" })).toMatchObject({
      kind: "question",
      question: "Pick one",
    });
    expect(toRunPendingQuestion({ ...base, question: null, questions_json: "not-json" })).toMatchObject({
      question: "Please provide the missing information.",
    });
  });
});
