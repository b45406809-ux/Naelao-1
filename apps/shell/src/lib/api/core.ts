import { ApiError, requestJson } from "../request";
import type { SpaceCoordinationAuditHistoryPageV2, SpaceCoordinationDraftV2, SpaceCoordinationEntryV2, SpaceCoordinationPageV2, SpaceCoordinationPolicyHistoryPageV2, SpaceCoordinationPolicyV2, SpaceCoordinationProposalAction, SpaceCoordinationPublicationProposal, SpaceCoordinationPublicationProposalPage, SpaceCoordinationSingletonPolicy, SpaceCoordinationSingletonPolicyHistory, SpaceCoordinationUseRequestPage, SpaceCoordinationUseRequestResolution } from "@naelao/agent-sdk";
import type { Project } from "./projects";

// Product Shell API client — a signed-in product end user talks to the platform via a
// product-scoped nps_... session token (ProductUserDO-backed), never the builder's platform JWT.
// Ported from apps/portal/src/lib/api.ts's proven hybrid-auth pattern (Three-Tier Platform
// Model, Phase 6): the router requires BOTH `Authorization: Bearer nps_...` AND
// `x-naelao-end-user-id` together, on an explicit per-route allowlist.

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

export function getAgentVoiceHost(): string {
  return new URL(API_URL).host;
}

export interface SessionCredentials {
  sessionToken: string;
  endUserId: string;
}

export interface DictationResult {
  text: string;
  model: string;
  payer: "platform" | "byok";
  seconds: number;
  fell_back_from?: string;
  fallback_reason?: string;
}

/** Error from the dictation endpoint; `code` is the server's error_code (e.g. `stt_quota_exceeded`) and `message` is safe to show. */
export class DictationError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); this.name = "DictationError"; }
}

/**
 * Dictation: send the recorded audio untouched (its own content type: webm/ogg/mp4) to the Space's OpenRouter speech-to-text
 * endpoint. The model is chosen server side (Project or Space setting, else the plan default); the client never names one.
 * `durationMs` is only a hint used to size the quota hold; the server measures the real duration from the provider receipt.
 */
export async function transcribeVoice(
  spaceId: string,
  audio: Blob,
  session: SessionCredentials,
  options: { projectId?: string; chatId?: string; durationMs?: number; language?: string } = {},
): Promise<DictationResult> {
  const query = new URLSearchParams();
  if (options.projectId) query.set("project_id", options.projectId);
  if (options.chatId) query.set("chat_id", options.chatId);
  if (options.durationMs && options.durationMs > 0) query.set("duration_ms", String(Math.round(options.durationMs)));
  if (options.language) query.set("language", options.language);
  const headers = new Headers({ "content-type": audio.type || "audio/webm" });
  if (session.sessionToken !== "cookie") headers.set("Authorization", `Bearer ${session.sessionToken}`);
  headers.set("x-naelao-end-user-id", session.endUserId);
  const cookie = session.sessionToken === "cookie";
  const response = await fetch(`${cookie ? "/api/naelao" : API_URL}/v1/spaces/${encodeURIComponent(spaceId)}/voice/transcribe${query.size ? `?${query}` : ""}`, {
    method: "POST", headers, body: audio, ...(cookie ? { credentials: "include" as const } : {}),
  });
  const result = await response.json().catch(() => ({})) as { ok?: boolean; text?: string; error?: string; error_code?: string; message?: string; model?: string; payer?: "platform" | "byok"; seconds?: number; fell_back_from?: string; fallback_reason?: string };
  if (!response.ok || !result.ok) throw new DictationError(result.message ?? result.error ?? "Voice transcription failed", result.error_code ?? "transcription_failed", response.status);
  return { text: result.text ?? "", model: result.model ?? "", payer: result.payer ?? "platform", seconds: result.seconds ?? 0,
    ...(result.fell_back_from ? { fell_back_from: result.fell_back_from } : {}), ...(result.fallback_reason ? { fallback_reason: result.fallback_reason } : {}) };
}

