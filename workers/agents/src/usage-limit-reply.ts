// A run refused by a plan limit leaves a reply in the chat, so the message does not look ignored after a reload.
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { traceparentFor, withTrace } from "@naelao/tracing";

const USAGE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "quota_exceeded", "infra_quota_exceeded", "insufficient_credits", "subscription_inactive", "daily_user_budget_exhausted", "spend_capped",
]);

export const USAGE_LIMIT_REPLY = "Usage limit reached, so I couldn't reply. Add credits or upgrade your plan, or wait for the limit to reset, then send your message again.";

/** Best effort: the refusal is returned either way. `body` is the refused response's JSON. */
export async function saveUsageLimitReply(
  env: { SPACES_WORKER?: Fetcher; PLATFORM_SECRET: string },
  input: { tenantId: string; spaceId: string; sessionId: string; agentId?: string | undefined; runId?: string | undefined; body: unknown },
): Promise<boolean> {
  const code = (input.body as { error_code?: unknown } | null)?.error_code;
  // A delegated worker's session is internal, not a chat.
  if (typeof code !== "string" || !USAGE_LIMIT_CODES.has(code) || !env.SPACES_WORKER || !input.tenantId || !input.sessionId
    || input.sessionId.startsWith("subagent-")) return false;
  try {
    const response = await withTrace(env.SPACES_WORKER, traceparentFor(new Headers())).fetch(await signInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(input.spaceId)}/sessions/${encodeURIComponent(input.sessionId)}/messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json", "x-naelao-tenant-id": input.tenantId,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId),
        },
        body: JSON.stringify({
          role: "assistant", content: USAGE_LIMIT_REPLY, agent_id: input.agentId ?? "naelao-agent",
          metadata: { usage_limit: code },
          ...(input.runId ? { client_message_id: `run:${input.runId}` } : {}),
        }),
      },
    ), env.PLATFORM_SECRET));
    if (!response.ok) console.warn(JSON.stringify({ event: "usage_limit_reply_not_saved", space_id: input.spaceId, status: response.status }));
    return response.ok;
  } catch (error) {
    console.warn(JSON.stringify({ event: "usage_limit_reply_not_saved", space_id: input.spaceId, error: String((error as Error).message).slice(0, 120) }));
    return false;
  }
}
