import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { NoCodeSubagentManifest } from "@naelao/agent-sdk";
import { mintInternalToken, upgradeInternalInit } from "@naelao/http";
import type { Env } from "../env.js";
import { readBoundedResponseText } from "../shared/bounded-response-text.js";
import { traced, traceClass } from "@naelao/tracing";

export const NO_CODE_SUBAGENT_CONTEXT_CEILING = 2_000;
const MAX_SUBAGENT_RESULT_BYTES = 2 * 1024 * 1024;
const MAX_SUBAGENT_ERROR_BYTES = 8 * 1024;

export interface GenericSubagentParams {
  manifest: NoCodeSubagentManifest;
  tenantId: string;
  spaceId: string;
  sessionId: string;
  goal: string;
  invokerId: string;
}

export interface GenericSubagentResult {
  status: "completed";
  /** JSON response body retained verbatim so workflow persistence is always serializable. */
  output: string;
  receiptCard: { kind: "subagent_receipt"; collapsed: true; lines: [string, string] };
}

/** Executes one ephemeral verb. It cannot create threads, delegate, or exceed its context. */
export async function executeGenericSubagent(env: Pick<Env, "AGENTS_WORKER" | "PLATFORM_SECRET">, params: GenericSubagentParams): Promise<GenericSubagentResult> {
  const token = await mintInternalToken(env.PLATFORM_SECRET, params.tenantId);
  const response = await traced(env.AGENTS_WORKER).fetch("https://agents-worker/internal/subagents/execute", await upgradeInternalInit("https://agents-worker/internal/subagents/execute", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": params.tenantId, "x-naelao-internal-token": token },
    body: JSON.stringify({
      ephemeral: true,
      createThread: false,
      tenantId: params.tenantId,
      spaceId: params.spaceId,
      sessionId: params.sessionId,
      invokerId: params.invokerId,
      goal: params.goal,
      subagent: { id: params.manifest.id, name: params.manifest.name, description: params.manifest.description },
      allowedTools: params.manifest.allowedTools,
      knowledgeBaseIds: params.manifest.knowledgeBaseIds,
      maxContextTokens: NO_CODE_SUBAGENT_CONTEXT_CEILING,
    }),
  }, env.PLATFORM_SECRET));
  if (!response.ok) {
    let detail = "";
    try { detail = (await readBoundedResponseText(response, MAX_SUBAGENT_ERROR_BYTES)).slice(0, 300); } catch { detail = "response_body_unavailable"; }
    throw new Error(`generic_subagent_failed:${response.status}:${detail}`);
  }
  let output: string;
  try { output = await readBoundedResponseText(response, MAX_SUBAGENT_RESULT_BYTES); }
  catch { throw new Error("generic_subagent_result_too_large"); }
  return { status: "completed", output, receiptCard: { kind: "subagent_receipt", collapsed: true, lines: [`${params.manifest.name} completed`, "Ephemeral run · 2,000-token ceiling"] } };
}

export class GenericSubagentWorkflow extends WorkflowEntrypoint<Env, GenericSubagentParams> {
  async run(event: WorkflowEvent<GenericSubagentParams>, step: WorkflowStep): Promise<GenericSubagentResult> {
    const result = await step.do("execute-ephemeral-subagent", async () => executeGenericSubagent(this.env, event.payload));
    if (!result) throw new Error("generic_subagent_empty_result");
    return result;
  }
}
traceClass(GenericSubagentWorkflow);
