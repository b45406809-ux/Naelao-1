import { mintInternalToken, readBoundedResponseJson, upgradeInternalRequest } from "@naelao/http";
import type { CommunicationScope } from "../communications/core.js";
import { traced } from "@naelao/tracing";
/** Voice must not attach a Project tool scope to another Project's conversation. */
export async function verifyVoiceSession(
  worker: Fetcher,
  secret: string,
  scope: CommunicationScope,
  sessionId: string
): Promise<void> {
  const headers = {
    "x-naelao-tenant-id": scope.tenantId,
    "x-naelao-user-id": scope.userId,
    "x-naelao-role": scope.role,
    "x-naelao-internal-token": await mintInternalToken(secret, scope.tenantId),
  };
  const base = `http://spaces/spaces/${encodeURIComponent(scope.spaceId)}`;
  const response = await traced(worker).fetch(
    await upgradeInternalRequest(new Request(base + "/sessions/" + encodeURIComponent(sessionId), {
      headers,
    }), secret)
  );
  if (!response.ok) throw new Error("voice_session_unavailable");
  const session = await readBoundedResponseJson<{
    id?: string;
    thread_id?: string | null;
    project_id?: string | null;
    status?: string;
    metadata?: string | Record<string, unknown>;
    space_id?: string;
    tenant_id?: string;
  }>(response, 16384);
  if (
    session.id !== sessionId ||
    (session.status !== undefined && session.status !== "active") ||
    (session.space_id !== undefined && session.space_id !== scope.spaceId) ||
    (session.tenant_id !== undefined && session.tenant_id !== scope.tenantId)
  )
    throw new Error("voice_session_mismatch");
  const metadata =
    typeof session.metadata === "string"
      ? JSON.parse(session.metadata)
      : session.metadata;
  if (metadata?.session_kind === "heartbeat")
    throw new Error("heartbeat_is_not_a_conversation");
  let project = session.project_id ?? null;
  if (session.thread_id) {
    const response = await traced(worker).fetch(
      await upgradeInternalRequest(new Request(base + "/threads/" + encodeURIComponent(session.thread_id), {
        headers,
      }), secret)
    );
    if (!response.ok) throw new Error("voice_session_unavailable");
    const thread = await readBoundedResponseJson<{
      project_id?: string | null;
      session_id?: string | null;
    }>(response, 16384);
    if (thread.session_id && thread.session_id !== sessionId)
      throw new Error("voice_session_mismatch");
    project = thread.project_id ?? null;
  }
  if (!session.thread_id && !project) {
    // A real session row names neither: the chat's thread points at the session, so ask for that link.
    const response = await traced(worker).fetch(
      await upgradeInternalRequest(new Request(base + "/sessions/" + encodeURIComponent(sessionId) + "/compact-scope", {
        headers,
      }), secret)
    );
    if (!response.ok) throw new Error("voice_session_unavailable");
    project = (await readBoundedResponseJson<{ project_id?: string | null }>(response, 16384)).project_id ?? null;
  }
  if (project !== (scope.projectId ?? null))
    throw new Error("voice_session_project_mismatch");
  if (!project) return;
  // A bot made for a member answers its owner only, on a call as in chat.
  const closed = await traced(worker).fetch(new Request(
    `http://spaces/internal/spaces/${encodeURIComponent(scope.spaceId)}/projects/${encodeURIComponent(project)}/closed?user_id=${encodeURIComponent(scope.userId)}`,
    { headers: { "x-naelao-platform-secret": secret, "x-naelao-tenant-id": scope.tenantId } }));
  if (!closed.ok || (await readBoundedResponseJson<{ closed?: boolean }>(closed, 1024)).closed !== false)
    throw new Error("voice_bot_closed");
}