export interface SttModelOption {
  id: string; label: string; billing: "second" | "token"; usdPerSecond: number; floorProvider: string; isDefault: boolean;
}
export interface SttUsageWindow { window: "hour" | "day" | "week"; used: number; limit: number; remaining: number }
export interface SttSettings {
  plan_tier: string; default_model: string; selected_model: string | null; effective_model: string;
  fell_back_from: string | null; fallback_reason: string | null; use_own_openrouter_key: boolean;
  models: SttModelOption[]; usage: { plan_tier: string; overage: boolean; usage: SttUsageWindow[] } | null;
}
export function getSttSettings(spaceId: string, session: SessionCredentials): Promise<SttSettings> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/voice/stt-models`, { session, cache: "no-store" });
}
/** PATCH model-config, dictation only. `null` returns the Space to the plan default. Owner/admin. */
export function setSttModel(spaceId: string, session: SessionCredentials, model: string | null): Promise<{ stt_model: string | null }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/model-config`, { method: "PATCH", body: JSON.stringify({ stt_model: model }), session });
}

export interface OwnerVoiceTicket {
  agent: "OWNER_VOICE_AGENT";
  name: string;
  ticket: string;
  expires_at: number;
  session_id: string;
  /** "realtime": the speech-to-speech call (spec Part 31). Absent: the older pipeline. */
  mode?: "realtime";
}

