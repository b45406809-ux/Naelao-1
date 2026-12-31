import { validateExtensionManifest, type ExtensionManifest, type WorkflowClass, type WorkflowContract } from "@naelao/agent-sdk";
import { readBoundedResponseJson, upgradeInternalRequest } from "@naelao/http";
import type { OrchestrationHooks } from "../script-engine/types.js";
import type { ScriptToolSurface } from "../script-engine/tool-surface.js";
import { readWorkflowGrant, startDurableWorkflow, workflowHash, workflowHeaders, workflowRunStub, type DurableWorkflowHostEnv } from "./workflow-host.js";
import { traced } from "@naelao/tracing";

interface WorkflowInventoryRow {
  instance?: { instance_id?: string; project_id?: string | null; status?: string; scope?: string };
  manifest?: unknown;
}

export function createWorkflowHooks(env: DurableWorkflowHostEnv, scope: { tenantId: string; spaceId: string; projectId?: string; agentId: string; actorId?: string;
  groupTrigger?: { threadId: string; sessionId: string; botId: string; ownerId: string } }, parentRunId: string, tools: ScriptToolSurface): Partial<OrchestrationHooks> {
  const actor = (): string => { if (!scope.actorId || scope.actorId === "system") throw new Error("workflow_actor_required"); return scope.actorId; };
  const journal = (runId: string) => workflowRunStub(env, { ...scope, runId });
  return {
    workflowListExtensions: async () => {
      const actorId = actor();
      // Re-check the caller's membership and active project scope before exposing any package
      // ids; possession of a signed internal token alone is not a project membership grant.
      await readWorkflowGrant(env, { tenantId: scope.tenantId, spaceId: scope.spaceId, actorId, agentId: scope.agentId, ...(scope.projectId ? { projectId: scope.projectId } : {}) });
      const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(`http://spaces-worker/spaces/${encodeURIComponent(scope.spaceId)}/container-installations${scope.projectId ? `?project_id=${encodeURIComponent(scope.projectId)}` : ""}`, {
        headers: await workflowHeaders(env, scope.tenantId, actorId),
      }), env.PLATFORM_SECRET));
      if (!response.ok) throw new Error("extension_workflow_inventory_unavailable");
      const result = await readBoundedResponseJson<{ installations?: WorkflowInventoryRow[] }>(response, 2 * 1024 * 1024);
      return (result.installations ?? []).flatMap(item => {
        const instance = item.instance;
        let manifest: ExtensionManifest;
        try { manifest = validateExtensionManifest(item.manifest); } catch { return []; }
        const instanceId = instance?.instance_id, bundle = manifest.bundle;
        if (!instanceId || instance?.status !== "active" || !scope.projectId || instance.project_id !== scope.projectId
          || !["PROJECT_BOUND", "PROJECT_SHARED"].includes(instance.scope ?? "")
          || !bundle?.id || bundle.id !== manifest.id || !bundle.version) return [];
        const parts = (bundle.primitives ?? []).filter((part): part is typeof part & { id: string; kind: string } => typeof part.id === "string" && typeof part.kind === "string")
          .map(part => ({ id: part.id, kind: part.kind }));
        const workflows = (bundle.primitives ?? []).filter((part): part is WorkflowContract => part.kind === "workflow")
          .map(part => ({ id: part.id, entry: part.entry, toolNames: [...part.toolNames],
            workerRoles: (bundle.workerRoles ?? []).filter(role => role.primitiveIds?.includes(part.id!)).map(role => ({ id: role.id, principal: role.principal, invocation: role.invocation, execution: role.execution, entry: role.entry })) }));
        return [{ extensionId: bundle.id, version: bundle.version, installationId: instanceId,
          scope: instance.scope as "PROJECT_BOUND" | "PROJECT_SHARED", status: "active" as const,
          workflowRuntime: workflows.length ? "Cloudflare Workflows" as const : null,
          dependencyPins: (manifest.dependencies ?? []).map(dependency => ({ ...dependency })), parts, workflows }];
      });
    },
    workflowExtensionSettings: async input => {
      const actorId = actor();
      if (!scope.projectId) throw new Error("workflow_extension_settings_project_required");
      const callerGrant = await readWorkflowGrant(env, { tenantId: scope.tenantId, spaceId: scope.spaceId, projectId: scope.projectId,
        actorId, agentId: scope.agentId, installationId: input.installationId });
      const path = `/spaces/${encodeURIComponent(scope.spaceId)}/projects/${encodeURIComponent(scope.projectId)}`
        + `/extension-installations/${encodeURIComponent(input.installationId)}/settings-proposals`;
      const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(`http://spaces-worker${path}`, {
        method: input.action === "status" ? "GET" : "POST",
        headers: { ...await workflowHeaders(env, scope.tenantId, actorId), "x-naelao-role": callerGrant.role, "x-naelao-agent-id": scope.agentId },
        ...(input.action === "propose" ? { body: JSON.stringify({ expected_active_revision: input.expectedActiveRevision,
          expected_draft_revision: input.expectedDraftRevision, changes: input.changes }) } : {}),
      }), env.PLATFORM_SECRET));
      if (!response.ok) {
        const error = await response.json<{ error_code?: string }>().catch(() => null);
        throw new Error(error?.error_code ?? `workflow_extension_settings_failed:${response.status}`);
      }
      return readBoundedResponseJson<Record<string, unknown>>(response, 32 * 1024);
    },
    workflowCreate: async (name, code, options) => {
      const capabilities = options?.capabilities ?? [];
      const available = new Set(tools.availableOperations());
      if (capabilities.length > 64 || capabilities.some((op) => !available.has(op) || op === "Bash" || op.startsWith("workflow.") || op.startsWith("lock.") || op === "code.run_js" || op === "code.run_python")) throw new Error("workflow_capability_not_installed");
      await tools.create({ name, code, metadata: { description: "Durable workflow with pinned code and scoped capabilities", domain: "orchestration", requires_tier: 3, runtime: "workflow", code_capabilities: [...new Set(capabilities)], origin: "distilled" } });
      return { id: name };
    },
    workflowRun: async (name, params, options = {}) => {
      const startKey = options.startKey ?? await workflowHash(JSON.stringify([parentRunId, name]));
      const result = await startDurableWorkflow(env, { ...scope, actorId: actor(), name, params, startKey, ...(options.workflowClass ? { workflowClass: options.workflowClass as WorkflowClass } : {}),
        budgetKey: options.budgetKey, budgetCredits: options.budgetCredits, installationId: options.installationId, extensionId: options.extensionId,
        ...(scope.groupTrigger && options.workflowClass === "vertical_extension" ? { groupTrigger: scope.groupTrigger } : {}) });
      return { ...result, instanceId: result.id, workflow: name, context: "clean", max_context_tokens: options.maxContextTokens ?? 2000 };
    },
    workflowStatus: async (id) => workflowStatusView(await journal(id).status(actor()),
      (pointer) => journal(id).readArtifact(id, pointer)),
    workflowCancel: async (id) => { await journal(id).cancel(actor()); return { ok: true, cancelled: id }; },
    workflowSignal: async (id, type, payload) => { await journal(id).signal(actor(), type, payload); return { ok: true, signalled: id }; },
    workflowRetry: async (id) => { await journal(id).retry(actor()); return { ok: true, retrying: id }; },
    workflowSchedule: async (name, cron) => {
      actor();
      if (!scope.projectId) throw new Error("workflow_schedule_project_required");
      const response = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request("http://spaces-worker/spaces/" + encodeURIComponent(scope.spaceId) + "/scheduled-jobs", {
        method: "POST", headers: await workflowHeaders(env, scope.tenantId, actor()),
        body: JSON.stringify({ name: "workflow:" + name, cron_expression: cron, script_name: name, agent_id: scope.agentId, project_id: scope.projectId, created_by: actor() }),
      }), env.PLATFORM_SECRET));
      if (!response.ok) throw new Error("workflow_schedule_failed:" + response.status);
      return readBoundedResponseJson<{ id: string }>(response, 64 * 1024);
    },
  };
}

