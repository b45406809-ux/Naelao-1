/**
 * P24.07, first step: a bot that joined a shared Project answers in its chat. It reads only that chat and its
 * own instructions: no tools, files, memory or connections, so nothing outside the chat can reach it. The
 * person asking pays. Current membership is checked before the model call and again before the reply is kept.
 */
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { openRouterChatRouting, openRouterComplete } from "../shared/ai-client.js";
import { moderateOutboundText } from "@naelao/moderation";

export const SHARED_REPLY_MODEL = "openrouter/z-ai/glm-5.3-flash";
const MAX_REPLY_TOKENS = 700;

export interface SharedReplyPorts {
  spaces(request: Request): Promise<Response>;
  billing(request: Request): Promise<Response>;
  secret: string;
  apiKey: string | undefined;
  fetcher?: typeof globalThis.fetch;
}
export interface SharedReplyInput { tenantId: string; spaceId: string; projectId: string; userId: string; botId?: string; threadId: string; text?: string }
export interface SharedReplyResult { status: number; body: Record<string, unknown> }

interface RunScope {
  session_id: string | null;
  performer: { acting_bot_id: string; agent_id: string; bot_owner_id: string; name: string; instructions: string };
  authority_revision: number;
  membership: { id: string; revision: number };
}

const refuse = (status: number, errorCode: string): SharedReplyResult => ({ status, body: { error_code: errorCode } });

export async function replyInSharedProject(ports: SharedReplyPorts, input: SharedReplyInput): Promise<SharedReplyResult> {
  const { tenantId, spaceId, projectId, userId } = input;
  const request = async (url: string, method: string, body?: unknown, user = false) => signInternalRequest(new Request(url, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, ...(user ? { "x-naelao-user-id": userId } : {}),
      "x-naelao-internal-token": await mintInternalToken(ports.secret, tenantId) },
  }), ports.secret);
  const space = `http://spaces-worker/spaces/${encodeURIComponent(spaceId)}`;
  let botId = input.botId;
  const authorize = async () => ports.spaces(await request(
    `http://spaces-worker/internal/spaces/${encodeURIComponent(spaceId)}/shared-projects/${encodeURIComponent(projectId)}/run-authority`,
    "POST", { actor_user_id: userId, bot_id: botId, thread_id: input.threadId, text: input.text }));

  const authority = await authorize();
  if (!authority.ok) return { status: authority.status, body: await authority.json() as Record<string, unknown> };
  const scope = await authority.json() as RunScope;
  botId = scope.performer.acting_bot_id; // the second check must be for the same bot
  if (!scope.session_id) return refuse(409, "chat_not_started");
  const messagesUrl = `${space}/sessions/${encodeURIComponent(scope.session_id)}/messages`;
  const listed = await ports.spaces(await request(`${messagesUrl}?limit=30`, "GET", undefined, true));
  if (!listed.ok) return refuse(503, "chat_unavailable");
  const history = ((await listed.json() as { data?: Array<{ role: string; content: string }> }).data ?? [])
    .filter((message) => message.role === "user" || message.role === "assistant");
  if (!history.length) return refuse(409, "chat_not_started");
  if (!ports.apiKey) return refuse(503, "openrouter_key_missing");

  const runId = crypto.randomUUID(), reservationId = `${runId}:1`;
  const system = `You are ${scope.performer.name}, a bot taking part in a shared project chat with several people and bots. `
    + `Your job: ${scope.performer.instructions || "help the people in this chat"}\n`
    + "You can only reply with text here: you have no tools, files or memory of other chats. Do not claim otherwise.";
  const prompt = "The chat so far, oldest first:\n"
    + history.map((message) => `${message.role === "user" ? "Person" : "Bot"}: ${message.content.slice(0, 2_000)}`).join("\n").slice(-16_000)
    + "\n\nWrite your next reply.";
  const billing = "http://billing-worker/internal/usage/llm-tokens/reservations";
  const reserved = await ports.billing(await request(`${billing}/reserve`, "POST", {
    reservation_id: reservationId, run_id: runId, space_id: spaceId, project_id: projectId, chat_id: scope.session_id,
    payer_id: tenantId, originator_user_id: userId, payer_user_id: userId,
    estimated_tokens: Math.ceil((system.length + prompt.length) / 3) + MAX_REPLY_TOKENS,
  }));
  if (!reserved.ok) return refuse(reserved.status === 402 ? 402 : 503, reserved.status === 402 ? "quota_exceeded" : "usage_check_unavailable");

  let answer;
  try {
    answer = await openRouterComplete({ apiKey: ports.apiKey, model: SHARED_REPLY_MODEL, system, prompt, maxTokens: MAX_REPLY_TOKENS,
      providerRouting: openRouterChatRouting(), ...(ports.fetcher ? { fetcher: ports.fetcher } : {}) });
  } catch {
    await ports.billing(await request(`${billing}/release`, "POST", { reservation_id: reservationId })).catch(() => undefined);
    return refuse(502, "model_unavailable");
  }
  // The call happened, so it is charged whatever becomes of the reply.
  await ports.billing(await request(`${billing}/settle`, "POST", {
    run_id: runId, actual_tokens: answer.tokens_used, input_tokens: answer.input_tokens, output_tokens: answer.output_tokens,
    model_id: SHARED_REPLY_MODEL, ...(answer.cost_usd !== undefined ? { provider_cost_usd: answer.cost_usd } : { price_missing: true }),
  })).catch(() => undefined);

  const text = answer.text.trim();
  if (!text || !moderateOutboundText(text).allowed) return refuse(502, "no_reply");
  const still = await authorize();
  const current = still.ok ? await still.json() as RunScope : null;
  if (!current || current.membership.revision !== scope.membership.revision || current.authority_revision !== scope.authority_revision) {
    return refuse(409, "access_changed");
  }
  const kept = await ports.spaces(await request(messagesUrl, "POST", {
    role: "assistant", content: text, agent_id: scope.performer.agent_id, client_message_id: `shared-reply:${runId}`,
    metadata: { bot_id: botId, bot_name: scope.performer.name },
  })); // no user header: only the platform may write as a bot
  if (!kept.ok) return refuse(503, "reply_not_saved");
  return { status: 201, body: { run_id: runId, bot_id: botId, text } };
}
