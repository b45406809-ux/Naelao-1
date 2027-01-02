import { ApiError } from "../request";
import type { ExtensionBusinessAction } from "@naelao/agent-sdk";
import { buildCreateBotGroupPayload } from "../bot-group-payload";
import type { CreateBotGroupInput } from "../bot-group-payload";
import { startSession } from "./chats";
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";
import type { Project } from "./projects";
import { getAssistantPolicy } from "./spaces";
import type { ExtensionRelease } from "./spaces";

// ── Threads ────────────────────────────────────────────────────────────────

export interface ThreadSummary {
  id: string;
  space_id: string;
  project_id: string | null;
  title: string | null;
  status: string;
  thread_kind: string;
  /** Stored chat kind (D04.M1.1); null for system threads. Absent on servers that predate it. */
  chat_kind?: "owner" | "group" | "customer" | null;
  thread_tier?: "tier_1_team" | "tier_2_task" | "tier_3_consult" | "tier_4_scratchpad";
  created_by?: string | null;
  system_internal?: number | boolean;
  parent_thread_id: string | null;
  session_id: string | null;
  /** Group threads: 2..5 member projects whose project bots chat together in this one thread (project_id = first member). */
  group_project_ids?: string[] | null;
  /** Accepted or invited member bots for owner-created group chats, scoped to this viewer. */
  bot_group_members?: Array<{ bot_id: string; bot_name?: string; agent_id?: string; role: "host" | "guest"; status: "pending" | "accepted" }>;
  /** The bot(s) owned by the current viewer that have accepted membership in this group. */
  viewer_group_bot_ids?: string[];
  /** Access ceilings keyed only by the current viewer's own accepted bot IDs. */
  viewer_group_access_presets?: Record<string, BotGroupAccessPreset | null>;
  group_host_bot_id?: string;
  created_at: string;
  updated_at: string;
}

export type BotGroupAccessPreset = "read_only" | "shared_files" | "edit_named_target" | "full";
export type GroupBoardTaskStatus = "open" | "claimed" | "submitted" | "accepted" | "revision_requested" | "rejected";
export interface GroupBoardTask {
  task_id: string; title: string; description: string; status: GroupBoardTaskStatus;
  created_by_bot_id: string; claimed_by_bot_id: string | null; submission: string | null;
  review_decision: "accepted" | "revision_requested" | "rejected" | null; review_notes: string | null;
  created_at: string; updated_at: string; votes?: Array<{ vote: "approve" | "reject" }>;
}
export interface GroupExtensionCatalogItem { id: string; version: string; name: string; description: string; default_installed: boolean }
export interface GroupExtensionInstallation { extension_id: string; version: string; status: "active" | "removed"; installed_at: string }
export interface GroupLeaderboardEntry { bot_id: string; bot_name: string; accepted_tasks: number }
export interface BotGroupInvitation {
  id: string;
  group_thread_id: string;
  space_id: string;
  member_bot_id: string;
  requested_preset: BotGroupAccessPreset;
  requested_target: string | null;
  host_bot_id: string;
  title: string | null;
}

export interface BotGroupCandidate {
  id: string;
  name: string;
  owned_by_viewer: boolean;
  role: string | null;
}

export interface BotGroupMembership extends Omit<BotGroupInvitation, "host_bot_id" | "title"> {
  host_bot_id?: string;
  title?: string | null;
  bot_owner_user_id: string;
  role: "host" | "guest";
  status: "pending" | "accepted" | "declined" | "removed" | "left";
  accepted_preset: BotGroupAccessPreset | null;
  accepted_target: string | null;
  invited_by: string | null;
  accepted_at: string | null;
  removed_at: string | null;
}

export interface SpaceManagedBotGroupMembership {
  thread_id: string;
  host_bot_id: string;
  host_bot_name: string;
  bot_id: string;
  bot_name: string;
  status: "pending" | "accepted";
  accepted_preset: BotGroupAccessPreset | null;
  created_at: string;
  updated_at: string;
}

export interface BotOwnershipTransfer {
  id: string;
  space_id: string;
  project_id: string;
  bot_name: string;
  from_user_id: string;
  to_user_id: string;
  direction: "incoming" | "outgoing";
  created_at: string;
}

export async function listThreads(
  spaceId: string,
  session: SessionCredentials,
  opts: { projectId?: string; includeSubThreads?: boolean; sessionId?: string } = {}
): Promise<ThreadSummary[]> {
  const params = new URLSearchParams();
  if (opts.projectId) params.set("project_id", opts.projectId);
  if (opts.sessionId) params.set("session_id", opts.sessionId);
  if (opts.includeSubThreads) params.set("include_sub_threads", "true");
  const qs = params.size ? `?${params.toString()}` : "";
  const res = await apiFetch<{ data: ThreadSummary[]; count: number }>(`/v1/spaces/${spaceId}/threads${qs}`, { session });
  return res.data;
}

// A project thread's own private assistant<->agent consult subthreads (§A1.18 thread model) —
// hidden from the default project thread list, fetched explicitly here for the collapsed
// "Assistant" panel on that thread's own page. Always answered in full regardless of the
// project's show_sub_threads default (SpaceDO honors an explicit parent_thread_id ask).
export async function listSubthreads(spaceId: string, parentThreadId: string, session: SessionCredentials): Promise<ThreadSummary[]> {
  const res = await apiFetch<{ data: ThreadSummary[]; count: number }>(
    `/v1/spaces/${spaceId}/threads?parent_thread_id=${encodeURIComponent(parentThreadId)}`,
    { session }
  );
  return res.data;
}

/** The Space bot project (created on first call; idempotent). Cached per space for the page's
 *  lifetime so Home, the sidebar and New Session share one request. */
export const spaceBotCache = new Map<string, Promise<Project>>();
export function ensureSpaceBot(spaceId: string, session: SessionCredentials): Promise<Project> {
  const cached = spaceBotCache.get(spaceId);
  if (cached) return cached;
  const pending = apiFetch<Project>(`/v1/spaces/${spaceId}/space-bot`, { method: "POST", body: "{}", session });
  spaceBotCache.set(spaceId, pending);
  pending.catch(() => spaceBotCache.delete(spaceId));
  return pending;
}

/** Start a private chat with the Space bot (replaces startSession for the Space Assistant). */
export async function startSpaceBotThread(spaceId: string, session: SessionCredentials, title?: string): Promise<{ project: Project; thread: ThreadSummary }> {
  const project = await ensureSpaceBot(spaceId, session);
  const thread = await createThread(spaceId, session, { project_id: project.id, ...(title ? { title } : {}) });
  return { project, thread };
}

export async function createThread(
  spaceId: string,
  session: SessionCredentials,
  opts: { title?: string; project_id?: string; thread_tier?: "tier_1_team" | "tier_2_task" | "tier_3_consult" | "tier_4_scratchpad" } = {}
): Promise<ThreadSummary> {
  return apiFetch(`/v1/spaces/${spaceId}/threads`, { method: "POST", body: JSON.stringify(opts), session });
}

export async function createBotGroup(
  spaceId: string,
  session: SessionCredentials,
  input: CreateBotGroupInput,
): Promise<{ thread: ThreadSummary; host_bot_id: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/groups`, {
    method: "POST", session, body: JSON.stringify(buildCreateBotGroupPayload(input)),
  });
}

export async function listBotGroupCandidates(spaceId: string, session: SessionCredentials): Promise<BotGroupCandidate[]> {
  const response = await apiFetch<{ data: BotGroupCandidate[]; count: number }>(`/v1/spaces/${spaceId}/group-bots`, { session });
  return response.data;
}

export async function inviteBotToGroup(
  spaceId: string,
  threadId: string,
  session: SessionCredentials,
  input: { memberBotId: string; requestedPreset: BotGroupAccessPreset; requestedTarget?: string },
): Promise<{ data: BotGroupMembership }> {
  return apiFetch(`/v1/spaces/${spaceId}/groups/${encodeURIComponent(threadId)}/invites`, {
    method: "POST", session,
    body: JSON.stringify({ member_bot_id: input.memberBotId, requested_preset: input.requestedPreset,
      ...(input.requestedTarget ? { requested_target: input.requestedTarget } : {}) }),
  });
}

export async function listBotGroupInvitations(spaceId: string, session: SessionCredentials): Promise<BotGroupInvitation[]> {
  const response = await apiFetch<{ data: BotGroupInvitation[]; count: number }>(`/v1/spaces/${spaceId}/group-invitations`, { session });
  return response.data;
}

export async function acceptBotGroupInvitation(
  spaceId: string,
  membershipId: string,
  session: SessionCredentials,
  input?: { acceptedPreset?: BotGroupAccessPreset; acceptedTarget?: string },
): Promise<{ data: BotGroupMembership }> {
  return apiFetch(`/v1/spaces/${spaceId}/group-invitations/${encodeURIComponent(membershipId)}/accept`, {
    method: "POST", session, body: JSON.stringify({ ...(input?.acceptedPreset ? { accepted_preset: input.acceptedPreset } : {}),
      ...(input?.acceptedTarget ? { accepted_target: input.acceptedTarget } : {}) }),
  });
}

export async function declineBotGroupInvitation(spaceId: string, membershipId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/group-invitations/${encodeURIComponent(membershipId)}/decline`, { method: "POST", session, body: "{}" });
}