/** What a caller needs from a run's journal, state and result first. The raw record put the
 *  state and result after up to 256 artifact keys, and a planner's 2,000-character view of the
 *  tool result cut it off before either (staging, 2026-12-20). */
export async function workflowStatusView(
  record: { identity: { runId: string; definitionId?: string; workflowClass?: string }; status: string; attempt: number; updatedAt: number;
    result?: unknown; error?: string; usedCredits?: number; budgetCredits?: number; artifactKeys?: string[]; effectCount?: number; usageUncertain?: boolean },
  readResult: (pointer: never) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  let output: unknown;
  let outputError: string | undefined;
  if (record.status === "succeeded" && record.result) {
    try { output = await readResult(record.result as never); }
    catch (error) { outputError = error instanceof Error ? error.message.slice(0, 200) : "workflow_result_unreadable"; }
  }
  const outputText = output === undefined ? undefined : typeof output === "string" ? output : JSON.stringify(output);
  return {
    id: record.identity.runId,
    status: record.status,
    ...(outputText !== undefined ? { output: outputText.length > 1_000 ? `${outputText.slice(0, 1_000)}… (${outputText.length} characters)` : output } : {}),
    ...(outputError ? { output_error: outputError } : {}),
    ...(record.error ? { error: record.error } : {}),
    attempt: record.attempt,
    updated_at: new Date(record.updatedAt).toISOString(),
    ...(record.identity.definitionId ? { workflow: record.identity.definitionId } : {}),
    ...(record.identity.workflowClass ? { workflow_class: record.identity.workflowClass } : {}),
    ...(record.usedCredits !== undefined ? { used_credits: record.usedCredits } : {}),
    ...(record.budgetCredits !== undefined ? { budget_credits: record.budgetCredits } : {}),
    ...(record.effectCount !== undefined ? { effects: record.effectCount } : {}),
    ...(record.usageUncertain ? { usage_uncertain: true } : {}),
    artifacts: record.artifactKeys?.length ?? 0,
  };
}
