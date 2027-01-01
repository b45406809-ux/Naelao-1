import { durableWorkflowRunId, serializeWorkflowCheckpoint, validateDurableWorkflowIdentity, validateWorkflowPointer, workflowArtifactPrefix,
  type DurableWorkflowIdentity, type ExtensionManifest, type WorkflowCheckpointPointer, type WorkflowClass, type WorkflowContract } from "@naelao/agent-sdk";
import { mintInternalToken, readBoundedResponseJson, upgradeInternalRequest } from "@naelao/http";
import type { WorkerLoaderBinding } from "../script-engine/code-runner.js";
import { SkillLibrary } from "../script-engine/skill-library.js";
import type { StoredScript } from "../script-engine/types.js";
import type { WorkflowRunDO } from "../do/WorkflowRunDO.js";
import { traced } from "@naelao/tracing";

export interface WorkflowProviderInstance { id: string; status(): Promise<{ status: string; output?: unknown; error?: unknown }>; terminate(): Promise<void>; restart(): Promise<void>; sendEvent(event: { type: string; payload: unknown }): Promise<void> }
export interface DurableWorkflowHostEnv {
  PLATFORM_SECRET: string;
  /** D8: "true" charges priced extension resource units inside the run reservation. Default off. */
  EXTENSION_RESOURCE_PRICING_ENABLED?: string | undefined;
  /** Bound on the Agents Worker. Used to revoke durable workflow grants immediately when the
   * owning tenant or Space is suspended. Optional in isolated workflow unit fixtures. */
  PLATFORM_DB?: D1Database | undefined;
  SCRIPTS_R2?: R2Bucket | undefined;
  WORKFLOW_RUN_DO?: DurableObjectNamespace<WorkflowRunDO> | undefined;
  AGENT_SCRIPT_WORKFLOW?: { create(options: { id?: string; params?: unknown }): Promise<WorkflowProviderInstance>; get(id: string): Promise<WorkflowProviderInstance> } | undefined;
  SPACES_WORKER: Fetcher;
  KNOWLEDGE_WORKER?: Fetcher | undefined;
  AGENTS_WORKER?: Fetcher | undefined;
  BILLING_WORKER?: Fetcher | undefined;
  LOADER?: WorkerLoaderBinding | undefined;
}
export async function workflowHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const MAX_WORKFLOW_AGENT_CONFIG_BYTES = 1024 * 1024;
export function workflowRunStub(env: DurableWorkflowHostEnv, scope: Pick<DurableWorkflowIdentity, "tenantId" | "spaceId" | "runId">) {
  if (!env.WORKFLOW_RUN_DO) throw new Error("workflow_journal_unavailable");
  return env.WORKFLOW_RUN_DO.get(env.WORKFLOW_RUN_DO.idFromName("workflow:" + scope.tenantId + ":" + scope.spaceId + ":" + scope.runId));
}
export async function workflowHeaders(env: DurableWorkflowHostEnv, tenantId: string, actorId?: string): Promise<Record<string, string>> {
  return { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId), ...(actorId ? { "x-naelao-user-id": actorId } : {}) };
}
/** Changes to membership, installation or agent configuration invalidate resumed grants. */
export interface WorkflowInstallationGrant {
  instance: { instance_id?: string; tenant_id: string; space_id: string; project_id?: string | null; generation?: number; instance_key?: string | null; user_id?: string | null; scope?: string; status: string };
  approved_shared_filesystem?: Array<{ path: string; access: "READ" | "READ_WRITE" }>;
  manifest: Pick<ExtensionManifest, "id" | "daemons" | "resourceRequirements" | "shared_filesystem" | "capabilityRequirements" | "bundle">;
  resource_grants?: Array<{ requirement_id: string; manifest_sha256: string; resource_sha256: string; installation_generation: number;
    operations: string[]; tables: string[]; status: "approved" | "revoked"; revision: number }>;
  budget?: { max_run_credits: number; monthly_credits: number; revision: number; installation_generation: number } | null;
  release?: { version?: string; artifactSha256?: string; signatureValid?: boolean } | null;
}
export async function resolveApprovedStructuredDataGrant(installation: WorkflowInstallationGrant | undefined,
  requirementId: string, operationId: string, table: string): Promise<NonNullable<WorkflowInstallationGrant["resource_grants"]>[number] | null> {
  if (!installation || installation.instance.status !== "active" || installation.instance.scope !== "PROJECT_BOUND"
    || !installation.instance.instance_id || !Number.isSafeInteger(installation.instance.generation)) return null;
  const requirement = installation.manifest.resourceRequirements?.find(item => item.id === requirementId && item.kind === "structured_data");
  if (!requirement || !requirement.binding || !("tables" in requirement.binding) || !requirement.binding.tables.includes(table)
    || !requirement.operations.some(item => item.id === operationId)) return null;
  const manifestSha256 = await workflowHash(JSON.stringify(installation.manifest));
  const resourceSha256 = await workflowHash(JSON.stringify(requirement));
  const grant = installation.resource_grants?.find(item => item.requirement_id === requirementId && item.status === "approved"
    && item.manifest_sha256 === manifestSha256 && item.resource_sha256 === resourceSha256
    && item.installation_generation === installation.instance.generation && item.operations.includes(operationId) && item.tables.includes(table));
  return grant ?? null;
}
export async function resolveApprovedObjectGrant(installation: WorkflowInstallationGrant | undefined,
  requirementId: string, operationId: string): Promise<NonNullable<WorkflowInstallationGrant["resource_grants"]>[number] | null> {
  if (!installation || installation.instance.status !== "active" || installation.instance.scope !== "PROJECT_BOUND"
    || !installation.instance.project_id || !installation.instance.instance_id || !Number.isSafeInteger(installation.instance.generation)) return null;
  const requirement = installation.manifest.resourceRequirements?.find(item => item.id === requirementId && item.kind === "objects" && item.scope === "project");
  if (!requirement || !["get", "put", "delete"].includes(operationId) || !requirement.operations.some(item => item.id === operationId)) return null;
  const manifestSha256 = await workflowHash(JSON.stringify(installation.manifest));
  const resourceSha256 = await workflowHash(JSON.stringify(requirement));
  const grant = installation.resource_grants?.find(item => item.requirement_id === requirementId && item.status === "approved"
    && item.manifest_sha256 === manifestSha256 && item.resource_sha256 === resourceSha256
    && item.installation_generation === installation.instance.generation && item.operations.includes(operationId) && item.tables.length === 0);
  return grant ?? null;
}
export async function resolveApprovedJobsGrant(installation: WorkflowInstallationGrant | undefined,
  requirementId: string, operationId: string, targetWorkflowId?: string): Promise<NonNullable<WorkflowInstallationGrant["resource_grants"]>[number] | null> {
  if (!installation || installation.instance.status !== "active" || installation.instance.scope !== "PROJECT_BOUND"
    || !installation.instance.project_id || !installation.instance.instance_id || !Number.isSafeInteger(installation.instance.generation)) return null;
  const requirement = installation.manifest.resourceRequirements?.find(item => item.id === requirementId && item.kind === "jobs" && item.scope === "project");
  if (!requirement || !requirement.operations.some(item => item.id === operationId)) return null;
  const targets = requirement.binding && "workflowIds" in requirement.binding ? requirement.binding.workflowIds : [];
  if (operationId === "enqueue" && (!targetWorkflowId || !targets.includes(targetWorkflowId))) return null;
  const manifestSha256 = await workflowHash(JSON.stringify(installation.manifest));
  const resourceSha256 = await workflowHash(JSON.stringify(requirement));
  const grant = installation.resource_grants?.find(item => item.requirement_id === requirementId && item.status === "approved"
    && item.manifest_sha256 === manifestSha256 && item.resource_sha256 === resourceSha256
    && item.installation_generation === installation.instance.generation && item.operations.includes(operationId) && item.tables.length === 0);
  return grant ?? null;
}
export async function resolveApprovedKnowledgeGrant(installation: WorkflowInstallationGrant | undefined,
  requirementId: string, operationId: string, publicationId: string): Promise<NonNullable<WorkflowInstallationGrant["resource_grants"]>[number] | null> {
  if (!installation || installation.instance.status !== "active" || installation.instance.scope !== "PROJECT_BOUND"
    || !installation.instance.project_id || !installation.instance.instance_id || !Number.isSafeInteger(installation.instance.generation)) return null;
  const requirement = installation.manifest.resourceRequirements?.find(item => item.id === requirementId && item.kind === "knowledge" && item.scope === "project");
  if (!requirement?.binding || !("publicationIds" in requirement.binding) || !requirement.binding.publicationIds.includes(publicationId)
    || !requirement.operations.some(item => item.id === operationId && item.id === "search")) return null;
  const manifestSha256 = await workflowHash(JSON.stringify(installation.manifest));
  const resourceSha256 = await workflowHash(JSON.stringify(requirement));
  const grant = installation.resource_grants?.find(item => item.requirement_id === requirementId && item.status === "approved"
    && item.manifest_sha256 === manifestSha256 && item.resource_sha256 === resourceSha256
    && item.installation_generation === installation.instance.generation && item.operations.includes(operationId) && item.tables.length === 0);
  return grant ?? null;
}
export function resolveExtensionGadgetAppId(input: { installation?: WorkflowInstallationGrant; workflowId: string; operation: string; gadgetId: string; table?: string }): string | null {
  const { installation, workflowId, operation, gadgetId, table } = input;
  if (!installation || !["extension.gadget.list", "extension.gadget.get", "extension.gadget.insert", "extension.gadget.update", "extension.gadget.delete"].includes(operation)
    || installation.instance.status !== "active" || installation.instance.scope !== "PROJECT_BOUND"
    || !installation.instance.project_id || !installation.instance.instance_id) return null;
  const bundle = installation.manifest.bundle;
  if (!bundle?.id || installation.manifest.id !== bundle.id || !bundle.version) return null;
  const workflow = bundle.primitives?.find((part): part is WorkflowContract => part.kind === "workflow" && part.id === workflowId);
  if (!workflow?.entry || !workflow.toolNames?.includes(operation)) return null;
  const roles = bundle.workerRoles?.filter(role => role.principal === "project_member" && role.execution === "worker"
    && ["workflow_step", "tool"].includes(role.invocation ?? "") && role.entry === workflow.entry && role.primitiveIds?.includes(workflowId)) ?? [];
  if (roles.length !== 1 || !bundle.primitives?.some(part => part.kind === "gadget" && part.id === gadgetId)) return null;
  const tableGranted = typeof table === "string" && roles[0]?.gadgetActions?.some(grant => grant.gadgetId === gadgetId
    && grant.operations.includes(operation) && grant.tables.includes(table));
  if (!tableGranted) return null;
  const key = installation.instance.instance_key;
  const appId = key && key !== "default" ? `${key}_${gadgetId}` : gadgetId;
  return /^[a-z][a-z0-9_-]{1,63}$/.test(appId) ? appId : null;
}
/** Recompute the canonical release digest over immutable extension files before loading code.
 * The DO's internal attestation check establishes that the recorded digest/manifest pair was
 * accepted by this host; this check establishes that R2 still contains those exact bytes. */