export async function removeBotFromGroup(spaceId: string, threadId: string, botId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/groups/${encodeURIComponent(threadId)}/members/${encodeURIComponent(botId)}`, { method: "DELETE", session, body: "{}" });
}

export async function listSpaceManagedBotGroupMemberships(spaceId: string, session: SessionCredentials): Promise<SpaceManagedBotGroupMembership[]> {
  const response = await apiFetch<{ data: SpaceManagedBotGroupMembership[]; count: number; metadata_only: true }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/group-memberships`, { session, cache: "no-store" });
  return response.data;
}

export interface LegacyBotSharingPreview {
  space_id: string;
  candidate_projects: number;
  ready_projects: number;
  candidate_legacy_group_chats: number;
  ready_legacy_group_chats: number;
  issue_counts: Record<string, number>;
  conversion_records: number;
  open_quarantine_records: number;
  legacy_sharing_retired: boolean;
  legacy_sharing_retired_at: string | null;
}

export async function previewLegacyBotSharing(spaceId: string, session: SessionCredentials): Promise<LegacyBotSharingPreview> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/bot-sharing-migration/preview`, { session, cache: "no-store" });
}

export async function convertLegacyBotSharing(spaceId: string, session: SessionCredentials, limit = 20): Promise<{
  processed: number; converted: number; quarantined: number; groups_converted: number; projects_converted: number;
}> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/bot-sharing-migration/convert`, {
    method: "POST", session, body: JSON.stringify({ confirmation: "convert_legacy_sharing", limit }),
  });
}

export async function retireLegacyBotSharing(spaceId: string, session: SessionCredentials): Promise<{
  retired: boolean; retired_by: string; retired_at: string; idempotent: boolean;
}> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/bot-sharing-migration/retire`, {
    method: "POST", session, body: JSON.stringify({ confirmation: "retire_legacy_sharing" }),
  });
}

export async function leaveBotGroup(spaceId: string, threadId: string, botId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/groups/${encodeURIComponent(threadId)}/leave`, {
    method: "POST", session, body: JSON.stringify({ member_bot_id: botId }),
  });
}

export async function listGroupBoardTasks(spaceId: string, threadId: string, botId: string, session: SessionCredentials): Promise<GroupBoardTask[]> {
  const response = await apiFetch<{ data: GroupBoardTask[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/board?bot_id=${encodeURIComponent(botId)}`,
    { session, cache: "no-store" },
  );
  return response.data;
}

export async function createGroupBoardTask(spaceId: string, threadId: string, botId: string, input: { title: string; description?: string }, session: SessionCredentials): Promise<GroupBoardTask> {
  const response = await apiFetch<{ data: GroupBoardTask }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/board`,
    { method: "POST", session, body: JSON.stringify({ bot_id: botId, ...input }) },
  );
  return response.data;
}

export async function actOnGroupBoardTask(spaceId: string, threadId: string, botId: string, taskId: string,
  action: "claim" | "submit" | "review" | "vote", input: { content?: string; decision?: "accepted" | "revision_requested" | "rejected"; notes?: string; vote?: "approve" | "reject" }, session: SessionCredentials): Promise<unknown> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/board/${encodeURIComponent(taskId)}/${action}`,
    { method: "POST", session, body: JSON.stringify({ bot_id: botId, ...input }) });
}

export async function listGroupExtensions(spaceId: string, threadId: string, session: SessionCredentials): Promise<{
  catalog: GroupExtensionCatalogItem[]; installed: GroupExtensionInstallation[];
}> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/extensions`, { session, cache: "no-store" });
}

export async function setGroupExtensionInstalled(spaceId: string, threadId: string, extensionId: string, installed: boolean,
  session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/extensions/${encodeURIComponent(extensionId)}/install`, {
    method: installed ? "POST" : "DELETE", session,
  });
}

export async function listGroupLeaderboard(spaceId: string, threadId: string, session: SessionCredentials): Promise<GroupLeaderboardEntry[]> {
  const response = await apiFetch<{ data: GroupLeaderboardEntry[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/leaderboard`, { session, cache: "no-store" });
  return response.data;
}

export async function listBotOwnershipTransfers(spaceId: string, session: SessionCredentials): Promise<BotOwnershipTransfer[]> {
  const response = await apiFetch<{ data: BotOwnershipTransfer[]; count: number }>(`/v1/spaces/${encodeURIComponent(spaceId)}/bot-ownership-transfers`, { session, cache: "no-store" });
  return response.data ?? [];
}

export async function requestBotOwnershipTransfer(spaceId: string, projectId: string, recipientUserId: string, session: SessionCredentials): Promise<{ id: string; status: "pending" }> {
  const response = await apiFetch<{ data: { id: string; status: "pending" } }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/ownership-transfers`, {
    method: "POST", session, body: JSON.stringify({ recipient_user_id: recipientUserId.trim() }),
  });
  return response.data;
}

export async function actOnBotOwnershipTransfer(spaceId: string, transferId: string, action: "accept" | "decline" | "cancel", session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/bot-ownership-transfers/${encodeURIComponent(transferId)}/${action}`, { method: "POST", session, body: "{}" });
}

