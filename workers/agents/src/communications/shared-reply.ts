/**
 * P24.07: a bot that joined a shared Project answers in its chat. The Agent DO runs the turn under the same
 * limits as a cross-owner group bot: it reads and, where its grant allows, writes only the Project's own files,
 * can search the web, and has no private workspace, memory or connected apps. The person asking pays.
 */
import { mintInternalToken, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import type { OpenRouterModelCandidate } from "../shared/openrouter-model-catalog.js";

export const SHARED_REPLY_MODEL = "openrouter/z-ai/glm-5.3-flash";

export interface SharedReplyPorts {
  spaces(request: Request): Promise<Response>;
  /** The agent instance for one bot in this chat. */
  agent(sessionId: string, agentId: string, request: Request): Promise<Response>;
  secret: string;
  model: OpenRouterModelCandidate | undefined;
}
export interface SharedReplyInput { tenantId: string; spaceId: string; projectId: string; userId: string; callerRole: string; spaceRole?: string;
  botId?: string; threadId: string; text?: string }
export interface SharedReplyResult { status: number; body: Record<string, unknown> }

export interface SharedRunScope {
  session_id: string | null;
  performer: { acting_bot_id: string; agent_id: string; bot_owner_id: string; name: string };
  preset: "read_only" | "shared_files" | "edit_named_target" | "full";
  target: string | null;
}

const refuse = (status: number, errorCode: string): SharedReplyResult => ({ status, body: { error_code: errorCode } });

export async function replyInSharedProject(ports: SharedReplyPorts, input: SharedReplyInput): Promise<SharedReplyResult> {
  const { tenantId, spaceId, projectId, userId } = input;
  const request = async (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) => signInternalRequest(new Request(url, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, ...headers,
      "x-naelao-internal-token": await mintInternalToken(ports.secret, tenantId) },
  }), ports.secret);

  const authority = await ports.spaces(await request(
    `http://spaces-worker/internal/spaces/${encodeURIComponent(spaceId)}/shared-projects/${encodeURIComponent(projectId)}/run-authority`,
    "POST", { actor_user_id: userId, bot_id: input.botId, thread_id: input.threadId, text: input.text }));
  if (!authority.ok) return { status: authority.status, body: await authority.json() as Record<string, unknown> };
  const scope = await authority.json() as SharedRunScope;
  const { acting_bot_id: botId, agent_id: agentId } = scope.performer;
  if (!scope.session_id) return refuse(409, "chat_not_started");
  let goal = input.text?.trim();
  if (!goal) {
    const listed = await ports.spaces(await request(
      `http://spaces-worker/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(scope.session_id)}/messages?limit=30`, "GET", undefined,
      { "x-naelao-user-id": userId }));
    if (!listed.ok) return refuse(503, "chat_unavailable");
    goal = ((await listed.json() as { data?: Array<{ role: string; content: string }> }).data ?? []).filter((message) => message.role === "user").at(-1)?.content.trim();
  }
  if (!goal) return refuse(409, "chat_not_started");
  if (!ports.model) return refuse(503, "model_unavailable");

  const runId = crypto.randomUUID();
  const headers = { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId,
    "x-naelao-role": input.callerRole, ...(input.spaceRole ? { "x-naelao-space-role": input.spaceRole } : {}) };
  const ran = await ports.agent(scope.session_id, agentId, await upgradeInternalRequest(new Request("http://agent-do/script/run", {
    method: "POST", headers, body: JSON.stringify({ goal, spaceId, tenantId, userId, agentId, projectId: botId, sessionId: scope.session_id,
      model: SHARED_REPLY_MODEL, openRouterCapabilityEvidence: ports.model, runId, sharedProject: { project_id: projectId, thread_id: input.threadId } }),
  }), ports.secret));
  const result = await ran.json().catch(() => ({})) as { result?: { output?: unknown }; output?: unknown; error_code?: unknown };
  if (!ran.ok) return refuse(ran.status, typeof result.error_code === "string" ? result.error_code : "no_reply");
  const output = result.result?.output ?? result.output;
  if (typeof output !== "string" || !output.trim()) return refuse(502, "no_reply");
  return { status: 201, body: { run_id: runId, bot_id: botId, text: output } };
}
