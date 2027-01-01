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

async function threadRows(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; sessionId: string; userId: string }): Promise<Array<Record<string, unknown>> | null> {
  if (!env.SPACES_WORKER || !input.tenantId || !input.sessionId || !input.userId) return null;
  try {
    const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(input.spaceId)}/threads?session_id=${encodeURIComponent(input.sessionId)}`,
      { headers: { "x-naelao-tenant-id": input.tenantId, "x-naelao-user-id": input.userId, "x-naelao-role": "product_end_user",
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) } },
    ), env.PLATFORM_SECRET));
    if (!response.ok) return null;
    const body = await readBoundedResponseJson<{ data?: Array<Record<string, unknown>> }>(response, 2 * 1024 * 1024);
    return Array.isArray(body.data) ? body.data : null;
  } catch {
    return null;
  }
}

export async function isPrivateChatOf(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; sessionId: string; userId: string; needsThread?: boolean }): Promise<boolean> {
  const rows = await threadRows(env, input);
  return rows !== null && (!input.needsThread || rows.length > 0) && onlyTheyCanSee(rows, input.userId);
}

/** Whether this person can open this chat now. False on any failure. */
export async function canOpenChat(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; sessionId: string; userId: string }): Promise<boolean> {
  if (!env.SPACES_WORKER || !input.tenantId || !input.sessionId || !input.userId) return false;
  try {
    // P28.05: a Bot's read, so SpaceDO answers only if this person could open the chat in the app.
    const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(input.spaceId)}/sessions/${encodeURIComponent(input.sessionId)}`,
      { headers: { "x-naelao-tenant-id": input.tenantId, "x-naelao-user-id": input.userId, "x-naelao-bot-read": "1",
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, input.tenantId) } },
    ), env.PLATFORM_SECRET));
    return response.ok;
  } catch {
    return false;
  }
}

/** The person a schedule runs for: whoever made it, while its current instruction is still theirs (written or
 *  confirmed by them). Once someone else rewrites it, it runs for nobody, or they could read the maker's accounts. */
export async function scheduleCreator(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; serviceIdentityId: unknown }): Promise<string> {
  const id = typeof input.serviceIdentityId === "string" ? /^scheduled_job:([A-Za-z0-9_-]{1,128})$/.exec(input.serviceIdentityId)?.[1] : undefined;
  if (!id || !env.PLATFORM_DB) return "";
  try {
    const job = await env.PLATFORM_DB.prepare("SELECT created_by_user_id, active_revision_id FROM scheduled_jobs WHERE id = ? AND tenant_id = ? AND space_id = ?")
      .bind(id, input.tenantId, input.spaceId).first<{ created_by_user_id: string | null; active_revision_id: string | null }>();
    const creator = job?.created_by_user_id;
    if (!creator) return "";
    if (!job.active_revision_id) return creator;
    // The first revision that carried the instruction now in force.
    const wrote = await env.PLATFORM_DB.prepare(`SELECT r.author_user_id, r.decided_by FROM scheduled_job_revisions r
        JOIN scheduled_job_revisions current ON current.id = ? AND current.job_id = r.job_id AND r.instruction_text IS current.instruction_text
        WHERE r.job_id = ? AND r.state IN ('active','superseded') ORDER BY r.revision_no LIMIT 1`)
      .bind(job.active_revision_id, id).first<{ author_user_id: string | null; decided_by: string | null }>();
    return wrote && (wrote.author_user_id === creator || wrote.decided_by === creator) ? creator : "";
  } catch {
    return "";
  }
}

/** Whether this person left, or was removed or suspended from, the Space and is not a member now. Waiting work of
 *  theirs must not continue, whoever approves it. A person who was never a member (a customer, the console) has not left.
 *  Throws when it cannot be read. */
export async function hasLeftSpace(db: D1Database, tenantId: string, spaceId: string, userId: string): Promise<boolean> {
  const left = await db.prepare("SELECT 1 FROM audit_log WHERE tenant_id = ? AND resource_type = 'space_member' AND resource_id = ? AND event_type IN ('space_member_left','space_member_removed','space_member_suspended') LIMIT 1")
    .bind(tenantId, `${spaceId}:${userId}`).first();
  if (!left) return false;
  return !await db.prepare("SELECT 1 FROM space_members WHERE space_id = ? AND tenant_id = ? AND end_user_id = ? AND suspended_at IS NULL")
    .bind(spaceId, tenantId, userId).first();
}

/**
 * Whose own accounts a scheduled run, or a helper of one, may use, and whether its creator may still have it run. It
 * uses the creator's accounts only where nobody else could reach what it finds: a Space of one, or a chat only they
 * see. A schedule's chat in a Space with several people is not that: others can list it and their bots can read it.
 * `withheld` names the creator's unshared accounts that were left out. Throws when the Space cannot be read.
 */
export async function scheduledAccountAccess(env: PrivateRunEnv, input: { tenantId: string; spaceId: string; jobId: string; chatSessionId?: string | undefined }):
  Promise<{ refused: "creator_left_space" } | { accountUser: string; withheld: string[] }> {
  const db = env.PLATFORM_DB;
  if (!db) throw new Error("scheduled_account_access_unavailable");
  const job = await db.prepare("SELECT created_by_user_id FROM scheduled_jobs WHERE id = ? AND tenant_id = ? AND space_id = ?")
    .bind(input.jobId, input.tenantId, input.spaceId).first<{ created_by_user_id: string | null }>();
  const creator = job?.created_by_user_id;
  if (creator && await hasLeftSpace(db, input.tenantId, input.spaceId, creator)) return { refused: "creator_left_space" };
  const user = await scheduleCreator(env, { tenantId: input.tenantId, spaceId: input.spaceId, serviceIdentityId: `scheduled_job:${input.jobId}` });
  if (!user) return { accountUser: "", withheld: [] };
  const others = await db.prepare("SELECT 1 FROM space_members WHERE space_id = ? AND tenant_id = ? AND suspended_at IS NULL AND end_user_id != ? LIMIT 1")
    .bind(input.spaceId, input.tenantId, user).first();
  if (!others || await isPrivateChatOf(env, { tenantId: input.tenantId, spaceId: input.spaceId,
    sessionId: input.chatSessionId ?? "", userId: user, needsThread: true })) return { accountUser: user, withheld: [] };
  const own = await db.prepare(`SELECT name FROM mcp_servers WHERE space_id = ? AND tenant_id = ? AND enabled = 1 AND connected_by = ? AND shared = 0
      AND (connector_provider IN ('composio','pipedream') OR auth_type = 'oauth2') ORDER BY name LIMIT 5`)
    .bind(input.spaceId, input.tenantId, user).all<{ name: string }>();
  return { accountUser: "", withheld: (own.results ?? []).map((row) => row.name) };
}