export async function requestOwnerVoiceTicket(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials,
  projectId?: string,
): Promise<OwnerVoiceTicket> {
  return apiFetch<OwnerVoiceTicket>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/voice-ticket`, {
    method: "POST",
    session,
    body: JSON.stringify(projectId ? { project_id: projectId } : {}),
  });
}

export { ApiError } from "../request";

/** Absolute URL for an API path under the session's transport (cookie sessions go through the same-origin proxy). */
export function apiUrlFor(session: { sessionToken: string } | undefined, path: string): string {
  return `${session?.sessionToken === "cookie" ? "/api/naelao" : API_URL}${path}`;
}

export async function apiFetch<T>(path: string, options: RequestInit & {
  session?: SessionCredentials;
  onRetry?: (attempt: number, max: number) => void;
  retries?: number;
  timeoutMs?: number;
} = {}): Promise<T> {
  const { session, onRetry, retries, timeoutMs, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers);
  headers.set("Content-Type", "application/json");
  if (session) {
    if (session.sessionToken !== "cookie") headers.set("Authorization", `Bearer ${session.sessionToken}`);
    headers.set("x-naelao-end-user-id", session.endUserId);
  }
  return requestJson<T>(`${session?.sessionToken === "cookie" ? "/api/naelao" : API_URL}${path}`, { ...fetchOptions, headers, ...(session?.sessionToken === "cookie" ? { credentials: "include" as const } : {}) }, { onRetry, retries, timeoutMs });
}

export interface ArchiveRewrapJob { job_id: string; status: "active" | "blocked" | "completed"; scanned_count: number; rewrapped_count: number; last_error?: string | null; updated_at?: string }
export interface SpaceArchiveCoverage {
  version: 1;
  kind: "full" | "retention_messages";
  spaceTables: number;
  spaceRows: number;
  capturedObjects: number;
  projectWorkspaces: number;
  projectRuntimeSettings: number;
  signedMicroAppActors: number;
  knowledgeDocuments?: number;
  knowledgeChunks?: number;
  knowledgeOmissions?: { nonIndexedDocuments: number; deletionFencedDocuments: number };
  microAppOmissions: MicroAppArchiveOmissions;
}
export interface SpaceArchiveRecord { archive_id: string; kind: "full" | "retention_messages"; status: string; checksum: string; plaintext_bytes: number; row_counts_json: string; coverage?: SpaceArchiveCoverage | null; created_by: string; created_at: string; restored_at?: string | null }
export interface ProjectRuntimeSettingsRestoreCounts {
  main_runtime_profile: number;
  restart_recipes: number;
}
export interface MicroAppArchiveOmissions { privateScopeInstallations: number; unsupportedInstallations: number; uninitializedActors: number }
export interface SpaceArchiveMicroAppRestore { snapshots: number; omissions: MicroAppArchiveOmissions; completed?: number; replayed?: number; restored_rows?: number; preserved_rows?: number }
export interface SpaceArchiveKnowledgeRestore {
  restoredDocuments: number;
  restoredChunks: number;
  preservedCurrentDocuments: number;
  blockedByDeletionDocuments: number;
  requiresReindexDocuments: number;
}
export interface SpaceArchiveRestore { id: string; archive_id: string; restored_by: string; restored_at: string; row_counts: Record<string, number>; skipped_counts: Record<string, number>; status: "restoring" | "partial" | "completed"; restored_object_count: number; last_error?: string | null; safety_actions: { restored_event_triggers_inserted_disabled?: number; restored_tasks_blocked_for_human_intervention?: number; owner_managed_grant_rows_not_restored?: Record<string, number>; project_runtime_settings?: { projects: number; restored?: ProjectRuntimeSettingsRestoreCounts; preserved_current?: ProjectRuntimeSettingsRestoreCounts }; micro_app_data?: SpaceArchiveMicroAppRestore; knowledge?: SpaceArchiveKnowledgeRestore } }
export interface SpaceArchiveExportResult { archive_id: string; checksum: string; plaintext_bytes?: number; row_counts?: Record<string, number>; object_reference_count?: number; coverage?: SpaceArchiveCoverage; replayed?: boolean; resumed?: boolean }
export function getSpaceDataOps(spaceId: string, session: SessionCredentials) {
  return apiFetch<{ archives: SpaceArchiveRecord[]; restores: SpaceArchiveRestore[]; rewrap_jobs: ArchiveRewrapJob[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/data-ops`, { session, cache: "no-store" });
}
export function exportSpaceArchive(spaceId: string, session: SessionCredentials, requestId: string) {
  return apiFetch<SpaceArchiveExportResult>(`/v1/spaces/${encodeURIComponent(spaceId)}/data-ops`, {
    method: "POST", session, body: JSON.stringify({ action: "export", kind: "full", request_id: requestId }),
  });
}
export function startArchiveRewrap(spaceId: string, session: SessionCredentials) {
  return apiFetch<ArchiveRewrapJob>(`/v1/spaces/${encodeURIComponent(spaceId)}/data-ops`, { method: "POST", session, body: JSON.stringify({ action: "start_rewrap_archives" }) });
}
export function resumeArchiveRewrap(spaceId: string, session: SessionCredentials, jobId: string) {
  return apiFetch<ArchiveRewrapJob>(`/v1/spaces/${encodeURIComponent(spaceId)}/data-ops`, { method: "POST", session, body: JSON.stringify({ action: "resume_rewrap_archives", job_id: jobId }) });
}
export interface SpaceArchiveRestorePreview {
  preview_id: string;
  archive_id: string;
  checksum: string;
  schema_version: number;
  current_schema: number;
  row_counts: Record<string, number>;
  row_merge: { would_insert: Record<string, number>; would_skip_by_constraints: Record<string, number> };
  object_references_verified: number;
  object_restore_required_count: number;
  project_runtime_settings?: { projects: number; will_restore: ProjectRuntimeSettingsRestoreCounts; preserved_current: ProjectRuntimeSettingsRestoreCounts };
  micro_app_data?: SpaceArchiveMicroAppRestore & { tables: number; would_insert_rows: number; would_preserve_rows: number };
  knowledge_data?: {
    documents: { willRestore: number; preservedCurrent: number; blockedByDeletion: number; requiresReindex: number };
    chunks: { willRestore: number; preservedCurrent: number };
    omissions?: { nonIndexedDocuments: number; deletionFencedDocuments: number };
    object_references_to_skip: number;
    vectors_require_reindex: number;
  };
  restore_mode: "idempotent_merge_missing_rows";
  merge_snapshot_at: string;
  safety_actions: {
    archived_active_event_trigger_count: number;
    missing_event_triggers_will_be_inserted_disabled: true;
    existing_event_trigger_state_will_be_preserved: true;
    archived_active_task_count: number;
    would_insert_active_tasks_blocked_for_human_intervention: number;
    archived_terminal_task_count: number;
    existing_task_state_will_be_preserved: true;
    owner_managed_grant_rows_not_restored?: Record<string, number>;
    knowledge?: SpaceArchiveKnowledgeRestore;
  };
  expires_at: string;
  requires_explicit_apply: true;
}
export async function previewSpaceArchiveRestore(spaceId: string, session: SessionCredentials, archiveId: string) {
  return apiFetch<SpaceArchiveRestorePreview>(`/v1/spaces/${encodeURIComponent(spaceId)}/data-ops`, { method: "POST", session, body: JSON.stringify({ action: "preview_restore", archive_id: archiveId }) });
}
export async function applySpaceArchiveRestore(spaceId: string, session: SessionCredentials, archiveId: string, previewId: string) {
  return apiFetch<{ archive_id: string; restored_counts: Record<string, number>; skipped_counts: Record<string, number>; restored_object_count: number; safety_actions: { restored_event_triggers_inserted_disabled: number; restored_tasks_blocked_for_human_intervention: number; owner_managed_grant_rows_not_restored?: Record<string, number>; project_runtime_settings?: { projects: number; restored: ProjectRuntimeSettingsRestoreCounts; preserved_current: ProjectRuntimeSettingsRestoreCounts }; micro_app_data?: SpaceArchiveMicroAppRestore; knowledge?: SpaceArchiveKnowledgeRestore }; mode: "idempotent_merge_missing_rows"; active_sqlite_remains_canonical: true }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/data-ops`, { method: "POST", session, body: JSON.stringify({ action: "apply_restore", archive_id: archiveId, preview_id: previewId }) });
}

export function listSpaceCoordination(spaceId: string, session: SessionCredentials, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationPageV2>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2${query}`, { session, cache: "no-store" });
}
export function listSpaceCoordinationAuditHistory(spaceId: string, session: SessionCredentials, entryId: string, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationAuditHistoryPageV2>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/${encodeURIComponent(entryId)}/history${query}`, { session, cache: "no-store" });
}
export function getSpaceCoordinationPolicy(spaceId: string, session: SessionCredentials) {
  return apiFetch<SpaceCoordinationPolicyV2>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/policy`, { session, cache: "no-store" });
}
export function listSpaceCoordinationPolicyHistory(spaceId: string, session: SessionCredentials, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationPolicyHistoryPageV2>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/policy/history${query}`, { session, cache: "no-store" });
}
export function updateSpaceCoordinationPolicy(spaceId: string, session: SessionCredentials, memberFactsEnabled: boolean, expectedRevision: number, confirm: boolean) {
  return apiFetch<SpaceCoordinationPolicyV2>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/policy`, {
    method: "PUT", session, body: JSON.stringify({ member_facts_enabled: memberFactsEnabled, expected_revision: expectedRevision, confirm }),
  });
}
export function getSpaceCoordinationSingletonPolicy(spaceId: string, session: SessionCredentials) {
  return apiFetch<SpaceCoordinationSingletonPolicy>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/singletons`, { session, cache: "no-store" });
}
export function listSpaceCoordinationSingletonPolicyHistory(spaceId: string, session: SessionCredentials, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationSingletonPolicyHistory>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/singletons/history${query}`, { session, cache: "no-store" });
}
export function updateSpaceCoordinationSingletonPolicy(spaceId: string, session: SessionCredentials, keys: string[], expectedRevision: number, confirm: boolean) {
  return apiFetch<SpaceCoordinationSingletonPolicy>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/singletons`, {
    method: "PUT", session, body: JSON.stringify({ singleton_capability_keys: keys, expected_revision: expectedRevision, confirm }),
  });
}
export function listSpaceCoordinationUseRequests(spaceId: string, session: SessionCredentials, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationUseRequestPage>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/requests${query}`, { session, cache: "no-store" });
}
export function requestSpaceCoordinationCollaboration(spaceId: string, session: SessionCredentials, entryId: string, confirmIdentitySharing: boolean) {
  return apiFetch<{ request: SpaceCoordinationUseRequestPage["requests"][number]; access_granted: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/${encodeURIComponent(entryId)}/requests`,
    { method: "POST", session, body: JSON.stringify({ confirm_identity_sharing: confirmIdentitySharing }) });
}
export function resolveSpaceCoordinationRequest(spaceId: string, session: SessionCredentials, requestId: string, expectedRevision: number, resolution: SpaceCoordinationUseRequestResolution) {
  return apiFetch<{ request: SpaceCoordinationUseRequestPage["requests"][number]; access_granted: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/requests/${encodeURIComponent(requestId)}`,
    { method: "PATCH", session, body: JSON.stringify({ expected_revision: expectedRevision, resolution }) });
}
export function listSpaceCoordinationProposalQueue(spaceId: string, session: SessionCredentials, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationPublicationProposalPage>(`/v1/spaces/${encodeURIComponent(spaceId)}/coordination-proposals${query}`, { session, cache: "no-store" });
}
export function listProjectCoordinationProposals(spaceId: string, projectId: string, session: SessionCredentials, after?: string) {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<SpaceCoordinationPublicationProposalPage>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/coordination-proposals${query}`, { session, cache: "no-store" });
}
export function submitProjectCoordinationProposal(spaceId: string, projectId: string, session: SessionCredentials,
  requestId: string, draft: SpaceCoordinationDraftV2) {
  return apiFetch<{ proposal: SpaceCoordinationPublicationProposal; access_granted: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/coordination-proposals`,
    { method: "POST", session, body: JSON.stringify({ request_id: requestId, ...draft, confirm_disclosure: true }) });
}
export function withdrawProjectCoordinationProposal(spaceId: string, projectId: string, session: SessionCredentials,
  proposalId: string, expectedRevision: number) {
  return apiFetch<{ proposal: SpaceCoordinationPublicationProposal; access_granted: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/coordination-proposals/${encodeURIComponent(proposalId)}`,
    { method: "DELETE", session, body: JSON.stringify({ expected_revision: expectedRevision }) });
}
export function reviewSpaceCoordinationProposal(spaceId: string, session: SessionCredentials, proposalId: string,
  expectedRevision: number, action: SpaceCoordinationProposalAction, draft?: SpaceCoordinationDraftV2) {
  return apiFetch<{ proposal: SpaceCoordinationPublicationProposal; entry?: SpaceCoordinationEntryV2; access_granted: false;
    disclosure?: { audience: string; effect: string }; replayed?: boolean }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-proposals/${encodeURIComponent(proposalId)}`,
    { method: "PATCH", session, body: JSON.stringify({ expected_revision: expectedRevision, action,
      ...(action === "approve" ? { confirm_disclosure: true, draft } : {}) }) });
}
export function previewSpaceCoordination(spaceId: string, session: SessionCredentials, draft: SpaceCoordinationDraftV2) {
  return apiFetch<{ schema_version: 2; draft: SpaceCoordinationDraftV2; disclosure: { audience: string; effect: string }; no_project_source: true }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/preview`, { method: "POST", session, body: JSON.stringify(draft) });
}
export function publishSpaceCoordination(spaceId: string, session: SessionCredentials, draft: SpaceCoordinationDraftV2, confirmDisclosure: boolean) {
  return apiFetch<{ entry: SpaceCoordinationEntryV2; disclosure: { audience: string; effect: string } }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2`, { method: "POST", session, body: JSON.stringify({ ...draft, confirm_disclosure: confirmDisclosure }) });
}
export function revokeSpaceCoordination(spaceId: string, session: SessionCredentials, entryId: string, expectedVersion: number) {
  return apiFetch<{ entry: SpaceCoordinationEntryV2 }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/${encodeURIComponent(entryId)}`,
    { method: "DELETE", session, body: JSON.stringify({ schema_version: 2, expected_version: expectedVersion }) });
}
export function amendSpaceCoordination(spaceId: string, session: SessionCredentials, entryId: string, expectedVersion: number, draft: SpaceCoordinationDraftV2, confirmDisclosure: boolean) {
  return apiFetch<{ entry: SpaceCoordinationEntryV2; disclosure: { audience: string; effect: string } }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/coordination-registry/v2/${encodeURIComponent(entryId)}`,
    { method: "PATCH", session, body: JSON.stringify({ ...draft, expected_version: expectedVersion, confirm_disclosure: confirmDisclosure }) });
}

