import { apiFetch, type SessionCredentials } from "./core";

export type SharedPreset = "read_only" | "shared_files" | "edit_named_target" | "full";
export type SharedProject = { id: string; title: string; status: string; created_by: string; created_at: string; thread_id: string | null; session_id?: string | null; bot_ids?: string[] };
export type SharedInvitation = {
  id: string; project_id: string; title: string; principal_type: "human" | "bot"; principal_id: string; bot_name: string | null;
  status: "pending" | "active"; revision: number; requested_preset: SharedPreset | null; accepted_preset: SharedPreset | null;
};
export type SharedMember = {
  id: string; principal_type: "human" | "bot"; principal_id: string; role: "owner" | "admin" | "member" | "lead" | "participant";
  status: "pending" | "active"; revision: number; requested_preset: SharedPreset | null; accepted_preset: SharedPreset | null;
  owner_offered_at?: string | null;
};

const base = (spaceId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/shared-projects`;
const post = <T>(path: string, session: SessionCredentials, body: unknown) =>
  apiFetch<T>(path, { method: "POST", session, body: JSON.stringify(body) });

export const listSharedProjects = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ data: SharedProject[]; invitations?: SharedInvitation[] }>(base(spaceId), { session, cache: "no-store" });
export const createSharedProject = (spaceId: string, session: SessionCredentials, title: string, idempotencyKey: string) =>
  post<SharedProject>(base(spaceId), session, { title, idempotency_key: idempotencyKey });
export const listSharedMembers = (spaceId: string, session: SessionCredentials, projectId: string) =>
  apiFetch<{ data: SharedMember[] }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/members`, { session, cache: "no-store" });
export const inviteToSharedProject = (spaceId: string, session: SessionCredentials, projectId: string,
  body: { principal_type: "human" | "bot"; principal_id: string; preset?: SharedPreset }) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/invitations`, session, body);
export const actOnSharedMembership = (spaceId: string, session: SessionCredentials, projectId: string, membershipId: string,
  action: "accept" | "decline" | "remove" | "preset" | "offer-ownership" | "accept-ownership", body: { revision: number; preset?: SharedPreset }) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/memberships/${encodeURIComponent(membershipId)}/${action}`, session, body);
export const setSharedProjectArchived = (spaceId: string, session: SessionCredentials, projectId: string, archived: boolean) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/${archived ? "archive" : "restore"}`, session, {});
export const askSharedBot = (spaceId: string, session: SessionCredentials, projectId: string, botId: string, threadId: string) =>
  post<{ text: string }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/reply`, session, { bot_id: botId, thread_id: threadId });
export const startSharedChat = (spaceId: string, session: SessionCredentials, threadId: string) =>
  post<{ id: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions`, session, { thread_id: threadId });
/** A message to the shared chat on its own: no bot runs until someone asks one. */
export const postSharedMessage = (spaceId: string, session: SessionCredentials, sessionId: string, content: string) =>
  post(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/messages`, session,
    { role: "user", content, client_message_id: crypto.randomUUID() });
