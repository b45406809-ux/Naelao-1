import { apiFetch, type SessionCredentials } from "./core";

export type SharedPreset = "read_only" | "shared_files" | "edit_named_target" | "full";
export type SharedProject = { id: string; title: string; status: string; created_by: string; created_at: string; thread_id: string | null; session_id?: string | null; bot_ids?: string[]; deletes_after?: string | null };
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
  apiFetch<{ data: SharedMember[]; funding_bot_id?: string | null }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/members`, { session, cache: "no-store" });
export const inviteToSharedProject = (spaceId: string, session: SessionCredentials, projectId: string,
  body: { principal_type: "human" | "bot"; principal_id: string; preset?: SharedPreset }) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/invitations`, session, body);
export const actOnSharedMembership = (spaceId: string, session: SessionCredentials, projectId: string, membershipId: string,
  action: "accept" | "decline" | "remove" | "preset" | "offer-ownership" | "accept-ownership", body: { revision: number; preset?: SharedPreset }) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/memberships/${encodeURIComponent(membershipId)}/${action}`, session, body);
/** Other people's bots then count against the lead bot's daily limit. Only that bot's owner can switch it on. */
export const setSharedProjectFunding = (spaceId: string, session: SessionCredentials, projectId: string, enabled: boolean) =>
  apiFetch<{ funding_bot_id: string | null }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/funding`, { method: "PUT", session, body: JSON.stringify({ enabled }) });
export type ProjectTask = { task_id: string; title: string; status: string };
const tasks = (spaceId: string, projectId: string) => `${base(spaceId)}/${encodeURIComponent(projectId)}/tasks`;
export const listProjectTasks = (spaceId: string, session: SessionCredentials, projectId: string) =>
  apiFetch<{ data: ProjectTask[] }>(tasks(spaceId, projectId), { session, cache: "no-store" });
export const addProjectTask = (spaceId: string, session: SessionCredentials, projectId: string, title: string) =>
  post<ProjectTask>(tasks(spaceId, projectId), session, { title });
export const setProjectTaskDone = (spaceId: string, session: SessionCredentials, projectId: string, taskId: string, done: boolean) =>
  post(`${tasks(spaceId, projectId)}/${encodeURIComponent(taskId)}/${done ? "done" : "reopen"}`, session, {});
export const deleteSharedProject = (spaceId: string, session: SessionCredentials, projectId: string) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/deletion`, session, {});
export const setSharedProjectArchived = (spaceId: string, session: SessionCredentials, projectId: string, archived: boolean) =>
  post(`${base(spaceId)}/${encodeURIComponent(projectId)}/${archived ? "archive" : "restore"}`, session, {});
/** The bot that answers is chosen by the server: the one @mentioned in `text`, else the lead. */
export const replyInProjectChat = (spaceId: string, session: SessionCredentials, projectId: string, threadId: string, text: string) =>
  post<{ text?: string; queued?: boolean }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/reply`, session, { thread_id: threadId, text });

export const stopProjectReply = (spaceId: string, session: SessionCredentials, projectId: string, threadId: string, text: string) =>
  post<{ stopped: boolean }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/reply/stop`, session, { thread_id: threadId, text });

export type ProjectApp = { app: string; connected_by: string; connected_at: string };
export const listProjectApps = (spaceId: string, session: SessionCredentials, projectId: string) =>
  apiFetch<{ data: ProjectApp[]; manage: boolean }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/apps`, { session, cache: "no-store" });
export const connectProjectApp = (spaceId: string, session: SessionCredentials, projectId: string, app: string, returnUrl: string) =>
  post<{ connect_url: string }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(app)}/connect`, session, { return_url: returnUrl });
export const removeProjectApp = (spaceId: string, session: SessionCredentials, projectId: string, app: string) =>
  post<{ app: string }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(app)}/remove`, session, {});

export type ConvertibleGroup = { source_thread_id: string; title: string | null; phase: "eligible" | "quarantined"; reason: string | null;
  counts: { accepted_guests: number; pending_guests: number; messages: number } };
export const listConvertibleGroups = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ data: ConvertibleGroup[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/group-conversion-preview`, { session, cache: "no-store" });
export const convertGroupToProject = (spaceId: string, session: SessionCredentials, threadId: string) =>
  post<{ id: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/group-conversion`, session, { thread_id: threadId });

/** A message a member's schedule sends to the Project's bot, as that member, at set times. */
export type SharedSchedule = { id: string; bot_id: string; text: string; every_minutes: number | null; next_at: number | null; status: "active" | "paused" | "done"; reason: string | null; created_by: string };
const schedules = (spaceId: string, projectId: string) => `${base(spaceId)}/${encodeURIComponent(projectId)}/schedules`;
export const listSharedSchedules = (spaceId: string, session: SessionCredentials, projectId: string) =>
  apiFetch<{ data: SharedSchedule[] }>(schedules(spaceId, projectId), { session, cache: "no-store" });
export const createSharedSchedule = (spaceId: string, session: SessionCredentials, projectId: string, body: { text: string; every_minutes: number; thread_id: string }) =>
  post<SharedSchedule>(schedules(spaceId, projectId), session, body);
export const actOnSharedSchedule = (spaceId: string, session: SessionCredentials, projectId: string, id: string, action: "pause" | "resume" | "delete", botId?: string) =>
  post(`${schedules(spaceId, projectId)}/${encodeURIComponent(id)}/${action}`, session, botId ? { bot_id: botId } : {});

/** The files the Project's bots have written; only its members can read them. */
export const listSharedFiles = (spaceId: string, session: SessionCredentials, projectId: string) =>
  apiFetch<{ data: Array<{ path: string; size: number }> }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/files`, { session, cache: "no-store" });
export const readSharedFile = (spaceId: string, session: SessionCredentials, projectId: string, path: string) =>
  apiFetch<{ content?: string; encoding?: string; too_large?: boolean }>(`${base(spaceId)}/${encodeURIComponent(projectId)}/files/${path.split("/").map(encodeURIComponent).join("/")}`, { session, cache: "no-store" });
