import { issueScopedCapabilityToken, verifyScopedCapabilityToken } from "@naelao/security";
import { validateWorkerModelRequirements, type WorkerModelRequirements } from "./worker-model-routing.js";
import { normalizeWorkspacePath } from "./workspace-paths.js";

/** Host-signed execution identity. No conversational history is part of this contract. */
/** Which schedule a run answers to, with the scope its rules are stored under. */
export interface ScheduleRules { jobId: string; revision: string; projectId: string; agentId: string;
  /** The schedule's own chat: its spending cap is counted there and it decides who may see a helper's work. */
  chatSessionId?: string }
/** The identity a helper of a schedule is signed as: the schedule itself, never a person. */
export const scheduleActor = (schedule: Pick<ScheduleRules, "jobId">) => `scheduled_job:${schedule.jobId}`;
export interface DelegationContract {
  tenantId: string; spaceId: string; projectId?: string; actorId: string; agentId: string;
  rootRunId: string; parentRunId: string; parentDoId: string; workerId: string;
  /** Monotonic attempt fence for durable worker-session callbacks. */
  workerAttempt?: number;
  /** Set only after a child DO verifies its suspended run's current HITL answer. */
  resumeAuthorized?: boolean;
  depth: 2 | 3; planner: boolean; maxTokens: number; maxSteps: number;
  /** Host-classified managed runtime capability; advisory until the execution tool resolves it. */
  runtimeCapability?: string;
  modelRequirements?: WorkerModelRequirements;
  model: string; role: string; callerRole?: string; workspaceBranch?: string;
  /** The work began with a stranger's email or message (spec P29.03); a resumed helper keeps that. */
  strangerOrigin?: boolean;
  /** The work began with a task the voice model wrote; a resumed helper keeps that. */
  voiceBrief?: boolean;
  /** The work began with a schedule: the helper is held to that schedule's rules, as its parent is. */
  schedule?: ScheduleRules;
  /** Exact project files a task worker may access through the host VFS. [] means none. */
  filePaths?: string[];
  /** Host-selected subset of the worker agent's configured tools and learned skills. */
  workerCapabilities?: { enabledPrebuilts: string[]; selectedSkills: string[]; operations?: string[] };
  /** Knowledge scopes the parent has already authorized; current KB service exposes Space scope. */
  knowledgeScopes?: Array<"space" | "project">;
  maxTier: number; localOnly: boolean; localModelMachine?: string;
}
function resource(contract: DelegationContract): string {
  for (const value of [contract.actorId, contract.agentId, contract.rootRunId, contract.parentRunId, contract.parentDoId, contract.workerId, contract.model, contract.role]) {
    if (typeof value !== "string" || !value || value.length > 192) throw new Error("delegation_identity_invalid");
  }
  if (contract.callerRole !== undefined && (typeof contract.callerRole !== "string" || !contract.callerRole || contract.callerRole.length > 192)) throw new Error("delegation_identity_invalid");
  if (contract.workerAttempt !== undefined && (!Number.isSafeInteger(contract.workerAttempt) || contract.workerAttempt < 1)) throw new Error("delegation_worker_attempt_invalid");
  if (contract.resumeAuthorized !== undefined && typeof contract.resumeAuthorized !== "boolean") throw new Error("delegation_resume_authority_invalid");
  if (!Number.isInteger(contract.maxTier) || contract.maxTier < 1 || contract.maxTier > 6 || typeof contract.localOnly !== "boolean" || (contract.localModelMachine !== undefined && (typeof contract.localModelMachine !== "string" || !contract.localModelMachine))
    || (contract.runtimeCapability !== undefined && (typeof contract.runtimeCapability !== "string" || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(contract.runtimeCapability)))
    || ![2, 3].includes(contract.depth) || typeof contract.planner !== "boolean" || (contract.depth === 3 && contract.planner)
    || !Number.isSafeInteger(contract.maxTokens) || contract.maxTokens < 1 || contract.maxTokens > 2_000_000
    || !Number.isSafeInteger(contract.maxSteps) || contract.maxSteps < 1 || contract.maxSteps > 100) throw new Error("delegation_budget_or_depth_invalid");
  if (contract.filePaths !== undefined) {
    if (!Array.isArray(contract.filePaths) || contract.filePaths.length > 128) throw new Error("delegation_file_scope_invalid");
    const paths = contract.filePaths.map(path => {
      if (typeof path !== "string" || path.length > 512) throw new Error("delegation_file_scope_invalid");
      return normalizeWorkspacePath(path);
    });
    if (new Set(paths).size !== paths.length) throw new Error("delegation_file_scope_invalid");
  }
  if (contract.workerCapabilities !== undefined) {
    const selection = contract.workerCapabilities as DelegationContract["workerCapabilities"] | null;
    const validNames = (values: unknown): values is string[] => Array.isArray(values) && values.length <= 128
      && values.every(value => typeof value === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(value))
      && new Set(values).size === values.length;
    if (!selection || !validNames(selection.enabledPrebuilts) || !validNames(selection.selectedSkills)
      || (selection.operations !== undefined && !validNames(selection.operations))) throw new Error("delegation_worker_capabilities_invalid");
  }
  // D07.P10: "project" knowledge is available only to a worker whose parent is inside that project.
  if (contract.knowledgeScopes !== undefined && (!Array.isArray(contract.knowledgeScopes)
    || contract.knowledgeScopes.length > 2 || contract.knowledgeScopes.some(scope => scope !== "space" && scope !== "project")
    || new Set(contract.knowledgeScopes).size !== contract.knowledgeScopes.length)) {
    throw new Error("delegation_knowledge_scope_invalid");
  }
  if (contract.knowledgeScopes?.includes("project") && !contract.projectId) throw new Error("delegation_knowledge_scope_project_requires_project");
  if (contract.knowledgeScopes?.length && !contract.workerCapabilities?.enabledPrebuilts.includes("knowledge-base"))
    throw new Error("delegation_knowledge_scope_without_tool");
  const requirements=validateWorkerModelRequirements(contract.modelRequirements);
  // Fixed order includes every field used to grant child execution permissions.
  return JSON.stringify([contract.agentId, contract.rootRunId, contract.parentRunId, contract.parentDoId, contract.workerId,
    ...(contract.workerAttempt === undefined ? [] : [contract.workerAttempt]),
    ...(contract.resumeAuthorized === undefined ? [] : [contract.resumeAuthorized]),
    contract.depth, contract.planner, contract.maxTokens, contract.maxSteps, contract.model, contract.role, contract.callerRole ?? null, contract.workspaceBranch ?? null, contract.maxTier, contract.localOnly, contract.localModelMachine ?? null, contract.runtimeCapability ?? null, contract.filePaths === undefined ? null : [...contract.filePaths].sort(), contract.knowledgeScopes === undefined ? null : [...contract.knowledgeScopes].sort(),
    contract.workerCapabilities === undefined ? null : [ [...contract.workerCapabilities.enabledPrebuilts].sort(), [...contract.workerCapabilities.selectedSkills].sort(),
      ...(contract.workerCapabilities.operations === undefined ? [] : [[...contract.workerCapabilities.operations].sort()]) ],
    ...(requirements ? [[...requirements.inputModalities].sort(), requirements.minContextTokens] : []),
    // Signed only when present, so contracts issued before this field keep their signature.
    ...(contract.knowledgeScopes === undefined ? [] : [[...contract.knowledgeScopes].sort()]),
    ...(contract.schedule ? [{ schedule: [contract.schedule.jobId, contract.schedule.revision, contract.schedule.projectId, contract.schedule.agentId, contract.schedule.chatSessionId ?? null] }] : [])]);
}
const context = (contract: DelegationContract) => ({ tenantId: contract.tenantId, spaceId: contract.spaceId,
  ...(contract.projectId ? { projectId: contract.projectId } : {}), actorId: contract.actorId,
  issuer: "naelao-agent-host", audience: "naelao-child-agent", operation: "worker.execute", resource: resource(contract), revocationEpoch: 0 });
export async function issueDelegationContract(contract: DelegationContract, secret: string): Promise<string> {
  return issueScopedCapabilityToken({ ...context(contract), ttlSeconds: 900 }, secret);
}
export async function verifyDelegationContract(contract: DelegationContract, token: string, secret: string): Promise<void> {
  await verifyScopedCapabilityToken(token, secret, context(contract));
}
export function childFanout(depth: 1 | 2 | 3, planner: boolean): number {
  return planner ? depth === 1 ? 4 : depth === 2 ? 3 : 0 : 0;
}
