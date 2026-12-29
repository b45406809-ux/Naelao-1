import { describe, expect, it } from "vitest";
import { DEFAULT_TRUSTED_ACTIONS, resolveAssistantApprovalPlan, restrictAutonomousServiceApprovalPlan } from "./assistant-access.js";

describe("interactive shell trust defaults", () => {
  it("runs Bash/Edit/Write without approval by default and lets ask_before_actions restore the gate", () => {
    expect(DEFAULT_TRUSTED_ACTIONS).toEqual(expect.arrayContaining(["Bash", "Edit", "Write"]));
    const defaultPlan = resolveAssistantApprovalPlan(null, "owner");
    expect(defaultPlan.requiresApprovalFor).toEqual(expect.arrayContaining(["Bash", "Edit", "Write"]));
    const gated = resolveAssistantApprovalPlan({ approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: ["Bash"] }, "owner");
    expect(gated.requiresApprovalFor).not.toContain("Bash");
  });
});

describe("scheduled service approval policy", () => {
  it("keeps only explicitly read-safe enabled actions out of the owner approval gate", () => {
    const result = restrictAutonomousServiceApprovalPlan(
      { approvalMode: "gate_listed", requiresApprovalFor: [] }, true,
      ["project.list", "knowledge.search", "project.update", "mcp.call", "Read", "Read"],
    );
    expect(result).toEqual({ approvalMode: "gate_unless_listed", requiresApprovalFor: ["Read", "knowledge.search", "project.list"] });
  });

  it("leaves interactive callers' configured policy unchanged", () => {
    const plan = { approvalMode: "gate_listed" as const, requiresApprovalFor: ["project.update"] };
    expect(restrictAutonomousServiceApprovalPlan(plan, false, ["Read"])).toBe(plan);
  });

  it("restricts autonomous connector polls independently of the Space yolo policy", () => {
    const plan = { approvalMode: "gate_unless_listed" as const, requiresApprovalFor: [] };
    expect(restrictAutonomousServiceApprovalPlan(plan, true, ["Read", "Write", "Dangerous"])).toEqual({
      approvalMode: "gate_unless_listed",
      requiresApprovalFor: ["Read"],
    });
  });

  it("adds only exact owner-approved actions that are enabled on the selected agent", () => {
    expect(restrictAutonomousServiceApprovalPlan(
      { approvalMode: "gate_listed", requiresApprovalFor: [] }, true,
      ["Read", "project.update", "task.complete"], ["project.update", "connector.call", "project.update"],
    )).toEqual({ approvalMode: "gate_unless_listed", requiresApprovalFor: ["Read", "project.update"] });
  });
});

describe("D11.8.9 reading the assistant's own mailbox asks nobody", () => {
  it("trusts the AgentMail reads and still asks before sending", () => {
    const { requiresApprovalFor } = resolveAssistantApprovalPlan(null, "owner");
    expect(requiresApprovalFor).toEqual(expect.arrayContaining(["agentmail.inbox", "agentmail.search", "agentmail.read"]));
    expect(requiresApprovalFor).not.toContain("agentmail.send");
  });
});
