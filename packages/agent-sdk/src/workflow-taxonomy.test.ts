import { describe, expect, it } from "vitest";
import { WORKFLOW_CLASS_POLICIES, durableWorkflowRunId, routeWorkflow, validateDurableWorkflowIdentity, type DurableWorkflowIdentity } from "./workflow-taxonomy.js";

describe("Workflow Taxonomy Policies (Item 4)", () => {
  it("defines durable policies for company automations", () => {
    const policy = WORKFLOW_CLASS_POLICIES.company_automation;
    expect(policy.owner).toBe("space");
    expect(policy.persistence).toBe("durable");
    expect(policy.maxAttempts).toBe(5);
    expect(policy.billing).toBe("space");
  });

  it("defines extension-scoped policies for vertical extensions", () => {
    const policy = WORKFLOW_CLASS_POLICIES.vertical_extension;
    expect(policy.owner).toBe("extension");
    expect(policy.persistence).toBe("extension_state");
    expect(policy.billing).toBe("extension_budget");
  });

  it("bounds ephemeral task execution without holding DO compute", () => {
    const policy = WORKFLOW_CLASS_POLICIES.ephemeral_task;
    expect(policy.persistence).toBe("until_terminal");
    expect(policy.maxAttempts).toBe(2);
  });
});

describe("workflow routing", () => {
  it("separates idempotency keys by installed extension instance and workflow", async () => {
    const base = { tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", startKey: "same-request" };
    const first = await durableWorkflowRunId({ ...base, installationId: "install-a", extensionId: "ext_trade", definitionId: "place_order" }, base.startKey);
    expect(await durableWorkflowRunId({ ...base, installationId: "install-a", extensionId: "ext_trade", definitionId: "place_order" }, base.startKey)).toBe(first);
    expect(await durableWorkflowRunId({ ...base, installationId: "install-b", extensionId: "ext_trade", definitionId: "place_order" }, base.startKey)).not.toBe(first);
    expect(await durableWorkflowRunId({ ...base, installationId: "install-a", extensionId: "ext_trade", definitionId: "cancel_order" }, base.startKey)).not.toBe(first);
  });

  it("keeps a reused group start key on the same run so changed bindings can be rejected", async () => {
    const base = { tenantId: "tenant", spaceId: "space", projectId: "bot", actorId: "owner", installationId: "install-a", extensionId: "ext_group", definitionId: "workflow" };
    const binding = { threadId: "group-a", sessionId: "session-a", botId: "bot", installationGeneration: 2 };
    const first = await durableWorkflowRunId({ ...base, groupBinding: binding }, "same-start");
    expect(await durableWorkflowRunId({ ...base, groupBinding: binding }, "same-start")).toBe(first);
    expect(await durableWorkflowRunId({ ...base, groupBinding: { ...binding, threadId: "group-b" } }, "same-start")).toBe(first);
    expect(await durableWorkflowRunId({ ...base, groupBinding: { ...binding, installationGeneration: 3 } }, "same-start")).toBe(first);

    const identity: DurableWorkflowIdentity = { schema: 1, runId: "wf-run", tenantId: "tenant", spaceId: "space", projectId: "bot",
      actorId: "owner", agentId: "agent", installationId: "install-a", definitionId: "workflow", grantVersion: "v1", codeDigest: "a".repeat(64),
      codeKey: "workflow-code/tenant/space/" + "a".repeat(64) + ".js", startKey: "same-start", expiresAt: Date.now() + 60_000,
      workflowClass: "vertical_extension", capabilities: ["group.read"], groupBinding: binding };
    expect(() => validateDurableWorkflowIdentity(identity)).not.toThrow();
    // The host's real installation ids name tenant, extension, Space and bot: longer than any one id.
    const uuid = "0e3090cf-75be-4008-bb60-558b18bca17c";
    const installationId = `installation:${uuid}:ext_qa_note_83b401:space:${uuid}:project:${uuid}:bound`;
    expect(installationId.length).toBeGreaterThan(160);
    expect(() => validateDurableWorkflowIdentity({ ...identity, installationId })).not.toThrow();
    expect(() => validateDurableWorkflowIdentity({ ...identity, installationId: `${installationId}/..` })).toThrow("workflow_invalid_identity");
    expect(() => validateDurableWorkflowIdentity({ ...identity, groupBinding: { ...binding, installationGeneration: 0 } })).toThrow("workflow_group_binding_invalid");
    expect(() => validateDurableWorkflowIdentity({ ...identity, workflowClass: "ephemeral_task" })).toThrow("workflow_group_binding_invalid");
  });

  it("isolates class budgets and targets reports", () => {
    expect(routeWorkflow({ workflowClass: "company_automation", spaceId: "s", budgetCredits: 10 })).toMatchObject({ budgetKey: "workflow:company_automation:s", reportTarget: "executive_channel_and_founder_telegram", escalationTarget: "space_owner" });
    expect(routeWorkflow({ workflowClass: "vertical_extension", spaceId: "s", projectId: "p", extensionId: "ext_ci", budgetCredits: 2 })).toMatchObject({ budgetKey: "workflow:vertical_extension:ext_ci:p", reportTarget: "project_team_room" });
    expect(routeWorkflow({ workflowClass: "ephemeral_task", spaceId: "s", invokerId: "u", budgetCredits: 1 })).toMatchObject({ budgetKey: "workflow:ephemeral_task:u", reportTarget: "receipt_card" });
  });

  it("enforces class ownership boundaries", () => {
    expect(() => routeWorkflow({ workflowClass: "company_automation", spaceId: "s", projectId: "p", budgetCredits: 1 })).toThrow("rooted at the space");
    expect(() => routeWorkflow({ workflowClass: "vertical_extension", spaceId: "s", projectId: "p", extensionId: "ext_ok", budgetCredits: 1 })).not.toThrow();
  });

  it("routes a vertical extension installed for a whole Space under installation ownership", () => {
    expect(routeWorkflow({ workflowClass: "vertical_extension", spaceId: "s", installationId: "install-a", extensionId: "ext_ok", budgetCredits: 1 }))
      .toMatchObject({ budgetKey: "workflow:vertical_extension:ext_ok:install-a", reportTarget: "executive_channel_and_founder_telegram" });
    expect(() => routeWorkflow({ workflowClass: "vertical_extension", spaceId: "s", installationId: "install-a", budgetCredits: 1 })).toThrow("extensionId");
  });
});