export async function setBotPaused(spaceId: string, projectId: string, paused: boolean, session: SessionCredentials): Promise<{
  project_id: string; bot_paused: boolean; bot_paused_at: string | null; bot_paused_by: string | null;
}> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/bot-pause`, {
    method: "POST", session, body: JSON.stringify({ paused }), cache: "no-store",
  });
}

export type BotMentionPolicy = "nobody" | "group_members" | "anyone";
export async function getBotMentionPolicy(spaceId: string, botId: string, session: SessionCredentials): Promise<BotMentionPolicy> {
  const response = await apiFetch<{ data: { project_id: string; policy: BotMentionPolicy } }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(botId)}/mention-policy`, { session, cache: "no-store" });
  return response.data.policy;
}
export async function setBotMentionPolicy(spaceId: string, botId: string, policy: BotMentionPolicy, session: SessionCredentials): Promise<BotMentionPolicy> {
  const response = await apiFetch<{ data: { project_id: string; policy: BotMentionPolicy } }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(botId)}/mention-policy`,
    { method: "PUT", session, cache: "no-store", body: JSON.stringify({ policy }) });
  return response.data.policy;
}

export type GroupPublishCandidate = { path: string; size: number; source_hash: string; destination_hash: string | null; destination_too_large: boolean };
export async function listGroupPublishCandidates(spaceId: string, threadId: string, session: SessionCredentials): Promise<{ data: GroupPublishCandidate[]; truncated: boolean }> {
  const response = await apiFetch<{ data: GroupPublishCandidate[]; truncated?: boolean }>(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/files/publish-candidates`, { session, cache: "no-store" });
  return { data: response.data ?? [], truncated: response.truncated === true };
}
export async function publishGroupFile(spaceId: string, threadId: string, session: SessionCredentials, candidate: GroupPublishCandidate): Promise<{ group_thread_id: string; path: string; size: number; sha256: string }> {
  const response = await apiFetch<{ data: { group_thread_id: string; path: string; size: number; sha256: string } }>(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(threadId)}/files/publish`, {
    method: "POST", session, body: JSON.stringify({ path: candidate.path, expected_source_hash: candidate.source_hash, expected_destination_hash: candidate.destination_hash }),
  });
  return response.data;
}

export async function getThread(spaceId: string, threadId: string, session: SessionCredentials): Promise<ThreadSummary> {
  return apiFetch(`/v1/spaces/${spaceId}/threads/${threadId}`, { session });
}

// ── Agent definitions (read-only picker) ─────────────────────────────────────

export interface AgentDefinitionSummary {
  id: string;
  name?: string;
  description?: string;
}

export async function listAgentDefinitions(spaceId: string, session: SessionCredentials): Promise<AgentDefinitionSummary[]> {
  // space_id must be explicit — SpaceDO returns EVERY agent definition in the DO instance when
  // it's omitted (fine for single-space DOs, wrong once sub-space registry rows share one DO).
  const res = await apiFetch<{ data?: AgentDefinitionSummary[] } | AgentDefinitionSummary[]>(
    `/v1/spaces/${spaceId}/agent-definitions?space_id=${encodeURIComponent(spaceId)}`,
    { session }
  );
  return Array.isArray(res) ? res : res.data ?? [];
}

export async function createCustomAgent(
  spaceId: string,
  session: SessionCredentials,
  custom: {
    name: string; description?: string; instructions: string;
    prebuilt_scripts: string[]; approval_mode?: "always_ask" | "gate_unless_listed" | "yolo";
    auto_approved_actions?: string[]; project_id?: string;
    skills?: string[]; connectors?: string[];
    // AVOS plan step 5 — optional capability-firewall archetype. Omitted = unrestricted (the
    // prebuilt_scripts list above is used verbatim, unchanged legacy behavior).
    archetype?: string;
  }
): Promise<{ agent_id: string; agent_definition_id: string; custom: boolean; rejected_scripts?: string[] }> {
  return apiFetch(`/v1/spaces/${spaceId}/agents/custom`, { method: "POST", body: JSON.stringify(custom), session });
}

export interface CrossSpaceGrant {
  id: string; grantee_space_id: string; target_space_id: string; resource_id: string; granted_by: string; created_at: string;
  expires_at: string; revoked_at: string | null;
}
export interface RuntimeCatalogueEntry {
  id: string; name: string; description: string; category: string; available: boolean;
  plan_available?: boolean; plan_reason?: string;
  project_runtime_capabilities?: string[];
  image?: string; exported_binaries?: string[];
  install_manifest?: { id?: string; containers?: Array<{ id: string; image: string; resources: { memoryMb: number; cpuCores: number; timeoutSeconds: number }; networkPolicy?: string }> };
}
export async function listRuntimeCatalogue(spaceId: string, session: SessionCredentials, projectId?: string) {
  const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  return apiFetch<{ images: RuntimeCatalogueEntry[]; installed_slots_per_workspace: number }>(`/v1/spaces/${encodeURIComponent(spaceId)}/runtime-catalog${query}`, { session });
}
export interface ContainerInstallation {
  instance: { instance_id?: string; extension_id: string; instance_key?: string; project_id: string | null; scope: string; status: string; installed_at: string; generation?: number; release_version?: string | null;
    pinned_artifact_sha256?: string | null; manifest_sha256?: string | null; publisher_payload_sha256?: string | null;
    publisher_attestation_valid?: boolean; publisher_key_id?: string | null; publisher_trusted?: boolean; publisher_revoked_at?: string | null };
  manifest: { id?: string; name?: string; declaredPermissions?: string[]; capabilityRequirements?: string[]; resourceRequirements?: ProjectExtensionResourceRequirement[]; settingsSchema?: import("@naelao/agent-sdk").ExtensionSettingsSchema; settingsActivation?: "owner_publish"; containers?: Array<{ id?: string }>; bundle?: { id?: string; version?: string; primitives?: Array<{ kind?: string; id?: string; name?: string; scope?: string; gadgetReads?: Array<{ gadgetId: string; tables: string[] }>; gadgetWrites?: Array<{ gadgetId: string; tables: string[]; operations: string[] }>; businessActions?: Array<{ id: string }> }> } };
}
export async function listContainerInstallations(spaceId: string, session: SessionCredentials, projectId?: string, includeDisabled = false) {
  const params = new URLSearchParams();
  if (projectId) params.set("project_id", projectId);
  if (includeDisabled) params.set("include_disabled", "1");
  const query = params.size ? `?${params}` : "";
  return apiFetch<{ installations: ContainerInstallation[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/container-installations${query}`, { session });
}
/** Whether a bot's cloud computer is running an app, and the short-lived link that shows it. */
export function getAppPreview(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<{ running: boolean; url?: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/app-preview`, { session });
}
export interface ManagedRuntimeProfile {
  enabled: boolean; state: "checkpointed" | "active" | "empty"; image?: string;
  checkpoint_created_at?: number; can_restore: boolean;
}
export interface SidecarArtifactTransferReceipt {
  requestId: string;
  direction: "import" | "export";
  path: string;
  workspacePath?: string;
  expectedHash?: string | null;
  status: "dispatching" | "complete" | "conflicted" | "failed" | "indeterminate";
  updatedAt: string;
  result?: { request_id: string; direction: string; path: string; digest: string; bytes: number };
  errorCode?: string;
  currentHash?: string | null;
  publicationStatus?: "pending" | "published" | "conflicted";
}
export function getSidecarArtifactTransfers(spaceId: string, projectId: string, installationId: string, containerId: string, session: SessionCredentials, branch?: string) {
  const base = `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/runtime-installations/${encodeURIComponent(installationId)}/containers/${encodeURIComponent(containerId)}/artifact-transfers`;
  const suffix = branch ? `?branch=${encodeURIComponent(branch)}` : "";
  return apiFetch<{ transfers: SidecarArtifactTransferReceipt[] }>(base + suffix, { session, cache: "no-store" });
}
export function managedRuntimeProfilePath(spaceId: string, projectId: string, installationId: string, containerId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/runtime-installations/${encodeURIComponent(installationId)}/containers/${encodeURIComponent(containerId)}/profile`;
}
export function getManagedRuntimeProfile(spaceId: string, projectId: string, installationId: string, containerId: string, session: SessionCredentials, branch?: string) {
  const suffix = branch ? `?branch=${encodeURIComponent(branch)}` : "";
  return apiFetch<ManagedRuntimeProfile>(managedRuntimeProfilePath(spaceId, projectId, installationId, containerId) + suffix, { session, cache: "no-store" });
}
export function resetManagedRuntimeProfile(spaceId: string, projectId: string, installationId: string, containerId: string, session: SessionCredentials, branch?: string) {
  return apiFetch<{ reset: true }>(`${managedRuntimeProfilePath(spaceId, projectId, installationId, containerId)}/reset`, { method: "POST", session, body: JSON.stringify(branch ? { branch } : {}) });
}
export interface SidecarRuntimeExecutionProfile {
  maxExecutionSeconds: number;
  maximumSeconds: number;
  version: number;
  updatedBy?: string | null;
  updatedAt?: string | null;
  changed?: boolean;
}
export function sidecarRuntimeExecutionProfilePath(spaceId: string, projectId: string, installationId: string, containerId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/runtime-installations/${encodeURIComponent(installationId)}/containers/${encodeURIComponent(containerId)}/execution-profile`;
}
export function getSidecarRuntimeExecutionProfile(spaceId: string, projectId: string, installationId: string, containerId: string, session: SessionCredentials) {
  return apiFetch<SidecarRuntimeExecutionProfile>(sidecarRuntimeExecutionProfilePath(spaceId, projectId, installationId, containerId), { session, cache: "no-store" });
}
export function saveSidecarRuntimeExecutionProfile(spaceId: string, projectId: string, installationId: string, containerId: string, session: SessionCredentials,
  input: { max_execution_seconds: number; expected_version: number }) {
  return apiFetch<SidecarRuntimeExecutionProfile>(sidecarRuntimeExecutionProfilePath(spaceId, projectId, installationId, containerId), {
    method: "PUT", session, body: JSON.stringify(input),
  });
}
export interface ProjectMainRuntimeProfile {
  profile: "lite" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
  imageProfileId: string;
  source: "project" | "deployment_default";
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  allowedProfiles: Array<ProjectMainRuntimeProfile["profile"]>;
  runtimeEnabled: boolean;
  provider: "cloudflare";
  runtimeStatus?: {
    state: "registered" | "active" | "sleeping" | "recovery_required" | "erased" | "unknown";
    allocationGeneration: number;
    lastSeenAt: string | null;
    source: "control_plane_registry";
    liveHealthVerified: false;
    budgetReservation: {
      status: "held" | "expired" | "released" | "settled" | "missing";
      expiresAt: string | null;
    } | null;
  } | null;
  snapshotRetention: {
    state: "retained" | "reference_dropped" | "erasure_notified" | "ttl_elapsed_unverified";
    createdAt: string;
    expiresAt: string;
    erasureNotifiedAt: string | null;
    providerPurgeSupported: false;
  } | null;
  changed?: boolean;
}
export interface ModalSandboxOperationStatus {
  operationId: string;
  state: "pending" | "reserved" | "creating" | "running" | "stopping" | "stopped" | "unknown" | "failed";
  region: string;
  revision: number;
  reservedCredits: number;
  actualCredits: number | null;
  overrunCredits: number | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface ProjectComputeAdmission {
  execution_id: string;
  actor_id: string;
  status: "waiting_for_capacity" | "capacity_reserved";
  requested_at: number;
  expires_at: number;
  queue_position?: number;
}
export interface ExpiredProjectComputeAdmission {
  execution_id: string;
  actor_id: string;
  status: "admission_expired";
  requested_at: number;
  expired_at: number;
}
export interface RejectedProjectComputeAdmission {
  execution_id: string;
  actor_id: string;
  status: "capacity_queue_full";
  requested_at: number;
  expires_at: number;
  retry_from_caller: true;
}
export function projectComputeAdmissionsPath(spaceId: string, projectId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/runtime/compute-admissions`;
}
export function listProjectComputeAdmissions(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<{ admissions: ProjectComputeAdmission[]; expired: ExpiredProjectComputeAdmission[]; rejected: RejectedProjectComputeAdmission[] }>(projectComputeAdmissionsPath(spaceId, projectId), { session, cache: "no-store" });
}
export function cancelProjectComputeAdmission(spaceId: string, projectId: string, executionId: string, session: SessionCredentials) {
  return apiFetch<{ cancelled: boolean; execution_id?: string; already_finished?: boolean }>(projectComputeAdmissionsPath(spaceId, projectId), {
    method: "POST", session, cache: "no-store", body: JSON.stringify({ execution_id: executionId }),
  });
}
export function getModalSandboxOperationStatus(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<{ operations: ModalSandboxOperationStatus[]; source: "saved_operation_journal"; providerContacted: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/modal-operations`, { session, cache: "no-store" });
}
export interface ProjectRuntimeBudgetReservation {
  reservationId: string;
  runtimeKind: "project_main" | "project_sidecar";
  installationId?: string;
  status: "held" | "expired" | "released" | "settled" | "unknown";
  reservedCredits: number;
  chargedCredits: number | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}
export function listProjectRuntimeBudgetReservations(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<{ reservations: ProjectRuntimeBudgetReservation[]; source: "workflow_budget_reservations_and_usage_events";
    costUnit: "internal_credits"; providerInvoiceVerified: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/runtime-budget-reservations`, { session, cache: "no-store" });
}
export function projectMainRuntimeProfilePath(spaceId: string, projectId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/main-runtime-profile`;
}
export function getProjectMainRuntimeProfile(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<ProjectMainRuntimeProfile>(projectMainRuntimeProfilePath(spaceId, projectId), { session, cache: "no-store" });
}
export function saveProjectMainRuntimeProfile(spaceId: string, projectId: string, session: SessionCredentials, input: {
  profile: ProjectMainRuntimeProfile["profile"]; expected_version: number; image_profile_id?: string;
}) {
  return apiFetch<ProjectMainRuntimeProfile>(projectMainRuntimeProfilePath(spaceId, projectId), {
    method: "PUT", session, body: JSON.stringify(input),
  });
}
export interface ProjectMainPrivateState {
  paths: string[];
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  backups: Array<{ backupId: string; allocationGeneration: number; imageFingerprint: string; toolchainFingerprint: string;
    ciphertextBytes: number; fileCount: number; state: string; createdAt: string; expiresAt: string }>;
  backupAvailability: { enabled: true; retentionDays: number; quotaBytes: number } | { enabled: false; reason: string };
  runtimeEnabled: boolean;
  restoreBehavior: "add_missing_files_only";
  privatePath: ".naelao/private/";
  providerSnapshotPurgeSupported: false;
}
export function projectMainPrivateStatePath(spaceId: string, projectId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/main-runtime-private-state`;
}
export function getProjectMainPrivateState(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<ProjectMainPrivateState>(projectMainPrivateStatePath(spaceId, projectId), { session, cache: "no-store" });
}
export function saveProjectMainPrivateState(spaceId: string, projectId: string, session: SessionCredentials, input: {
  paths: string[]; expected_version: number;
}) {
  return apiFetch<{ paths: string[]; version: number; changed: boolean }>(projectMainPrivateStatePath(spaceId, projectId), {
    method: "PUT", session, body: JSON.stringify({ paths: input.paths, expected_version: input.expected_version }),
  });
}
export function captureProjectMainPrivateState(spaceId: string, projectId: string, session: SessionCredentials, input: {
  request_id: string; expected_version: number;
}) {
  return apiFetch<{ backup: ProjectMainPrivateState["backups"][number] & { requestId: string }; encrypted: boolean }>(
    `${projectMainPrivateStatePath(spaceId, projectId)}/backups`, {
      method: "POST", session, body: JSON.stringify({ request_id: input.request_id, expected_version: input.expected_version }),
    });
}
export function restoreProjectMainPrivateState(spaceId: string, projectId: string, backupId: string, session: SessionCredentials) {
  return apiFetch<{ backupId: string; restoredPaths: string[]; preservedPaths: string[]; encrypted: boolean }>(
    `${projectMainPrivateStatePath(spaceId, projectId)}/backups/${encodeURIComponent(backupId)}/restore`, { method: "POST", session });
}
export interface ProjectMainRestartRecipe {
  id: string;
  label: string;
  workingDirectory: string;
  argv: string[];
  manualVerification: string;
}
export interface ProjectMainRestartRecipeSet {
  recipes: ProjectMainRestartRecipe[];
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  executionSupported: false;
  runtimeEnabled?: boolean;
  changed?: boolean;
}
export function projectMainRestartRecipesPath(spaceId: string, projectId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/main-runtime-restart-recipes`;
}
export function getProjectMainRestartRecipes(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<ProjectMainRestartRecipeSet>(projectMainRestartRecipesPath(spaceId, projectId), { session, cache: "no-store" });
}
export function saveProjectMainRestartRecipes(spaceId: string, projectId: string, session: SessionCredentials, input: {
  recipes: ProjectMainRestartRecipe[]; expected_version: number;
}) {
  return apiFetch<ProjectMainRestartRecipeSet>(projectMainRestartRecipesPath(spaceId, projectId), {
    method: "PUT", session, body: JSON.stringify(input),
  });
}
export interface WorkspaceRetentionPolicy {
  version: 1;
  stagingRetentionDays: number;
  legalHold: { expiresAt?: string; reason: string; actorId: string; createdAt: string } | null;
  updatedAt: string | null;
  updatedBy: string | null;
}
export function workspaceRetentionPath(spaceId: string, projectId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/workspace-retention`;
}
export async function getWorkspaceRetentionPolicy(spaceId: string, projectId: string, session: SessionCredentials) {
  const response = await apiFetch<{ policy: WorkspaceRetentionPolicy }>(workspaceRetentionPath(spaceId, projectId), { session, cache: "no-store" });
  return response.policy;
}
export async function saveWorkspaceRetentionPolicy(spaceId: string, projectId: string, session: SessionCredentials, input: {
  stagingRetentionDays: number; legalHold: boolean; legalHoldExpiresAt?: string; reason: string;
}) {
  const response = await apiFetch<{ policy: WorkspaceRetentionPolicy }>(workspaceRetentionPath(spaceId, projectId), {
    method: "POST", session, body: JSON.stringify(input),
  });
  return response.policy;
}
export function setProjectExtensionEnabled(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials, enabled: boolean) {
  return apiFetch<{ instance_id: string; status: "active" | "disabled" }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(instanceId)}/lifecycle`, { method: "PATCH", session, body: JSON.stringify({ action: enabled ? "enable" : "disable" }) });
}
export interface ProjectExtensionResourceRequirement {
  id: string; kind: "structured_data" | "objects" | "jobs" | "knowledge" | "shared_records"; apiVersion?: string; scope: string;
  binding?: { gadgetId: string; tables: string[] } | { workflowIds: string[] } | { publicationIds: string[] } | { from: string; gadgetId: string; typeId: string; table: string; fields: string[] };
  operations: Array<{ id: string; input?: unknown; output?: unknown; idempotency?: string; meteringUnit?: string }>;
}
/** Requirements with an owner grant-review flow. A declaration alone never enables a host adapter. */
export function hasReviewableProjectExtensionResources(requirements: ProjectExtensionResourceRequirement[] | undefined): boolean {
  return (requirements ?? []).some(requirement => requirement.kind === "structured_data" || requirement.kind === "objects" || requirement.kind === "jobs" || requirement.kind === "knowledge" || requirement.kind === "shared_records");
}
export function projectExtensionSetupStatusLabel(status: string, requirements: ProjectExtensionResourceRequirement[] | undefined) {
  if (status === "active") return "enabled" as const;
  if (status === "staging") return hasReviewableProjectExtensionResources(requirements) ? "resource approval required" as const : "setup incomplete" as const;
  return "paused" as const;
}
export interface ProjectExtensionResourceGrant {
  requirement_id: string; manifest_sha256: string; resource_sha256: string; installation_generation: number;
  shared_provider_instance_id?: string | null; shared_provider_generation?: number | null;
  operations: string[]; tables: string[]; status: "approved" | "revoked"; revision: number;
  installed_by?: string; approved_by?: string; approved_at?: string; updated_by?: string; updated_at?: string;
  revoked_by?: string | null; revoked_at?: string | null;
}
export interface ProjectExtensionResourceGrantSnapshot {
  installation: { instance_id: string; extension_id: string; tenant_id: string; space_id: string; project_id: string;
    scope: "PROJECT_BOUND"; status: string; generation: number; installed_by: string; manifest_sha256: string; release_version: string };
  requirements: Array<{ requirement_id: string; kind: "structured_data" | "objects" | "jobs" | "knowledge" | "shared_records"; scope: string; gadget_id: string | null;
    requested_tables: string[]; requested_workflows: string[]; requested_publications?: string[];
    shared_record?: { from: string; gadget_id: string; type_id: string; table: string; fields: string[] } | null;
    shared_record_candidates?: Array<{ instanceId: string; generation: number; instanceKey: string | null }>;
    requested_operations: Array<{ id: string; input: unknown; output: unknown; idempotency: string; metering_unit: string }> }>;
  budget: { max_run_credits: number; monthly_credits: number; revision: number; installation_generation: number;
    approved_by: string; approved_at: string; updated_by: string; updated_at: string } | null;
  grants: ProjectExtensionResourceGrant[];
  object_usage: { object_count: number; bytes: number };
}
export type ProjectExtensionCapStatus = "ok" | "warning" | "reached" | null;
export function projectExtensionCapStatusLabel(status: ProjectExtensionCapStatus | undefined) {
  if (status === "reached") return "monthly cap reached; new work is refused until the window or cap changes";
  if (status === "warning") return "at least 80% of the monthly cap is used";
  if (status === "ok") return "within the monthly cap";
  return "no monthly cap approved";
}
export interface ProjectExtensionResourceUsageSnapshot {
  installation_id: string; generation: number;
  estimated_unit_credits: { estimate_only: true; credits: number; price_version: string;
    breakdown: { invocations: number; job_units: number; bytes: number } };
  cap_status: ProjectExtensionCapStatus;
  credit_usage: { window_start: string; unit: "internal_credits"; settled_credits: number; held_credits: number;
    monthly_cap: number | null; remaining_credits: number | null; budget_revision: number | null };
  resource_units: { window_start: string; invocations: number; job_units: number; request_response_bytes: number };
  dependency_inventory: { declared: Array<{ extensionId: string; version: string; manifestSha256: string }>; resolved: boolean;
    active: Array<{ extensionId: string; version: string; manifestSha256: string }> };
  provider_dependencies: { declared: Array<{ connection_id: string; provider: string; purpose: string; required: boolean }>;
    configured: Array<{ connection_id: string; provider: string; status: "active" | "expired" | "revoked" | "error";
      connected_at: string; last_verified_at: string | null }> };
  provider_cleanup: Array<{ provider: string; operation: "setup" | "cleanup"; status: "pending" | "complete" | "not_supported";
    attempts: number; last_attempt_at: string | null; updated_at: string }>;
  operations: Array<{ lease_id: string; requirement_id: string; operation_id: string; table_name: string; grant_revision: number;
    status: string; created_at: string; updated_at: string }>;
  receipts: Array<{ job_id: string; requirement_id: string; status: string; dispatch_attempts: number; payload_bytes: number;
    deadline_at: number; created_at: number; updated_at: number; started_at: number | null; completed_at: number | null }>;
}
export function projectExtensionResourceGrantsPath(spaceId: string, projectId: string, instanceId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(instanceId)}/resource-grants`;
}
export function getProjectExtensionResourceGrants(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials) {
  return apiFetch<ProjectExtensionResourceGrantSnapshot>(projectExtensionResourceGrantsPath(spaceId, projectId, instanceId), { session, cache: "no-store" });
}
export function getProjectExtensionResourceUsage(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials) {
  return apiFetch<ProjectExtensionResourceUsageSnapshot>(`${projectExtensionResourceGrantsPath(spaceId, projectId, instanceId)}/usage`, { session, cache: "no-store" });
}
export function approveProjectExtensionResourceGrant(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials,
  input: { requirement_id: string; expected_revision: number; operations: string[]; tables: string[]; source_installation_id?: string }) {
  return apiFetch<ProjectExtensionResourceGrant>(projectExtensionResourceGrantsPath(spaceId, projectId, instanceId),
    { method: "PUT", session, body: JSON.stringify(input) });
}
export function revokeProjectExtensionResourceGrant(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials,
  input: { requirement_id: string; expected_revision: number }) {
  return apiFetch<ProjectExtensionResourceGrant>(projectExtensionResourceGrantsPath(spaceId, projectId, instanceId),
    { method: "DELETE", session, body: JSON.stringify(input) });
}
export function setProjectExtensionResourceBudget(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials,
  input: { expected_revision: number; max_run_credits: number; monthly_credits: number }) {
  return apiFetch<{ instance_id: string; installation_generation: number; max_run_credits: number; monthly_credits: number;
    revision: number; approved_by: string; replayed: boolean }>(`${projectExtensionResourceGrantsPath(spaceId, projectId, instanceId)}/budget`,
    { method: "PUT", session, body: JSON.stringify(input) });
}
export async function installRuntime(spaceId: string, session: SessionCredentials, imageId: string, options: {
  scope?: "SPACE_SHARED" | "SPACE_ASSISTANT" | "PROJECT_SHARED"; projectId?: string; promoteExisting?: boolean; acknowledgePromotion?: boolean; acknowledgeIsolation?: boolean;
} = {}) {
  return apiFetch<{ installed?: boolean; manifest?: unknown; installedAt?: string; installationId?: string; status?: "promotion_confirmation_required" | "already_available_space_shared" | "already_available_assistant"; existing_project_ids?: string[]; warning?: string; scope?: string }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/runtime-installations`,
    { method: "POST", body: JSON.stringify({ image_id: imageId, scope: options.scope ?? "SPACE_SHARED", ...(options.projectId ? { project_id: options.projectId } : {}),
      ...(options.promoteExisting ? { promote_existing: true, acknowledge_promotion: options.acknowledgePromotion === true } : {}),
      ...(options.acknowledgeIsolation ? { acknowledge_isolation: true } : {}), acknowledge_permissions: true }), session });
}
export async function createCrossSpaceGrant(spaceId: string, session: SessionCredentials, input: { grantee_space_id: string; resource_id: string; expires_at: string; permissions?: Array<"read" | "invoke"> }) {
  return apiFetch<{ id: string; capability_token: string; resource_id: string; permissions: string[] }>(`/v1/spaces/${spaceId}/cross-space-grants`, { method: "POST", body: JSON.stringify({ ...input, target_space_id: spaceId }), session });
}
export async function listCrossSpaceGrants(spaceId: string, session: SessionCredentials) {
  const result = await apiFetch<{ data: CrossSpaceGrant[] }>(`/v1/spaces/${spaceId}/cross-space-grants`, { session }); return result.data;
}
export async function revokeCrossSpaceGrant(spaceId: string, grantId: string, session: SessionCredentials) {
  return apiFetch(`/v1/spaces/${spaceId}/cross-space-grants/${encodeURIComponent(grantId)}`, { method: "DELETE", session });
}

export interface SharedFilesystemGrant { path: string; access: "READ" | "READ_WRITE" }
export interface SpaceSharedExtensionApp { extension_id: string; installation_id: string; instance_key: string; app_id: string; name: string; runtime_primitive?: "gadget" | "canvas";
  business_action_apps?: string[]; dependency_pins?: Array<{ extensionId: string; version: string; manifestSha256: string }>; installed_at: string; scope: "SPACE_SHARED";
  status: "active" | "disabled"; release_version?: string | null; publisher_trusted?: boolean; publisher_revoked_at?: string | null; capabilities: string[];
  settings_schema?: import("@naelao/agent-sdk").ExtensionSettingsSchema; requested_shared_filesystem: SharedFilesystemGrant[]; approved_shared_filesystem: SharedFilesystemGrant[] }
export interface SpaceSharedExtensionCatalogEntry { id: string; name: string; version?: string; publisher_id?: string; requested_shared_filesystem: SharedFilesystemGrant[];
  dependencies?: Array<{ extensionId: string; version: string; manifestSha256: string }> }
export interface SpaceSharedExtensionUpdateReview {
  installation_id: string; extension_id: string; space_id: string; scope: "SPACE_SHARED";
  current: { version: string; publisher_id: string | null; publisher_key_id: string | null; manifest_sha256: string; artifact_sha256: string };
  candidate: { version: string; publisher_id: string; publisher_key_id: string; manifest_sha256: string;
    artifact_sha256: string; signature_verified: true };
  permissions: { current: string[]; candidate: string[]; added: string[]; removed: string[] };
  capabilities: { current: string[]; candidate: string[]; added: string[]; removed: string[] };
  dependencies: { package: { current: string[]; candidate: string[];
    current_pins: Array<{ extensionId: string; version: string; manifestSha256: string }>;
    candidate_pins: Array<{ extensionId: string; version: string; manifestSha256: string }>; status: string };
    provider_connections: { current: Array<{ id: string; provider: string; purpose: string; required: boolean }>;
      candidate: Array<{ id: string; provider: string; purpose: string; required: boolean }>; added: string[]; removed: string[]; changed: string[] } };
  schema_changes: { added: string[]; removed: string[]; changed: string[] };
  gadget_migrations: Array<{ gadget_id: string; migrations: Array<{ version: number; description: string; up: string }> }>;
  schema_migrations_retained: Array<{ gadget_id: string; migrations: Array<{ version: number; description: string }> }>;
  shared_filesystem: { current: SharedFilesystemGrant[]; candidate: SharedFilesystemGrant[]; added: string[]; removed: string[]; changed: string[] };
  authority_expansion: { permissions: string[]; capabilities: string[] };
  authority_expansion_supported: boolean;
  dependency_expansion: Array<{ extensionId: string; version: string; manifestSha256: string }>;
  price_terms: { current: null; candidate: null; status: string };
  dependency_resolution: { current: { resolved: true; dependencies: Array<{ extensionId: string; version: string; manifestSha256: string }> } | { resolved: false; error: string };
    candidate: { resolved: true; dependencies: Array<{ extensionId: string; version: string; manifestSha256: string }> } | { resolved: false; error: string } };
  review: { authority_expanded: boolean; authority_expansion_supported: boolean; publisher_changed: boolean; explicit_owner_approval_required: boolean; mutates_installation: false;
    apply_supported: boolean; apply_block_reason: string | null; active_work_count: number; runtime_work_drained: boolean };
  update_review_token?: string; update_review_expires_at?: number;
}
export interface SpaceSharedExtensionUpdateReceipt {
  request_id: string; installation_id: string; extension_id: string; from_version: string; to_version: string;
  source_manifest_sha256: string; candidate_manifest_sha256: string; source_artifact_sha256: string; artifact_sha256: string;
  publisher_key_id: string; actor_id: string; authority_expansion: { permissions: string[]; capabilities: string[] };
  dependency_expansion: Array<{ extensionId: string; version: string; manifestSha256: string }>;
  dependency_closure: Array<{ extensionId: string; version: string; manifestSha256: string }>;
  schema_migrations_retained: Array<{ id: string; source: "bundle"; migrations: Array<{ version: number; description: string }> }>;
  created_at: string;
}
export interface SpaceSharedExtensionInstallReviewPackage {
  extension_id: string; version: string; manifest_sha256: string; publisher_id: string; publisher_key_id: string;
  permissions: string[]; capabilities: string[]; shared_filesystem: SharedFilesystemGrant[];
  business_actions?: Array<{ gadget_id: string; action: ExtensionBusinessAction }>;
  connections: Array<{ id: string; provider: string; purpose: string; required: boolean }>;
  dependencies: Array<{ extensionId: string; version: string; manifestSha256: string }>;
  is_requested: boolean; installed_state: "installed_exact" | "installed_disabled" | "install_required" | "pin_conflict";
  installable: boolean; publisher_signature_verified: true;
}
export interface SpaceSharedExtensionInstallReview {
  extension_id: string; version: string; space_id: string;
  requested_package: SpaceSharedExtensionInstallReviewPackage;
  dependency_packages: SpaceSharedExtensionInstallReviewPackage[];
  unavailable_dependencies: Array<{ extension_id: string; version: string; manifest_sha256: string; error: string }>;
  dependency_resolution: { resolved: true; dependencies: Array<{ extensionId: string; version: string; manifestSha256: string }> }
    | { resolved: false; error: string };
  ready_to_install: boolean; review_token?: string; review_expires_at?: number; mutates_installation: false;
}
export interface SpaceSharedExtensionImportReview {
  source_space_id: string; destination_space_id: string; extension_id: string; version: string; expires_at: number; review_token: string;
  expected_manifest_sha256?: string;
  packages: Array<{ extension_id: string; version: string; manifest_sha256: string; artifact_sha256: string;
    publisher_id: string; publisher_key_id: string; publisher_signature_verified: true }>;
  mutates_storage: false;
}
export function listSpaceSharedExtensionApps(spaceId: string, session: SessionCredentials) {
  return apiFetch<{ apps: SpaceSharedExtensionApp[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-apps`, { session, cache: "no-store" });
}
export function listSpaceSharedExtensionCatalog(spaceId: string, session: SessionCredentials) {
  return apiFetch<{ extensions: SpaceSharedExtensionCatalogEntry[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-catalog`, { session, cache: "no-store" });
}
export async function listSpaceSharedExtensionReleases(spaceId: string, installationId: string, session: SessionCredentials): Promise<ExtensionRelease[]> {
  const result = await apiFetch<{ releases: ExtensionRelease[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-installations/${encodeURIComponent(installationId)}/releases`,
    { session, cache: "no-store" });
  return result.releases;
}
export function previewSpaceSharedExtensionUpdate(spaceId: string, installationId: string, session: SessionCredentials,
  expectedCurrentVersion: string, candidateVersion: string) {
  return apiFetch<SpaceSharedExtensionUpdateReview>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-installations/${encodeURIComponent(installationId)}/update-review`, {
    method: "POST", session, body: JSON.stringify({ expected_current_version: expectedCurrentVersion, candidate_version: candidateVersion }),
  });
}
export function applySpaceSharedExtensionUpdate(spaceId: string, installationId: string, session: SessionCredentials, reviewToken: string,
  confirmAuthorityExpansion: boolean, confirmSchemaMigrationsRetained: boolean, confirmDependencyExpansion: boolean) {
  return apiFetch<{ updated: true; replayed: boolean; receipt: SpaceSharedExtensionUpdateReceipt }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-installations/${encodeURIComponent(installationId)}/update`, {
      method: "POST", session, body: JSON.stringify({ review_token: reviewToken, confirm_authority_expansion: confirmAuthorityExpansion,
        confirm_schema_migrations_retained: confirmSchemaMigrationsRetained, confirm_dependency_expansion: confirmDependencyExpansion }),
    });
}
/** Owner/admin history. A caller who may not read it (or a Space where it is not offered) sees an empty history, not an error. */
export async function listSpaceSharedExtensionUpdateReceipts(spaceId: string, session: SessionCredentials): Promise<{ receipts: SpaceSharedExtensionUpdateReceipt[] }> {
  try {
    return await apiFetch<{ receipts: SpaceSharedExtensionUpdateReceipt[] }>(
      `/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-update-receipts`, { session, cache: "no-store" });
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return { receipts: [] };
    throw error;
  }
}
export function previewSpaceSharedExtensionInstall(spaceId: string, extensionId: string, session: SessionCredentials, version: string,
  approvedSharedFilesystem: SharedFilesystemGrant[] = [], instanceKey = "default") {
  return apiFetch<SpaceSharedExtensionInstallReview>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extensions/${encodeURIComponent(extensionId)}/install-review`, {
    method: "POST", session, body: JSON.stringify({ version, approved_shared_filesystem: approvedSharedFilesystem, instance_key: instanceKey }),
  });
}
export function installSpaceSharedExtension(spaceId: string, extensionId: string, session: SessionCredentials, approvedSharedFilesystem: SharedFilesystemGrant[] = [], version?: string, reviewToken?: string) {
  return apiFetch<{ extension_id: string; installation_id: string; dependency_installations: Array<{ extensionId: string; version: string; installationId: string }>; scope: "SPACE_SHARED" }>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extensions/${encodeURIComponent(extensionId)}/install`, { method: "POST", session, body: JSON.stringify({ approved_shared_filesystem: approvedSharedFilesystem, ...(version ? { version } : {}), ...(reviewToken ? { dependency_review_token: reviewToken } : {}) }) });
}
export function previewSpaceSharedExtensionImport(destinationSpaceId: string, sourceSpaceId: string, extensionId: string,
  version: string, session: SessionCredentials, expectedManifestSha256?: string) {
  return apiFetch<SpaceSharedExtensionImportReview>(`/v1/spaces/${encodeURIComponent(destinationSpaceId)}/shared-extension-imports/review`, {
    method: "POST", session, body: JSON.stringify({ source_space_id: sourceSpaceId, extension_id: extensionId, version,
      ...(expectedManifestSha256 ? { expected_manifest_sha256: expectedManifestSha256 } : {}) }),
  });
}
export function importSpaceSharedExtension(destinationSpaceId: string, review: SpaceSharedExtensionImportReview, session: SessionCredentials) {
  return apiFetch<{ imported: true; source_space_id: string; destination_space_id: string; root_extension_id: string; root_version: string;
    completed_packages: Array<{ extension_id: string; version: string; copied_artifacts: number; reused_artifacts: number; metadata_imported: boolean }>;
    next_action: "review_and_install_in_destination" }>(`/v1/spaces/${encodeURIComponent(destinationSpaceId)}/shared-extension-imports`, {
    method: "POST", session, body: JSON.stringify({ source_space_id: review.source_space_id, extension_id: review.extension_id,
      version: review.version, review_token: review.review_token,
      ...(review.expected_manifest_sha256 ? { expected_manifest_sha256: review.expected_manifest_sha256 } : {}) }),
  });
}
export function updateSpaceSharedExtensionFilesystemGrants(spaceId: string, installationId: string, session: SessionCredentials, grants: SharedFilesystemGrant[]) {
  return apiFetch<{ instance_id: string; approved_shared_filesystem: SharedFilesystemGrant[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-installations/${encodeURIComponent(installationId)}/filesystem-grants`, { method: "PATCH", session, body: JSON.stringify({ grants }) });
}
export function removeSpaceSharedExtension(spaceId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<{ removed: true; instance_id: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-installations/${encodeURIComponent(installationId)}`, { method: "DELETE", session });
}
export function setSpaceSharedExtensionEnabled(spaceId: string, installationId: string, session: SessionCredentials, enabled: boolean) {
  return apiFetch<{ instance_id: string; status: "active" | "disabled"; drained?: boolean; active_work_count?: number }>(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-extension-installations/${encodeURIComponent(installationId)}/lifecycle`, { method: "PATCH", session, body: JSON.stringify({ action: enabled ? "enable" : "disable", drain_timeout_ms: enabled ? 0 : 5_000 }) });
}
export type SpaceExtensionHostCapability = "blueprint.dependencies" | "blueprint.export" | "blueprint.status" | "marketplace.graduate" | "blackboard.read" | "blackboard.policy" | "blackboard.sharing";
export function callSpaceSharedExtensionOperation(spaceId: string, session: SessionCredentials, capability: SpaceExtensionHostCapability, input: unknown) {
  if (capability === "blueprint.dependencies") return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/template-extension-candidates`, { session, cache: "no-store" });
  if (capability === "blackboard.sharing") {
    const value = input && typeof input === "object" ? input as { projectId?: unknown; peers?: unknown; dailyLimit?: unknown } : {};
    if (typeof value.projectId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.projectId) || !Array.isArray(value.peers) || value.peers.length > 30 || value.peers.some(peer => typeof peer !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(peer)) || !Number.isSafeInteger(value.dailyLimit) || Number(value.dailyLimit)<0 || Number(value.dailyLimit)>50) throw new Error("Invalid sharing policy");
    return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blackboard/sharing/${encodeURIComponent(value.projectId)}`, { method:"PUT",session,body:JSON.stringify({peers:value.peers,daily_limit:value.dailyLimit}) });
  }
  if (capability === "blackboard.policy") {
    const value = input && typeof input === "object" ? input as { projectId?: unknown; wakeEnabled?: unknown } : {};
    if (typeof value.projectId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.projectId) || typeof value.wakeEnabled !== "boolean") throw new Error("Invalid blackboard policy");
    return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blackboard/policy/${encodeURIComponent(value.projectId)}`, { method: "PUT", session, body: JSON.stringify({ wake_enabled: value.wakeEnabled }) });
  }
  if (capability === "blackboard.read") {
    const value = input && typeof input === "object" ? input as { view?: unknown; projectId?: unknown; after?: unknown } : {};
    if (value.view === "cards") {
      if (value.after !== undefined && (typeof value.after !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.after))) throw new Error("Invalid cursor");
      return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blackboard/cards${value.after ? `?after=${encodeURIComponent(value.after as string)}` : ""}`, { session, cache: "no-store" });
    }
    if ((value.view !== "requests" && value.view !== "events" && value.view !== "policy" && value.view !== "sharing") || typeof value.projectId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.projectId)) throw new Error("Invalid blackboard view");
    return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blackboard/${value.view}/${encodeURIComponent(value.projectId)}`, { session, cache: "no-store" });
  }
  if (capability === "blueprint.export") return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/export-template`, { method: "POST", session, body: JSON.stringify(input) });
  if (capability === "blueprint.status") {
    const value = input && typeof input === "object" ? input as { jobId?: unknown; requestId?: unknown } : {};
    if (typeof value.jobId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.jobId))
      return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/export-template/${encodeURIComponent(value.jobId)}`, { session, cache: "no-store" });
    if (typeof value.requestId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId))
      return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/export-template?request_id=${encodeURIComponent(value.requestId)}`, { session, cache: "no-store" });
    throw new Error("A valid conformance job or export request id is required");
  }
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/graduate`, { method: "POST", session, body: JSON.stringify(input) });
}
export function callSpaceSharedExtensionApi(spaceId: string, appId: string, session: SessionCredentials, request: { method: "GET" | "POST" | "DELETE" | "PATCH"; path: "/api/data" | "/api/storage" | "/api/settings" | "/api/assistant-voice" | "/api/template-setup" | "/api/phone-dashboard" | "/api/phone-simulate" | "/mcp"; query?: Record<string, string>; body?: unknown }) {
  const query = new URLSearchParams(request.query ?? {});
  return apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}${request.path}${query.size ? `?${query}` : ""}`, {
    method: request.method, session, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}), cache: "no-store",
  });
}
export interface PublicDynamicPageDraft { slug: string; html: string; actions: Record<string, { key: string; fields: string[] }> }
export interface PublicDynamicPageReview { review_id: string; artifact_sha256: string; expires_at: number; draft: PublicDynamicPageDraft }
export interface PublicDynamicPageList { pages: Array<{ slug: string; artifact_sha256: string; published_at: string; status: "published" | "integrity_error" | "removed" }>; truncated: boolean }
export function listSpaceSharedDynamicPages(spaceId: string, appId: string, session: SessionCredentials) {
  return apiFetch<PublicDynamicPageList>(`/v1/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}/pages`, {
    session, cache: "no-store",
  });
}
export function reviewSpaceSharedDynamicPage(spaceId: string, appId: string, session: SessionCredentials, draft: PublicDynamicPageDraft) {
  return apiFetch<PublicDynamicPageReview>(`/v1/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}/pages`, {
    method: "POST", session, cache: "no-store", body: JSON.stringify(draft),
  });
}
export function publishReviewedSpaceSharedDynamicPage(spaceId: string, appId: string, session: SessionCredentials,
  reviewId: string, draft: PublicDynamicPageDraft) {
  return apiFetch<{ published: boolean; slug: string; artifact_sha256: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}/pages/publish`, {
    method: "POST", session, cache: "no-store", body: JSON.stringify({ review_id: reviewId, draft }),
  });
}
export function unpublishSpaceSharedDynamicPage(spaceId: string, appId: string, session: SessionCredentials, slug: string) {
  return apiFetch<{ unpublished: boolean; removed: boolean; slug: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}/pages/${encodeURIComponent(slug)}`, {
    method: "DELETE", session, cache: "no-store",
  });
}
export function callProjectExtensionStorageUsage(spaceId: string, projectId: string, appId: string, installationId: string, session: SessionCredentials) {
  const path = "/v1/spaces/" + encodeURIComponent(spaceId) + "/projects/" + encodeURIComponent(projectId)
    + "/apps/" + encodeURIComponent(appId) + "/api/storage?installation_id=" + encodeURIComponent(installationId);
  return apiFetch<unknown>(path, { session, cache: "no-store" });
}
export function callSpaceSharedExtensionBusinessAction(spaceId: string, appId: string, session: SessionCredentials,
  request: { actionId?: string; input?: unknown }) {
  const actionPath = request.actionId ? `/${encodeURIComponent(request.actionId)}` : "";
  return apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}/business-actions${actionPath}`, {
    method: request.actionId ? "POST" : "GET", session, cache: "no-store",
    ...(request.actionId && request.input !== undefined ? { body: JSON.stringify(request.input) } : {}),
  });
}
export function callProjectExtensionBusinessAction(spaceId: string, projectId: string, appId: string, session: SessionCredentials,
  request: { actionId?: string; input?: unknown }) {
  const actionPath = request.actionId ? `/${encodeURIComponent(request.actionId)}` : "";
  return apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(appId)}/business-actions${actionPath}`, {
    method: request.actionId ? "POST" : "GET", session, cache: "no-store",
    ...(request.actionId && request.input !== undefined ? { body: JSON.stringify(request.input) } : {}),
  });
}
export function callProjectExtensionSettings(spaceId: string, projectId: string, installationId: string, session: SessionCredentials,
  request: { method: "GET" | "PATCH"; body?: unknown }) {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/settings`, {
    method: request.method, session, cache: "no-store", ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
  });
}
export interface ProjectExtensionAgentMaintenanceGrant {
  agent_id: string;
  permission: "settings.propose";
  revision: number;
  granted_by: string;
  granted_at: string;
  updated_by: string;
  updated_at: string;
}
export interface ProjectExtensionAgentMaintenanceResponse {
  permission: "settings.propose";
  eligible_agents: Array<{ id: string; name: string }>;
  grants: ProjectExtensionAgentMaintenanceGrant[];
}
export function getProjectExtensionAgentMaintenance(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<ProjectExtensionAgentMaintenanceResponse>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/agent-maintenance-grants`, {
    session, cache: "no-store",
  });
}
export function grantProjectExtensionAgentMaintenance(spaceId: string, projectId: string, installationId: string, session: SessionCredentials,
  request: { agentId: string; expectedRevision: number }) {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/agent-maintenance-grants`, {
    method: "PUT", session, body: JSON.stringify({ agent_id: request.agentId, permission: "settings.propose", expected_revision: request.expectedRevision }),
  });
}
export function revokeProjectExtensionAgentMaintenance(spaceId: string, projectId: string, installationId: string, session: SessionCredentials,
  request: { agentId: string; expectedRevision: number }) {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/agent-maintenance-grants`, {
    method: "DELETE", session, body: JSON.stringify({ agent_id: request.agentId, permission: "settings.propose", expected_revision: request.expectedRevision }),
  });
}
export interface ExtensionSettingsAuditEvent {
  event_id: string;
  extension_id: string;
  scope: "PROJECT_BOUND" | "PROJECT_SHARED" | "PROJECT_USER" | "SPACE_SHARED";
  actor_id: string;
  actor_role: string;
  actor_agent_id?: string | null;
  delegated_by?: string | null;
  prior_revision: number;
  new_revision: number;
  schema_version: number;
  changed_field_ids: string[];
  created_at: string;
}
export interface ExtensionSettingsAuditResponse { events: ExtensionSettingsAuditEvent[]; truncated: boolean }
export function callSpaceExtensionSettingsAudit(spaceId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<ExtensionSettingsAuditResponse>(`/v1/spaces/${encodeURIComponent(spaceId)}/extension-installations/${encodeURIComponent(installationId)}/settings-audit`,
    { session, cache: "no-store" });
}
export function callProjectExtensionSettingsAudit(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<ExtensionSettingsAuditResponse>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/settings-audit`,
    { session, cache: "no-store" });
}