export async function verifyExtensionArtifactSet(bucket: R2Bucket, input: { spaceId: string; extensionId: string; version: string; expectedSha256: string }): Promise<boolean> {
  if (!/^[a-z][a-z0-9._-]{1,63}$/.test(input.extensionId) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(input.version)
    || !/^[a-f0-9]{64}$/.test(input.expectedSha256)) return false;
  const prefix = `spaces/${input.spaceId}/extensions/${input.extensionId}/${input.version}/`;
  const entries: Array<[string, string]> = [];
  let cursor: string | undefined, totalBytes = 0;
  do {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}), limit: 256 });
    if (entries.length + page.objects.length > 256) return false;
    for (const item of page.objects) {
      // The publisher's original files are kept beside the release for later review; the digest covers only what runs.
      if (item.key.startsWith(`${prefix}.publisher-source/`)) continue;
      if (!Number.isSafeInteger(item.size) || item.size < 0 || totalBytes + item.size > 2_000_000) return false;
      const object = await bucket.get(item.key);
      if (!object || object.size !== item.size) return false;
      const source = await object.text();
      const sourceBytes = new TextEncoder().encode(source).byteLength;
      if (sourceBytes !== object.size || totalBytes + sourceBytes > 2_000_000) return false;
      totalBytes += sourceBytes;
      entries.push([`./${item.key.slice(prefix.length)}`, source]);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (!entries.length) return false;
  // Match Array.prototype.sort() used by the installer byte-for-byte. localeCompare
  // can ignore punctuation (for example the hyphen in `place-order.ts`) by locale.
  entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const digest = await workflowHash(JSON.stringify(entries));
  return digest === input.expectedSha256;
}
export async function readWorkflowGrant(env: DurableWorkflowHostEnv, scope: Pick<DurableWorkflowIdentity, "tenantId" | "spaceId" | "projectId" | "actorId" | "agentId" | "installationId">, options: { allowSuspended?: boolean } = {}): Promise<{ version: string; role: string; installation?: WorkflowInstallationGrant }> {
  if (!env.SCRIPTS_R2 || !scope.actorId || scope.actorId === "system") throw new Error("workflow_actor_required");
  if (env.PLATFORM_DB && !options.allowSuspended) {
    let active: { id: string } | null;
    try {
      active = await env.PLATFORM_DB.prepare(
        `SELECT s.id FROM spaces s WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active'
         AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = s.tenant_id AND o.status = 'active')`,
      ).bind(scope.spaceId, scope.tenantId).first<{ id: string }>();
    } catch {
      throw new Error("workflow_tenant_status_unavailable");
    }
    if (!active) throw new Error("workflow_tenant_suspended");
  }
  const headers = await workflowHeaders(env, scope.tenantId, scope.actorId);
  const base = "http://spaces-worker/spaces/" + encodeURIComponent(scope.spaceId);
  const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(base + "/members", { headers }), env.PLATFORM_SECRET));
  if (!response.ok) throw new Error("workflow_membership_unavailable");
  const members = await readBoundedResponseJson<{ data?: Array<Record<string, unknown>> }>(response, 2 * 1024 * 1024);
  const member = members.data?.find((row) => row.user_id === scope.actorId);
  if (!member) throw new Error("workflow_membership_revoked");
  let role = String(member.role);
  let projectMember: unknown = null;
  if (scope.projectId) {
    const projectResponse = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(base + "/projects/" + encodeURIComponent(scope.projectId) + "/assistant-access?user_id=" + encodeURIComponent(scope.actorId), { headers: { ...headers, "x-naelao-user-id": scope.actorId } }), env.PLATFORM_SECRET));
    if (!projectResponse.ok) throw new Error("workflow_project_unavailable");
    const access = await readBoundedResponseJson<{ effective_role?: string | null; authorization_revision?: number | null }>(projectResponse, 16 * 1024);
    if (!access.effective_role) throw new Error("workflow_project_membership_revoked");
    projectMember = { effective_role: access.effective_role, authorization_revision: access.authorization_revision ?? null };
    role = access.effective_role;
  }
  let installation: WorkflowInstallationGrant | null = null;
  if (scope.installationId) {
    const installed = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(base + "/workflow-installations/" + encodeURIComponent(scope.installationId), { headers }), env.PLATFORM_SECRET));
    if (!installed.ok) throw new Error("workflow_installation_revoked");
    const record = await readBoundedResponseJson<WorkflowInstallationGrant>(installed, 2 * 1024 * 1024);
    const instance = record.instance;
    if (instance.status !== "active" || instance.tenant_id !== scope.tenantId || instance.space_id !== scope.spaceId || instance.project_id && instance.project_id !== scope.projectId || instance.user_id && instance.user_id !== scope.actorId) throw new Error("workflow_installation_scope_mismatch");
    installation = record;
  }
  const config = await Promise.all(["agents.md", "system-prompt.md", "scripts.json", "skills.json"].map(async (file) => {
    const object = await env.SCRIPTS_R2!.get("spaces/" + scope.spaceId + "/agents/" + scope.agentId + "/" + file);
    if (!object) throw new Error("workflow_agent_not_provisioned");
    if (!Number.isSafeInteger(object.size) || object.size < 0 || object.size > MAX_WORKFLOW_AGENT_CONFIG_BYTES) throw new Error("workflow_agent_config_too_large");
    const source = await object.text();
    if (new TextEncoder().encode(source).byteLength !== object.size) throw new Error("workflow_agent_config_size_mismatch");
    return [file, await workflowHash(source)];
  }));
  return { role, version: await workflowHash(JSON.stringify([member, projectMember, installation, config])), ...(installation ? { installation } : {}) };
}

