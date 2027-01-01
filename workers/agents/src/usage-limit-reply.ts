// A run refused by a plan limit, or one that broke part way, leaves a reply in the chat, so the message does not look ignored.
import { errorLabel } from "@naelao/http";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";

const USAGE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "quota_exceeded", "infra_quota_exceeded", "insufficient_credits", "subscription_inactive", "daily_user_budget_exhausted", "spend_capped",
]);

export const USAGE_LIMIT_REPLY = "Usage limit reached, so I couldn't reply. Add credits or upgrade your plan, or wait for the limit to reset, then send your message again.";

/** A run that stopped on our side (a restart mid-run, a lost connection) is not retried, so the person is told. */
export const RUN_BROKE_REPLY = "Something went wrong on our side and I couldn't finish. Part of the work may already be done. Send your message again to retry.";

/** Best effort: the refusal is returned either way. `body` is the refused response's JSON. */
export async function saveUsageLimitReply(
  env: { SPACES_WORKER?: Fetcher; PLATFORM_SECRET: string },
  input: { tenantId: string; spaceId: string; sessionId: string; agentId?: string | undefined; runId?: string | undefined; body: unknown; status?: number | undefined },
): Promise<boolean> {
  const code = (input.body as { error_code?: unknown } | null)?.error_code;
  // A plan's own limit carries the words to show: which limit, and what lifts it.
  const planWords = code === "plan_limit_reached" ? (input.body as { message?: unknown }).message : undefined;
  const limit = typeof code === "string" && (USAGE_LIMIT_CODES.has(code) || typeof planWords === "string") ? code : undefined;
  // A delegated worker's session is internal, not a chat.
  if (!limit && !((input.status ?? 0) >= 500) || !env.SPACES_WORKER || !input.tenantId || !input.sessionId
    || input.sessionId.startsWith("subagent-")) return false;
  try {
    const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(input.spaceId)}/sessions/${encodeURIComponent(input.sessionId)}/messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json", "x-naelao-tenant-id": input.tenantId,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId),
        },
        body: JSON.stringify({
          role: "assistant", content: typeof planWords === "string" ? planWords : limit ? USAGE_LIMIT_REPLY : RUN_BROKE_REPLY, agent_id: input.agentId ?? "naelao-agent",
          metadata: limit ? { usage_limit: limit } : { run_broke: true },
          ...(input.runId ? { client_message_id: `run:${input.runId}` } : {}),
        }),
      },
    ), env.PLATFORM_SECRET));
    if (!response.ok) console.warn(JSON.stringify({ event: "usage_limit_reply_not_saved", space_id: input.spaceId, status: response.status }));
    return response.ok;
  } catch (error) {
    console.warn(JSON.stringify({ event: "usage_limit_reply_not_saved", space_id: input.spaceId, error: errorLabel(error) }));
    return false;
  }
}