export function callProjectExtensionCanvasGadgetRead(spaceId: string, projectId: string, installationId: string, canvasId: string, gadgetId: string, session: SessionCredentials, request: { operation: "list" | "get"; table: string; id?: string; limit?: number; newestFirst?: boolean }) {
  const query = new URLSearchParams({ operation: request.operation, table: request.table });
  if (request.id !== undefined) query.set("id", request.id);
  if (request.limit !== undefined) query.set("limit", String(request.limit));
  if (request.newestFirst) query.set("newest_first", "true");
  return apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/canvases/${encodeURIComponent(canvasId)}/gadgets/${encodeURIComponent(gadgetId)}/records?${query}`, { session, cache: "no-store" });
}

export function callProjectExtensionCanvasGadgetSave(spaceId: string, projectId: string, installationId: string, canvasId: string, gadgetId: string, session: SessionCredentials, body: { operation: "insert" | "update" | "delete"; table: string; id?: string | number; record?: Record<string, unknown> }) {
  return apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/canvases/${encodeURIComponent(canvasId)}/gadgets/${encodeURIComponent(gadgetId)}/records`, { method: "POST", session, body: JSON.stringify(body) });
}

export interface ExtensionDraft { draft_id: string; sha256: string; extension_id: string; name: string; created_at: string;
  access: Array<{ kind: "screens" | "tables" | "screen_saves" | "stock_changes" | "workflow_tools" | "timer" | "channels" | "chat_saves" | "apps" | "events" | "public_forms" | "member_site" | "member_pages" | "shared_reads"; values: string[] }>;
  /** Accounts to pick before adding, when it reads connected apps. */
  apps?: Array<{ id: string; app: string; purpose: string; required: boolean; options: Array<{ id: string; label: string }> }> }