/** SkillLibrary names are single path segments; extension manifests declare relative script paths. */
export function extensionWorkflowName(path: string): string | null {
  if (!/^\.\/[A-Za-z0-9._-]{1,128}\.(?:ts|js|mjs)$/.test(path)) return null;
  return path.slice(2).replace(/\.(?:ts|js|mjs)$/, "");
}
export function workflowWorkspaceExtensionId(identity: Pick<DurableWorkflowIdentity, "workflowClass" | "projectId" | "installationId">): string | undefined {
  return identity.workflowClass === "vertical_extension" && !identity.projectId ? identity.installationId : undefined;
}
export function assertDeclaredExtensionWorkflow(installation: WorkflowInstallationGrant | undefined, name: string, extensionId: string | undefined): { id: string; entry: string; toolNames: string[] } | undefined {
  const declared = installation?.manifest.bundle?.primitives?.find((primitive): primitive is WorkflowContract => primitive.kind === "workflow"
    && (primitive.id === name || typeof primitive.entry === "string" && extensionWorkflowName(primitive.entry) === name));
  const legacyDeclared = installation?.manifest.daemons?.some((daemon) => typeof daemon.workflowScript === "string" && extensionWorkflowName(daemon.workflowScript) === name);
  if (!declared && !legacyDeclared) throw new Error("workflow_script_not_declared_by_installation");
  if (!extensionId || installation?.manifest.id !== extensionId) throw new Error("workflow_extension_identity_mismatch");
  if (!declared) return undefined;
  if (!declared.id || !declared.entry || !Array.isArray(declared.toolNames)) throw new Error("workflow_declaration_invalid");
  return { id: declared.id, entry: declared.entry, toolNames: declared.toolNames };
}
export async function putWorkflowArtifact(env: DurableWorkflowHostEnv, identity: DurableWorkflowIdentity, value: unknown, beforePut?: (pointer: WorkflowCheckpointPointer) => Promise<void>): Promise<WorkflowCheckpointPointer> {
  if (!env.SCRIPTS_R2) throw new Error("workflow_artifacts_unavailable");
  const json = serializeWorkflowCheckpoint(value, 4 * 1024 * 1024);
  const hash = await workflowHash(json);
  const pointer: WorkflowCheckpointPointer = { schema: 1, r2_key: workflowArtifactPrefix(identity) + hash + ".json", sha256: hash, bytes: new TextEncoder().encode(json).byteLength };
  if (beforePut) await beforePut(pointer);
  await env.SCRIPTS_R2.put(pointer.r2_key, json, { httpMetadata: { contentType: "application/json" } });
  serializeWorkflowCheckpoint(pointer);
  return pointer;
}
export async function readWorkflowArtifact(env: DurableWorkflowHostEnv, identity: DurableWorkflowIdentity, pointer: WorkflowCheckpointPointer): Promise<unknown> {
  validateWorkflowPointer(identity, pointer);
  const object = await env.SCRIPTS_R2?.get(pointer.r2_key);
  if (!object || object.size !== pointer.bytes || object.size > 4 * 1024 * 1024) throw new Error("workflow_artifact_missing_or_oversized");
  const text = await object.text();
  if (await workflowHash(text) !== pointer.sha256) throw new Error("workflow_artifact_digest_mismatch");
  return JSON.parse(text);
}
export interface StartDurableWorkflowOptions {
  tenantId: string; spaceId: string; projectId?: string | undefined; actorId: string; agentId: string;
  name: string; params: Record<string, unknown>; startKey: string;
  workflowClass?: WorkflowClass | undefined; budgetKey?: string | undefined; budgetCredits?: number | undefined;
  installationId?: string | undefined; extensionId?: string | undefined; expiresAt?: number;
  /** Passed only by the verified group-mention run closure; never from workflow arguments. */
  groupTrigger?: { threadId: string; sessionId: string; botId: string; ownerId: string };
  /** A caller nobody is watching narrows what the workflow may declare; anything else refuses the start. */
  allowedCapabilities?: readonly string[];
  jobAuthorization?: { requirementId: string; targetWorkflowId: string; manifestSha256: string; resourceSha256: string;
    installationGeneration: number; grantRevision: number; releaseVersion: string; artifactSha256: string };
}

