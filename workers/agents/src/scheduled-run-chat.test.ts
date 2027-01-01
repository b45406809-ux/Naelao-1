import { describe, expect, it } from "vitest";
<<<<<<< HEAD
import { issueDelegationContract, verifyDelegationContract, type DelegationContract } from "./script-engine/delegation-contract.js";
=======
>>>>>>> origin/Mcbt5s-Backup-2
import { scheduledRunEnd } from "./scheduled-run-chat.js";
import { scheduledRunActionDecision } from "./scheduled-job-consumer.js";
import { restrictAutonomousServiceApprovalPlan, SCHEDULED_RUN_UNASKED } from "./script-engine/assistant-access.js";

describe("how a scheduled run ended", () => {
  it("never calls a run without an answer done, and says why", () => {
    expect(scheduledRunEnd(200, { result: { ok: true, output: "Here it is." } })).toEqual({ state: "done" });
    expect(scheduledRunEnd(200, { result: { ok: false, error: "'Bash' was not approved" } }))
      .toEqual({ state: "failed", note: "This run didn't finish: 'Bash' was not approved" });
    expect(scheduledRunEnd(200, { result: { ok: true, output: " " } }).state).toBe("failed");
    expect(scheduledRunEnd(200, null).state).toBe("failed");
    expect(scheduledRunEnd(402, { error_code: "usage_window_exhausted" }))
      .toEqual({ state: "failed", note: "This run didn't finish: usage_window_exhausted" });
  });

  it("calls a run that needs the person waiting, not done", () => {
    expect(scheduledRunEnd(200, { pending_approval: { approval_id: "a" } }).state).toBe("waiting");
    expect(scheduledRunEnd(200, { pending_question: { question: "Which list?" } }).note).toContain("Which list?");
    // The run's own message already says what is waiting, so nothing is added to it.
    expect(scheduledRunEnd(200, { deferred_approvals: [{}], result: { ok: true, output: "Waiting on you." } })).toEqual({ state: "waiting" });
  });
});

describe("what a scheduled run may do unasked", () => {
  const plan = restrictAutonomousServiceApprovalPlan({ approvalMode: "gate_unless_listed", requiresApprovalFor: [] }, true, ["mail.send", "tools.search"], [], SCHEDULED_RUN_UNASKED);
  it("runs lookups and the sandbox shell, and asks for anything that reaches outside", () => {
    for (const action of ["Bash", "Read", "Glob", "Discover", "tools.search"]) expect(plan.requiresApprovalFor).toContain(action);
<<<<<<< HEAD
    for (const action of ["mail.send", "Bash.platform_commands", "Bash.network", "mcp.call", "engine.plan_and_delegate_goal", "agent.send", "browser.click"]) expect(plan.requiresApprovalFor).not.toContain(action);
  });

  it("passes an unapproved action on to the ordinary rules, but keeps hand-offs that drop the rules refused", () => {
    const grants = { approvedActions: ["notify.owner"], maxRunCredits: 0 };
    expect(scheduledRunActionDecision(grants, "notify.owner")).toEqual({ allow: true, granted: true });
    expect(scheduledRunActionDecision(grants, "mail.send")).toEqual({ allow: true, granted: false });
    expect(scheduledRunActionDecision(grants, "Delegate")).toEqual({ allow: true, granted: false });
    expect(scheduledRunActionDecision(grants, "agent.send").allow).toBe(false);
  });
});

describe("a helper of a scheduled run", () => {
  const contract: DelegationContract = { tenantId: "t", spaceId: "s", projectId: "p", actorId: "system", agentId: "worker",
    rootRunId: "r", parentRunId: "r", parentDoId: "do", workerId: "w", depth: 2, planner: false, maxTokens: 10, maxSteps: 1,
    model: "m", role: "DEV_OPERATOR", maxTier: 1, localOnly: false,
    schedule: { jobId: "job-1", revision: "rev-1", projectId: "p", agentId: "naelao-agent" } };
  it("cannot drop or swap the schedule it inherited", async () => {
    const token = await issueDelegationContract(contract, "secret-for-this-test-only");
    await expect(verifyDelegationContract(contract, token, "secret-for-this-test-only")).resolves.toBeUndefined();
    const { schedule, ...without } = contract;
    await expect(verifyDelegationContract(without, token, "secret-for-this-test-only")).rejects.toThrow();
    await expect(verifyDelegationContract({ ...contract, schedule: { ...schedule!, jobId: "job-2" } }, token, "secret-for-this-test-only")).rejects.toThrow();
=======
    for (const action of ["mail.send", "Bash.platform_commands", "Bash.network", "mcp.call", "Delegate", "browser.click"]) expect(plan.requiresApprovalFor).not.toContain(action);
  });

  it("passes an unapproved action on to the ordinary rules, but keeps hand-offs refused", () => {
    const grants = { approvedActions: ["notify.owner"], maxRunCredits: 0 };
    expect(scheduledRunActionDecision(grants, "notify.owner")).toEqual({ allow: true, granted: true });
    expect(scheduledRunActionDecision(grants, "mail.send")).toEqual({ allow: true, granted: false });
    expect(scheduledRunActionDecision(grants, "Delegate").allow).toBe(false);
>>>>>>> origin/Mcbt5s-Backup-2
  });
});
