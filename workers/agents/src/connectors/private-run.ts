/**
 * Who a run acts for in private, the only case in which it may use that person's own app accounts: they asked in
 * a chat only they can see, or it is their own schedule. Anything unsure answers nobody.
 */
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";

interface PrivateRunEnv { SPACES_WORKER?: { fetch(request: Request): Promise<Response> } | undefined; PLATFORM_DB?: D1Database | undefined; PLATFORM_SECRET: string }

/** The one test of "only this person can see the chat", used for connected accounts and for approvals. A row is
 *  a thread as the spaces worker lists it to them. No thread at all is a plain one-person session. */
export function onlyTheyCanSee(rows: ReadonlyArray<Record<string, unknown>>, userId: string | undefined): boolean {
  return rows.every((row) => Boolean(userId) && row["thread_tier"] === "tier_4_scratchpad" && row["created_by"] === userId
    && row["chat_kind"] !== "customer" && !row["group_host_bot_id"] && !row["group_project_ids"]);
}

export async function isPrivateChatOf(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; sessionId: string; userId: string }): Promise<boolean> {
  if (!env.SPACES_WORKER || !input.tenantId || !input.sessionId || !input.userId) return false;
  try {
    const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(input.spaceId)}/threads?session_id=${encodeURIComponent(input.sessionId)}`,
      { headers: { "x-naelao-tenant-id": input.tenantId, "x-naelao-user-id": input.userId, "x-naelao-role": "product_end_user",
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) } },
    ), env.PLATFORM_SECRET));
    if (!response.ok) return false;
    const body = await readBoundedResponseJson<{ data?: Array<Record<string, unknown>> }>(response, 2 * 1024 * 1024);
    return Array.isArray(body.data) && onlyTheyCanSee(body.data, input.userId);
  } catch {
    return false;
  }
}

/** The person who made a schedule, from its service identity (`scheduled_job:<id>`). */
export async function scheduleCreator(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; serviceIdentityId: unknown }): Promise<string> {
  const id = typeof input.serviceIdentityId === "string" ? /^scheduled_job:([A-Za-z0-9_-]{1,128})$/.exec(input.serviceIdentityId)?.[1] : undefined;
  if (!id || !env.PLATFORM_DB) return "";
  const row = await env.PLATFORM_DB.prepare("SELECT created_by_user_id FROM scheduled_jobs WHERE id = ? AND tenant_id = ? AND space_id = ?")
    .bind(id, input.tenantId, input.spaceId).first<{ created_by_user_id: string | null }>().catch(() => null);
  return row?.created_by_user_id ?? "";
}