export async function resolveGroupWorkflowBinding(env: DurableWorkflowHostEnv, input: {
  tenantId: string; spaceId: string; projectId: string; actorId: string; agentId: string; name: string;
  installationId: string; extensionId: string; trigger: NonNullable<StartDurableWorkflowOptions["groupTrigger"]>;
}): Promise<NonNullable<DurableWorkflowIdentity["groupBinding"]>> {
  if (input.trigger.botId !== input.projectId || input.trigger.ownerId !== input.actorId) throw new Error("workflow_group_trigger_scope_mismatch");
  const grant = await readWorkflowGrant(env, { tenantId: input.tenantId, spaceId: input.spaceId, actorId: input.actorId,
    agentId: input.agentId, projectId: input.projectId, installationId: input.installationId });
  const declaration = assertDeclaredExtensionWorkflow(grant.installation, input.name, input.extensionId);
  const groupCapabilities = declaration?.toolNames.filter((item): item is "group.read" | "group.post" | "group.members" | "group.write_file" =>
    item === "group.read" || item === "group.post" || item === "group.members" || item === "group.write_file") ?? [];
  if (!groupCapabilities.length || groupCapabilities.length !== declaration?.toolNames.length) throw new Error("workflow_group_capabilities_only");
  let generation: number | undefined;
  for (const capability of groupCapabilities) {
    const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(
      `http://spaces-worker/internal/spaces/${encodeURIComponent(input.spaceId)}/groups/${encodeURIComponent(input.trigger.threadId)}/extension-authority`,
      { method: "POST", headers: await workflowHeaders(env, input.tenantId, input.actorId),
        body: JSON.stringify({ installation_id: input.installationId, capability }) },
    ), env.PLATFORM_SECRET));
    if (!response.ok) throw new Error("workflow_group_authority_unavailable");
    const resolved = await readBoundedResponseJson<{ data?: { tenant_id?: string; space_id?: string; group_thread_id?: string; session_id?: string;
      bot_id?: string; installation_id?: string; extension_id?: string; installation_generation?: number; capability?: string } }>(response, 32 * 1024);
    const data = resolved.data;
    if (!data || data.tenant_id !== input.tenantId || data.space_id !== input.spaceId || data.group_thread_id !== input.trigger.threadId
      || data.session_id !== input.trigger.sessionId || data.bot_id !== input.projectId || data.installation_id !== input.installationId
      || data.extension_id !== input.extensionId || data.capability !== capability || !Number.isSafeInteger(data.installation_generation)
      || Number(data.installation_generation) < 1 || generation !== undefined && generation !== data.installation_generation) {
      throw new Error("workflow_group_authority_mismatch");
    }
    generation = Number(data.installation_generation);
  }
  if (!generation) throw new Error("workflow_group_authority_unavailable");
  return { threadId: input.trigger.threadId, sessionId: input.trigger.sessionId, botId: input.projectId, installationGeneration: generation };
}