const draftsPath = (spaceId: string, projectId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-drafts`;
/** Add-ons a bot wrote for this project that nobody has added yet. Empty where the host has the feature off. */
export function listExtensionDrafts(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<{ drafts: ExtensionDraft[]; built_in?: string[] }>(draftsPath(spaceId, projectId), { session, cache: "no-store" });
}
/** Readies an add-on Naelao built. It still waits in the list for the person to look and add it. */
export function draftBuiltInExtension(spaceId: string, projectId: string, name: string, session: SessionCredentials) {
  return apiFetch<unknown>(`${draftsPath(spaceId, projectId)}/built-in/${name}`, { method: "POST", session, body: "{}" });
}
export function installExtensionDraft(spaceId: string, projectId: string, draft: ExtensionDraft, session: SessionCredentials, apps: Record<string, string> = {}) {
  return apiFetch<unknown>(`${draftsPath(spaceId, projectId)}/${draft.draft_id}/install`, { method: "POST", session, body: JSON.stringify({ sha256: draft.sha256, apps }) });
}
export function discardExtensionDraft(spaceId: string, projectId: string, draftId: string, session: SessionCredentials) {
  return apiFetch<unknown>(`${draftsPath(spaceId, projectId)}/${draftId}`, { method: "DELETE", session, body: "{}" });
}

export interface PublicForm { gadget_id: string; form_id: string; title: string; intro: string | null;
  fields: Array<{ label: string; type: string; required: boolean }>; url: string | null; changed: boolean }
const formsPath = (spaceId: string, projectId: string, installationId: string) =>
  `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/forms`;
export function listPublicForms(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<{ forms: PublicForm[]; ready: boolean }>(formsPath(spaceId, projectId, installationId), { session, cache: "no-store" });
}
export function publishPublicForm(spaceId: string, projectId: string, installationId: string, form: PublicForm, session: SessionCredentials) {
  return apiFetch<{ url: string }>(`${formsPath(spaceId, projectId, installationId)}/${form.gadget_id}/${form.form_id}`, { method: "POST", session, body: "{}" });
}
export function removePublicForm(spaceId: string, projectId: string, installationId: string, form: PublicForm, session: SessionCredentials) {
  return apiFetch<unknown>(`${formsPath(spaceId, projectId, installationId)}/${form.gadget_id}/${form.form_id}`, { method: "DELETE", session, body: "{}" });
}

export type ChangeStatus = "waiting" | "done" | "failed" | "declined" | "expired" | "unknown";
export interface ExtensionChanges { actions: Array<{ entry_id: string; app: string; purpose: string; action: string; per_day: number }>;
  recent: Array<{ request_id: string; action: string; summary: string; status: ChangeStatus; created_at: string }> }
const changesPath = (spaceId: string, projectId: string, installationId: string) =>
  `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/changes`;
export function getExtensionChanges(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<ExtensionChanges>(changesPath(spaceId, projectId, installationId), { session, cache: "no-store" });
}
export function setExtensionChangeAllowance(spaceId: string, projectId: string, installationId: string, entryId: string, action: string, perDay: number, session: SessionCredentials) {
  return apiFetch<unknown>(changesPath(spaceId, projectId, installationId), { method: "PUT", session, body: JSON.stringify({ entry_id: entryId, action, per_day: perDay }) });
}

/** The other add-ons one add-on shares data with, and whether each is on. */
export interface ExtensionSharing { sources: Array<{ source: string; on: boolean }> }
const sharingPath = (spaceId: string, projectId: string, installationId: string) =>
  `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/sharing`;
export function getExtensionSharing(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<ExtensionSharing>(sharingPath(spaceId, projectId, installationId), { session, cache: "no-store" });
}
export function setExtensionSharing(spaceId: string, projectId: string, installationId: string, source: string, on: boolean, session: SessionCredentials) {
  return apiFetch(sharingPath(spaceId, projectId, installationId), { method: "PUT", session, body: JSON.stringify({ source, on }) });
}

export interface MemberSiteProduct { id: string; name: string; description: string; priceCents: number; billing: "once" | "monthly" }
export interface MemberSite { title: string; intro: string; ready: boolean; checkout: "test" | "whop" | "none"; url: string | null; changed: boolean;
  products: MemberSiteProduct[]; problem?: string; members: Array<{ id: string; email: string; product_id: string; status: "active" | "ended" | "refunded" }> }
const sitePath = (spaceId: string, projectId: string, installationId: string) =>
  `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/site`;
export function getMemberSite(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<MemberSite>(sitePath(spaceId, projectId, installationId), { session, cache: "no-store" });
}
export function publishMemberSite(spaceId: string, projectId: string, installationId: string, site: Pick<MemberSite, "title" | "intro" | "products">, session: SessionCredentials) {
  return apiFetch<{ url: string }>(sitePath(spaceId, projectId, installationId), { method: "POST", session, body: JSON.stringify({ title: site.title, intro: site.intro, products: site.products }) });
}
export function removeMemberSite(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<unknown>(sitePath(spaceId, projectId, installationId), { method: "DELETE", session, body: "{}" });
}
export function previewMemberCheckout(spaceId: string, projectId: string, installationId: string, product: string, session: SessionCredentials) {
  return apiFetch<{ html: string }>(`${sitePath(spaceId, projectId, installationId)}/preview?product=${encodeURIComponent(product)}`, { session, cache: "no-store" });
}
export function removeSiteMember(spaceId: string, projectId: string, installationId: string, member: string, productId: string, session: SessionCredentials) {
  return apiFetch<unknown>(`${sitePath(spaceId, projectId, installationId)}/members/remove`, { method: "POST", session, body: JSON.stringify({ member, product_id: productId }) });
}
export function addSiteMember(spaceId: string, projectId: string, installationId: string, email: string, productId: string, session: SessionCredentials) {
  return apiFetch<unknown>(`${sitePath(spaceId, projectId, installationId)}/members/add`, { method: "POST", session, body: JSON.stringify({ email, product_id: productId }) });
}
export function startSitePayments(spaceId: string, projectId: string, installationId: string, session: SessionCredentials) {
  return apiFetch<{ url: string }>(`${sitePath(spaceId, projectId, installationId)}/payments`, { method: "POST", session, body: "{}" });
}

/** AVOS plan step 5 — the capability-firewall archetype presets a custom agent can opt into. */
export interface ArchetypePreset {
  role: string;
  label: string;
  description: string;
  allowedScripts: string[];
}
/** H3 ruling: no archetype presets exist in the spec or the Spaces worker (the route answered 404), so
 *  the shell shows none instead of calling a route with nothing behind it. Restore the call when the
 *  presets are defined. Cost if wrong: the Workers tab shows no presets until then. */
export async function listArchetypes(_spaceId: string, _session: SessionCredentials): Promise<ArchetypePreset[]> {
  return [];
}

/** A single project agent's own approval-policy override — falls back to the space-wide
 *  assistant_policy row (getAssistantPolicy) when the agent has no override of its own. GET is
 *  member-level, PATCH is business-admin-only (requireSpaceMembership on the spaces worker). */
export interface AgentPolicy {
  approval_mode: "always_ask" | "yolo";
  auto_approved_actions: string[];
  /** Actions that always ask, even in yolo; overrides auto-approve. "Bash" is trusted unless listed. */
  ask_before_actions?: string[];
}

export async function getAgentPolicy(spaceId: string, agentId: string, session: SessionCredentials): Promise<AgentPolicy> {
  return apiFetch(`/v1/spaces/${spaceId}/agents/${encodeURIComponent(agentId)}/policy`, { session });
}

export async function updateAgentPolicy(
  spaceId: string,
  agentId: string,
  session: SessionCredentials,
  patch: Partial<AgentPolicy>
): Promise<AgentPolicy> {
  return apiFetch(`/v1/spaces/${spaceId}/agents/${encodeURIComponent(agentId)}/policy`, {
    method: "PATCH",
    body: JSON.stringify(patch),
    session,
  });
}
