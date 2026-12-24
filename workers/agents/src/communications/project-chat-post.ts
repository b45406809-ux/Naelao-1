/**
 * P24.13b: from the person's own chat, a bot says something in a shared project it belongs to. Both the person
 * and the bot must be members at the moment of posting; the message records who asked.
 */
import { mintInternalToken, signInternalRequest } from "@naelao/http";

export interface ProjectPostInput { tenantId: string; spaceId: string; userId: string; botId: string; project: string; message: string; secret: string;
  spaces(request: Request): Promise<Response> }
export type ProjectPostResult = { ok: true; project: string } | { ok: false; reason: string; projects?: string[] };

export async function postInProjectChat(input: ProjectPostInput): Promise<ProjectPostResult> {
  const space = `http://spaces-worker/spaces/${encodeURIComponent(input.spaceId)}`;
  const request = async (url: string, method: string, body?: unknown, asPerson = false) => input.spaces(await signInternalRequest(new Request(url, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId,
      ...(asPerson ? { "x-naelao-user-id": input.userId, "x-naelao-role": "product_end_user" } : {}),
      "x-naelao-internal-token": await mintInternalToken(input.secret, input.tenantId) },
  }), input.secret));

  const listed = await request(`${space}/shared-projects`, "GET", undefined, true);
  if (!listed.ok) return { ok: false, reason: "projects_unavailable" };
  const all = ((await listed.json() as { data?: Array<{ id: string; title: string; status: string; thread_id: string | null; session_id?: string | null; bot_ids?: string[] }> }).data ?? [])
    .filter((project) => project.status === "active" && project.bot_ids?.includes(input.botId));
  const wanted = input.project.trim().toLowerCase();
  const matches = all.filter((project) => project.id === input.project || project.title.toLowerCase() === wanted);
  if (matches.length !== 1) return { ok: false, reason: "project_not_found", projects: all.map((project) => project.title).slice(0, 20) };
  const project = matches[0]!;
  if (!project.thread_id || !project.session_id) return { ok: false, reason: "chat_not_started" };

  const authority = await request(`http://spaces-worker/internal/spaces/${encodeURIComponent(input.spaceId)}/shared-projects/${encodeURIComponent(project.id)}/run-authority`,
    "POST", { actor_user_id: input.userId, bot_id: input.botId, thread_id: project.thread_id });
  if (!authority.ok) return { ok: false, reason: "not_allowed_in_that_project" };
  const { performer } = await authority.json() as { performer: { agent_id: string; name: string } };
  const posted = await request(`${space}/sessions/${encodeURIComponent(project.session_id)}/messages`, "POST", {
    role: "assistant", content: input.message, agent_id: performer.agent_id,
    metadata: { bot_id: input.botId, bot_name: performer.name, asked_by: input.userId },
  }); // no person headers: only the platform writes as a bot
  return posted.ok ? { ok: true, project: project.title } : { ok: false, reason: "message_not_saved" };
}