async function assertJobDispatchAuthorization(installation: WorkflowInstallationGrant | undefined, options: StartDurableWorkflowOptions): Promise<void> {
  const expected = options.jobAuthorization;
  if (!expected) return;
  if (options.workflowClass !== "vertical_extension" || options.name !== expected.targetWorkflowId) throw new Error("workflow_job_grant_revoked");
  const grant = await resolveApprovedJobsGrant(installation, expected.requirementId, "enqueue", expected.targetWorkflowId);
  if (!grant || grant.manifest_sha256 !== expected.manifestSha256 || grant.resource_sha256 !== expected.resourceSha256
    || grant.installation_generation !== expected.installationGeneration || grant.revision !== expected.grantRevision)
    throw new Error("workflow_job_grant_revoked");
  if (installation?.release?.signatureValid !== true || installation.release.version !== expected.releaseVersion
    || installation.release.artifactSha256 !== expected.artifactSha256) throw new Error("workflow_job_release_changed");
}

export function resolveExtensionResourceBudget(installation: WorkflowInstallationGrant | undefined, requestedCredits: number | undefined) {
  const resourceBearing = (installation?.manifest.resourceRequirements ?? []).some(item =>
    item.kind === "structured_data" || item.kind === "objects" || item.kind === "jobs");
  if (!resourceBearing) return null;
  const instance = installation?.instance, budget = installation?.budget;
  if (!instance || instance.scope !== "PROJECT_BOUND" || !instance.project_id || !instance.instance_id || !Number.isSafeInteger(instance.generation)
    || !budget || budget.installation_generation !== instance.generation || !Number.isSafeInteger(budget.revision) || budget.revision < 1
    || !Number.isSafeInteger(budget.max_run_credits) || budget.max_run_credits < 1
    || !Number.isSafeInteger(budget.monthly_credits) || budget.monthly_credits < budget.max_run_credits)
    throw new Error("workflow_extension_budget_not_approved");
  const runCredits = requestedCredits ?? budget.max_run_credits;
  if (!Number.isSafeInteger(runCredits) || runCredits < 1 || runCredits > budget.max_run_credits)
    throw new Error("workflow_extension_budget_exceeds_approval");
  return { runCredits, monthlyCredits: budget.monthly_credits, revision: budget.revision };
}

