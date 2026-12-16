import { describe, expect, it } from "vitest";
import { issueDelegationContract, verifyDelegationContract, type DelegationContract } from "./delegation-contract.js";
import { requireWorkerKnowledgeScope } from "./prebuilt/knowledge-base.js";

// D07.P10 / D07.8.8: a worker may search the project's own knowledge only when the parent holds that
// project scope, and the scope is part of the host signature so it cannot be widened afterwards.
const base: DelegationContract = {
  tenantId: "t", spaceId: "s", projectId: "p", actorId: "u", agentId: "configured-worker",
  rootRunId: "root", parentRunId: "parent", parentDoId: "parent-do", workerId: "child", depth: 2, planner: false,
  maxTokens: 1800, maxSteps: 4, model: "model", role: "userland-role", maxTier: 3, localOnly: true,
  workerCapabilities: { enabledPrebuilts: ["knowledge-base"], selectedSkills: [] },
};
const SECRET = "test-host-secret";

describe("worker knowledge scope", () => {
  it("accepts project knowledge scope when the parent is inside a project", async () => {
    const contract = { ...base, knowledgeScopes: ["project" as const] };
    const token = await issueDelegationContract(contract, SECRET);
    await verifyDelegationContract(contract, token, SECRET);
  });

  it("rejects project knowledge scope for a parent without a project", async () => {
    const { projectId: _omitted, ...spaceOnly } = base;
    await expect(issueDelegationContract({ ...spaceOnly, knowledgeScopes: ["project" as const] }, SECRET))
      .rejects.toThrow("delegation_knowledge_scope_project_requires_project");
  });

  it("rejects an unknown knowledge scope", async () => {
    await expect(issueDelegationContract({ ...base, knowledgeScopes: ["tenant" as never] }, SECRET))
      .rejects.toThrow("delegation_knowledge_scope_invalid");
  });

  it("fails verification when knowledge scope is added after signing", async () => {
    const token = await issueDelegationContract(base, SECRET);
    await expect(verifyDelegationContract({ ...base, knowledgeScopes: ["space"] }, token, SECRET)).rejects.toThrow();
  });
});

describe("worker knowledge-base access", () => {
  const worker = { workerSessionId: "w1" };
  it("grants project knowledge only inside the project", () => {
    expect(() => requireWorkerKnowledgeScope({ env: { ...worker, projectId: "p", knowledgeScopes: ["project"] } } as never)).not.toThrow();
    expect(() => requireWorkerKnowledgeScope({ env: { ...worker, knowledgeScopes: ["project"] } } as never))
      .toThrow("knowledge_base_scope_not_granted_to_worker");
  });
  it("never grants a worker write access through either scope", () => {
    expect(() => requireWorkerKnowledgeScope({ env: { ...worker, projectId: "p", knowledgeScopes: ["project"] } } as never, true))
      .toThrow("worker_knowledge_base_write_requires_parent_execution");
  });
});
