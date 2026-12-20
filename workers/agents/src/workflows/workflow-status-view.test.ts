import { describe, expect, it } from "vitest";
import { workflowStatusView } from "./workflow-orchestration.js";

const base = {
  identity: { runId: "wf-1", definitionId: "hello-check", workflowClass: "ephemeral_task" },
  attempt: 1, updatedAt: Date.UTC(2026, 11, 20), usedCredits: 0, budgetCredits: 1,
  artifactKeys: Array.from({ length: 200 }, (_, i) => `workflow-artifacts/tenant/space/wf-1/${i}-${"x".repeat(40)}`),
};

describe("workflow.status view", () => {
  it("puts the state and the result first, inside the first 2,000 characters", async () => {
    const view = await workflowStatusView({ ...base, status: "succeeded", result: { r2_key: "k" } }, async () => "HELLO");
    expect(JSON.stringify(view).slice(0, 2_000)).toContain('"status":"succeeded"');
    expect(JSON.stringify(view).slice(0, 2_000)).toContain('"output":"HELLO"');
    expect(view).toMatchObject({ id: "wf-1", workflow: "hello-check", artifacts: 200 });
    expect(JSON.stringify(view)).not.toContain("workflow-artifacts/");
  });

  it("reports an unreadable result instead of failing the status call", async () => {
    const view = await workflowStatusView({ ...base, status: "succeeded", result: { r2_key: "k" } }, async () => { throw new Error("workflow_artifact_missing"); });
    expect(view).toMatchObject({ status: "succeeded", output_error: "workflow_artifact_missing" });
  });

  it("does not read a result for an unfinished or failed run", async () => {
    let reads = 0;
    const view = await workflowStatusView({ ...base, status: "failed", error: "boom" }, async () => { reads++; return null; });
    expect(reads).toBe(0);
    expect(view).toMatchObject({ status: "failed", error: "boom" });
  });
});