export async function startDurableWorkflow(env: DurableWorkflowHostEnv, options: StartDurableWorkflowOptions): Promise<{ id: string; queued: boolean; durable: true }> {
  if (!env.SCRIPTS_R2 || !env.AGENT_SCRIPT_WORKFLOW || !env.LOADER) throw new Error("dynamic_workflow_runtime_unavailable");
  const workflowClass = options.workflowClass ?? "ephemeral_task";
  let groupBinding: DurableWorkflowIdentity["groupBinding"];
  if (options.groupTrigger) {
    if (workflowClass !== "vertical_extension" || !options.projectId || !options.installationId || !options.extensionId) throw new Error("workflow_group_trigger_scope_mismatch");
    groupBinding = await resolveGroupWorkflowBinding(env, { tenantId: options.tenantId, spaceId: options.spaceId, projectId: options.projectId,
      actorId: options.actorId, agentId: options.agentId, name: options.name, installationId: options.installationId,
      extensionId: options.extensionId, trigger: options.groupTrigger });
  }
  const runId = await durableWorkflowRunId({ tenantId: options.tenantId, spaceId: options.spaceId, actorId: options.actorId,
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(workflowClass === "vertical_extension" ? {
      ...(options.installationId ? { installationId: options.installationId } : {}),
      ...(options.extensionId ? { extensionId: options.extensionId } : {}), definitionId: options.name,
      ...(groupBinding ? { groupBinding } : {}),
    } : {}) }, options.startKey);
  const stub = workflowRunStub(env, { ...options, runId });
  // A repeated start keeps its original code pin and expiry even after a code update.
  const prior = await stub.existing();
  const inputDigest = await workflowHash(serializeWorkflowCheckpoint(options.params, 4 * 1024 * 1024));
  if (prior) {
    if (prior.inputDigest !== inputDigest || prior.identity.agentId !== options.agentId || prior.identity.installationId !== options.installationId || prior.identity.definitionId !== options.name || prior.identity.workflowClass !== (options.workflowClass ?? "ephemeral_task")
      || JSON.stringify(prior.identity.groupBinding ?? null) !== JSON.stringify(groupBinding ?? null)) throw new Error("workflow_start_key_conflict");
    if (prior.identity.workflowClass === "vertical_extension") {
      const replayGrant = await readWorkflowGrant(env, { tenantId: options.tenantId, spaceId: options.spaceId, agentId: options.agentId, actorId: options.actorId, ...(options.projectId ? { projectId: options.projectId } : {}), ...(options.installationId ? { installationId: options.installationId } : {}) });
      await assertJobDispatchAuthorization(replayGrant.installation, options);
      assertDeclaredExtensionWorkflow(replayGrant.installation, options.name, options.extensionId);
      const extensionBudget = resolveExtensionResourceBudget(replayGrant.installation, options.budgetCredits);
      const runCredits = extensionBudget?.runCredits ?? options.budgetCredits;
      if (prior.budgetCredits !== runCredits || prior.installationBudgetCredits !== extensionBudget?.monthlyCredits
        || prior.installationBudgetRevision !== extensionBudget?.revision) throw new Error("workflow_start_key_conflict");
    }
    await stub.authorize(runId);
    await stub.launch();
    return { id: runId, queued: prior.status === "queued", durable: true };
  }
  const grant = await readWorkflowGrant(env, { tenantId: options.tenantId, spaceId: options.spaceId, agentId: options.agentId, actorId: options.actorId, ...(options.projectId ? { projectId: options.projectId } : {}), ...(options.installationId ? { installationId: options.installationId } : {}) });
  await assertJobDispatchAuthorization(grant.installation, options);
  if (workflowClass === "company_automation" && (options.projectId || !["owner", "admin"].includes(grant.role))) throw new Error("workflow_owner_required");
  const extensionBudget = workflowClass === "vertical_extension" ? resolveExtensionResourceBudget(grant.installation, options.budgetCredits) : null;
  const runBudgetCredits = extensionBudget?.runCredits ?? options.budgetCredits;
  let script: StoredScript | { code: string; metadata: { runtime?: string; code_capabilities?: string[] } } | null;
  if (workflowClass === "vertical_extension") {
    if (!options.installationId) throw new Error("workflow_installation_required");
    const declaration = assertDeclaredExtensionWorkflow(grant.installation, options.name, options.extensionId);
    if (options.allowedCapabilities && (!declaration || declaration.toolNames.some(name => !options.allowedCapabilities!.includes(name))))
      throw new Error("workflow_schedule_tools_not_allowed");
    // An update that removed the timer stops the schedule it created.
    if (options.allowedCapabilities && !grant.installation?.manifest.bundle?.primitives?.some(part => part.kind === "workflow" && part.id === declaration?.id && part.schedule))
      throw new Error("workflow_schedule_removed");
    if (declaration) {
      const bundleId = grant.installation?.manifest.bundle?.id, version = grant.installation?.manifest.bundle?.version;
      const release = grant.installation?.release;
      if (!bundleId || bundleId !== options.extensionId || !version || release?.version !== version || release.signatureValid !== true || !release.artifactSha256
        || !await verifyExtensionArtifactSet(env.SCRIPTS_R2, { spaceId: options.spaceId, extensionId: bundleId, version, expectedSha256: release.artifactSha256 }))
        throw new Error("workflow_extension_release_integrity_failed");
      const sourcePath = declaration.entry.match(/^\.\/([A-Za-z0-9._-]{1,128}\.(?:ts|js))$/)?.[1];
      if (!sourcePath) throw new Error("workflow_script_not_found");
      const source = await env.SCRIPTS_R2.get(`spaces/${options.spaceId}/extensions/${bundleId}/${version}/${sourcePath}`);
      if (!source || source.size > 524_288) throw new Error("workflow_script_not_found");
      const sourceBytes = await source.arrayBuffer();
      if (sourceBytes.byteLength !== source.size || sourceBytes.byteLength > 524_288) throw new Error("workflow_script_size_mismatch");
      script = { code: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(sourceBytes), metadata: { runtime: "workflow", code_capabilities: declaration.toolNames } };
    } else {
      script = await new SkillLibrary(env.SCRIPTS_R2!, options.spaceId).read(options.name);
    }
  } else {
    script = await new SkillLibrary(env.SCRIPTS_R2, options.spaceId).read(options.name);
  }
  if (!script?.code || script.metadata.runtime !== "workflow") throw new Error("workflow_script_not_found");
  const codeDigest = await workflowHash(script.code);
  const identity: DurableWorkflowIdentity = { schema: 1, runId, tenantId: options.tenantId, spaceId: options.spaceId, ...(options.projectId ? { projectId: options.projectId } : {}), actorId: options.actorId, agentId: options.agentId, ...(options.installationId ? { installationId: options.installationId } : {}), ...(groupBinding ? { groupBinding } : {}),
    startKey: options.startKey, definitionId: options.name, codeDigest, codeKey: "workflow-code/" + options.tenantId + "/" + options.spaceId + "/" + codeDigest + ".js", grantVersion: grant.version,
    reservationId: runId, expiresAt: options.expiresAt ?? Date.now() + 90 * 86400_000, workflowClass, capabilities: script.metadata.code_capabilities ?? [] };
  validateDurableWorkflowIdentity(identity);
  await env.SCRIPTS_R2.put(identity.codeKey, script.code, { httpMetadata: { contentType: "application/javascript" } });
  const input = await putWorkflowArtifact(env, identity, options.params);
  await stub.initialize(identity, input, { ...(options.budgetKey ? { budgetKey: options.budgetKey } : {}), ...(runBudgetCredits !== undefined ? { budgetCredits: runBudgetCredits } : {}),
    ...(extensionBudget ? { installationBudgetCredits: extensionBudget.monthlyCredits, installationBudgetRevision: extensionBudget.revision } : {}) });
  await stub.launch();
  return { id: runId, queued: true, durable: true };
}