export interface CustomModelLifecycle {
  modelId: string; space_id: string; model_id: string; status: string; training_enabled: boolean;
  training_reason?: string; base_model?: string; provider_evidence?: string; evaluation_test_set?: string;
  evaluation_sample_count?: number; evaluation_score?: number; evaluation_threshold?: number;
  evaluation_passed?: number; approved_by?: string; updated_at?: string;
  previous_active_model_id?: string | null;
}
export function getCustomModelLifecycle(spaceId: string, modelId: string, session: SessionCredentials) {
  return apiFetch<CustomModelLifecycle>(`/v1/spaces/${encodeURIComponent(spaceId)}/custom-models/${encodeURIComponent(modelId)}/lifecycle`, { session, cache: "no-store" });
}
export function updateCustomModelLifecycle(spaceId: string, modelId: string, session: SessionCredentials, body: Record<string, unknown>) {
  return apiFetch<Record<string, unknown>>(`/v1/spaces/${encodeURIComponent(spaceId)}/custom-models/${encodeURIComponent(modelId)}/lifecycle`, { method: "POST", session, body: JSON.stringify(body) });
}
export interface CustomModelTestSet { id: string; version: string; cases: Array<{ input: string; expected: string }>; }
export function listCustomModelTestSets(spaceId: string, modelId: string, session: SessionCredentials) {
  return apiFetch<{ testSets: Array<{ id: string; version: string; case_count: number; created_by: string; updated_at: string }> }>(`/v1/spaces/${encodeURIComponent(spaceId)}/custom-models/${encodeURIComponent(modelId)}/test-sets`, { session, cache: "no-store" });
}
export function getCustomModelTestSet(spaceId: string, modelId: string, testSetId: string, session: SessionCredentials) {
  return apiFetch<{ testSet: CustomModelTestSet }>(`/v1/spaces/${encodeURIComponent(spaceId)}/custom-models/${encodeURIComponent(modelId)}/test-sets?test_set_id=${encodeURIComponent(testSetId)}`, { session, cache: "no-store" });
}
export function saveCustomModelTestSet(spaceId: string, modelId: string, session: SessionCredentials, testSet: CustomModelTestSet) {
  return apiFetch<Record<string, unknown>>(`/v1/spaces/${encodeURIComponent(spaceId)}/custom-models/${encodeURIComponent(modelId)}/test-sets`, { method: "POST", session, body: JSON.stringify({ action: "save", testSet }) });
}
export function deleteCustomModelTestSet(spaceId: string, modelId: string, session: SessionCredentials, testSetId: string) {
  return apiFetch<Record<string, unknown>>(`/v1/spaces/${encodeURIComponent(spaceId)}/custom-models/${encodeURIComponent(modelId)}/test-sets`, { method: "POST", session, body: JSON.stringify({ action: "delete", testSetId }) });
}
