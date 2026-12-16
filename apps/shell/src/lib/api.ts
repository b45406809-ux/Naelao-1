import { notifyBotListChanged } from "./bot-list-events";
import { ApiError, readRequestId, requestJson } from "./request";
import type { ExtensionBusinessAction, ProjectKind } from "@naelao/agent-sdk";
import { activeAppTools, type AppToolResult } from "./app-tools";
import type { SpaceCoordinationAuditHistoryPageV2, SpaceCoordinationDraftV2, SpaceCoordinationEntryV2, SpaceCoordinationPageV2, SpaceCoordinationPolicyHistoryPageV2, SpaceCoordinationPolicyV2, SpaceCoordinationPublicationProposal, SpaceCoordinationPublicationProposalPage, SpaceCoordinationProposalAction, SpaceCoordinationSingletonPolicy, SpaceCoordinationSingletonPolicyHistory, SpaceCoordinationUseRequestPage, SpaceCoordinationUseRequestResolution } from "@naelao/agent-sdk";
import { assertKnowledgeContentWithinScope } from "./knowledge-upload-limits";
import { buildCreateBotGroupPayload, type CreateBotGroupInput } from "./bot-group-payload";
// Product Shell API client — a signed-in product end user talks to the platform via a
// product-scoped nps_... session token (ProductUserDO-backed), never the builder's platform JWT.
// Ported from apps/portal/src/lib/api.ts's proven hybrid-auth pattern (Three-Tier Platform
// Model, Phase 6): the router requires BOTH `Authorization: Bearer nps_...` AND
// `x-naelao-end-user-id` together, on an explicit per-route allowlist.

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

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

export { ApiError } from "./request";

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
// ── Public, pre-login lookups ────────────────────────────────────────────────

export interface ProductBySlug {
  space_id: string;
  product_name: string;
  brand_color: string | null;
  logo_url: string | null;
  auth_provider: string;
  whatsapp_login_available: boolean;
}

/** GET /v1/products/by-slug/:slug — unauthenticated; resolves the product a visitor landed on. */
export async function getProductBySlug(slug: string): Promise<ProductBySlug> {
  // Product resolution is the shell's bootstrap request. During local development the router
  // can come up a moment before its Spaces service binding reconnects; one short retry turned
  // that transient 503 into a full-page runtime error for every route. Keep this read-only lookup
  // patient enough for the local worker topology to settle without replaying any mutation.
  return apiFetch<ProductBySlug>(`/v1/products/by-slug/${encodeURIComponent(slug)}`, { cache: "no-store", retries: 5 });
}

export interface ShellManifest {
  space_id: string;
  space_type_id: string;
  space_name: string;
  manifest_name: string;
  manifest_version: string;
  icon: string;
  ui: {
    sidebar_items: { id: string; label: string; icon: string; path: string }[];
    hidden_core_items: string[];
    default_view: string;
  };
  branding: {
    brand_color: string | null;
    logo_url: string | null;
    favicon_url: string | null;
    product_description: string | null;
    suppress_naelao_branding: boolean;
  };
  assistant_mode: string;
  /** Template default; presentation only. User preferences can override this per Space. */
  presentation_profile?: "guided" | "balanced" | "advanced";
  /** §A1.28 model switcher — null means unset (the dispatch layer's own DEFAULT_WORKING_MODEL
   *  fallback applies). Present in the real backend response since item 48; the type just never
   *  carried it (item 79 — same "server sends it, TS type didn't know" gap as template_catalog's
   *  missing free_tier_eligible, item 65). */
  model: string | null;
  /** The business's stored default Effort (billing-core's EffortLevel) — null means unset (the
   *  dispatch layer's own "low" fallback applies). Not yet read by the shell's own initial-state
   *  resolution (which defaults to "low" locally, the same value this would resolve to when
   *  unset) — a business that's explicitly set a non-"low" default isn't picked up here until a
   *  user first opens the Effort panel; a real, deliberately deferred refinement. */
  effort: string | null;
  /** "Use my own OpenRouter key (BYOK)": when true every OpenRouter call for this Space uses its
   *  own key and no platform credits are charged. Default false. */
  use_own_openrouter_key?: boolean;
  /** Media models (null/absent: the cheap defaults). Embedding switches only offer same-dimension models. */
  stt_model?: string | null;
  embedding_model?: string | null;
  knowledge_embedding_model?: string | null;
  tts_model?: string | null;
  vision_model?: string | null;
  sub_space_display: unknown;
  auth_provider: string;
  /** Legal & support config — builder-defined; drives the cookie consent banner and the
   *  support contact link on error screens. Absent fields: shell falls back to Naelao defaults. */
  legal: {
    tos_url: string | null;
    privacy_policy_url: string | null;
    dpa_url: string | null;
    cookie_policy: "none" | "analytics" | "third_party";
    support_contact: string | null;
  };
}

export interface SpaceUserPreferences {
  space_id: string;
  user_id: string;
  display_mode: "business" | "developer";
  presentation_profile: "guided" | "balanced" | "advanced" | null;
  technical_detail_filters: Array<"identifiers" | "model_routing" | "execution_trace">;
}

export async function getSpaceUserPreferences(spaceId: string, session: SessionCredentials): Promise<SpaceUserPreferences> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/preferences`, { session });
}

export async function updateSpaceUserPreferences(
  spaceId: string,
  update: Partial<Pick<SpaceUserPreferences, "display_mode" | "presentation_profile" | "technical_detail_filters">>,
  session: SessionCredentials
): Promise<SpaceUserPreferences> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/preferences`, { method: "PUT", body: JSON.stringify(update), session });
}

/** GET /v1/spaces/:spaceId/shell/manifest — safe projection, works pre- and post-login. */
export async function getShellManifest(spaceId: string, session?: SessionCredentials): Promise<ShellManifest> {
  const opts: RequestInit & { session?: SessionCredentials } = {};
  if (session) opts.session = session;
  return apiFetch<ShellManifest>(`/v1/spaces/${spaceId}/shell/manifest`, opts);
}

// ── Authenticated end-user profile ───────────────────────────────────────────

export interface ProductUserMe {
  end_user_id: string;
  email: string | null;
  display_name: string | null;
  joined_at: string;
  last_seen_at: string | null;
  suspended: boolean;
  email_verified: boolean;
  preferred_language: string | null;
}

export async function getMe(spaceId: string, session: SessionCredentials): Promise<ProductUserMe> {
  return apiFetch<ProductUserMe>(`/v1/spaces/${spaceId}/product-users/me`, { session });
}

/** Download the authenticated Product user's bounded portability export without browser caching. */
export async function exportMyProductData(spaceId: string, session: SessionCredentials): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/v1/spaces/${encodeURIComponent(spaceId)}/product-users/me/export`, {
    session,
    cache: "no-store",
  });
}

export interface ProductUserMicroAppArchiveSnapshot extends Record<string, unknown> {
  scope: { spaceId: string; userId: string; installationId: string; projectId: string | null; appId: string };
}
export interface ProductUserMicroAppArchivePreview {
  preview_id: string;
  expires_at: string;
  restore_mode: "idempotent_merge_missing_rows";
  results: Array<{ installation_id: string; project_id: string | null; app_id: string; would_insert_rows: number; would_preserve_rows: number }>;
}
export interface ProductUserMicroAppArchiveRestore {
  preview_id: string;
  status: "applied";
  replayed: boolean;
  results: Array<{ installation_id: string; project_id: string | null; app_id: string; inserted_rows: number; preserved_rows: number; replayed: boolean }>;
}

/** Preview personal app data against the current exact user and active installation in one Space. */
export async function previewMyProductMicroAppArchives(spaceId: string, session: SessionCredentials,
  snapshots: ProductUserMicroAppArchiveSnapshot[]): Promise<ProductUserMicroAppArchivePreview> {
  return apiFetch<ProductUserMicroAppArchivePreview>(`/v1/spaces/${encodeURIComponent(spaceId)}/product-users/me/micro-app-archives/preview`, {
    method: "POST", session, cache: "no-store", body: JSON.stringify({ snapshots }),
  });
}

/** Apply only the exact snapshot set represented by an unexpired owner-independent preview receipt. */
export async function restoreMyProductMicroAppArchives(spaceId: string, session: SessionCredentials,
  previewId: string, snapshots: ProductUserMicroAppArchiveSnapshot[]): Promise<ProductUserMicroAppArchiveRestore> {
  return apiFetch<ProductUserMicroAppArchiveRestore>(`/v1/spaces/${encodeURIComponent(spaceId)}/product-users/me/micro-app-archives/restore`, {
    method: "POST", session, cache: "no-store", body: JSON.stringify({ preview_id: previewId, snapshots }),
  });
}

export interface ProductUserBillingStatus {
  subscription: { plan_tier: string | null; status: string; current_period_end: string | null } | null;
  dispatches: Array<{
    status: "pending" | "leased" | "sent";
    attempt_count: number;
    updated_at: string;
    sent_at: string | null;
  }>;
  notifications: Array<{
    provider_outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous";
    attempt_count: number;
    last_attempt_at: string;
    accepted_at: string | null;
  }>;
}

export interface ProductUserInboxNotification {
  id: string;
  kind: "billing_payment_failed";
  title: string;
  body: string;
  status: "unread" | "read";
  read_at: string | null;
  created_at: string;
}

export async function listMyProductInbox(
  spaceId: string,
  session: SessionCredentials,
  opts?: { status?: "unread" | "read"; cursor?: string },
): Promise<{ data: ProductUserInboxNotification[]; next_cursor?: string }> {
  const query = new URLSearchParams({ limit: "50", ...(opts?.status ? { status: opts.status } : {}), ...(opts?.cursor ? { cursor: opts.cursor } : {}) });
  const result = await apiFetch<{ data: ProductUserInboxNotification[]; next_cursor?: string }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/product-users/me/inbox?${query.toString()}`,
    { session, cache: "no-store" },
  );
  return result;
}

export async function markMyProductInboxNotificationRead(
  spaceId: string,
  session: SessionCredentials,
  notificationId: string,
): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/product-users/me/inbox`, {
    method: "POST", session, body: JSON.stringify({ action: "mark_read", notification_id: notificationId }),
  });
}

/** Read only the signed-in Product user's own subscription and non-PII payment-notice outcomes. */
export async function getProductUserBillingStatus(spaceId: string, session: SessionCredentials): Promise<ProductUserBillingStatus> {
  return apiFetch<ProductUserBillingStatus>(`/v1/spaces/${encodeURIComponent(spaceId)}/customer-billing-status`, { session });
}

export async function updateMe(
  spaceId: string,
  session: SessionCredentials,
  patch: { display_name?: string; preferred_language?: string | null }
): Promise<{ ok: boolean; display_name?: string; preferred_language?: string | null }> {
  return apiFetch(`/v1/spaces/${spaceId}/product-users/me`, {
    method: "PATCH",
    body: JSON.stringify(patch),
    session,
  });
}

// Tier 2/3 follow-up: GDPR Art. 17 erasure — export existed, deletion didn't. Self-service only;
// the session used to call this becomes invalid immediately after (erase wipes session_state),
// so the caller should sign out and redirect right after a successful response.
export async function deleteMe(
  spaceId: string,
  session: SessionCredentials
): Promise<{ erased: boolean; erased_at: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/product-users/me`, {
    method: "DELETE",
    session,
  });
}

// ── Chat (sessions + streaming) — ported from apps/portal's proven SSE client ────────────────

export interface Message {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  created_at: string;
  /** Which identity produced this. A thread can carry the Space Assistant, one or more named
   *  project agents, and people — collapsing all of them into one anonymous "assistant" bubble
   *  makes a multi-agent thread unreadable, and hides who actually did a thing. */
  author_type?: "user" | "agent" | "assistant" | "tool";
  /** The agent's own id for author_type "agent"; the person's id for "user". */
  author_id?: string | null;
  /** Group threads: the project bot (agent definition id) that wrote this assistant message (agent definition id). */
  agent_id?: string | null;
  /** item 79: when this assistant message resulted from consulting a project agent, which
   *  subthread(s) it opened — rendered inline as an expandable card at this exact turn instead
   *  of only in the separate "Assistant" tab. Absent/empty for an ordinary message.
   *  needs_connector/connector_id/connector_name: the assistant tried to use a catalogued but
   *  not-yet-connected app (script-engine's tool-surface.ts) — rendered as an inline "Connect X"
   *  card at this exact turn instead of the connector name only ever appearing in prose. */
  metadata?: {
    provider_usage?: { input_tokens: number; output_tokens: number };
    consulted_threads?: ConsultedThread[];
    workspace_publication?: {
      status?: string;
      review?: { id: string; thread_id?: string | null; status?: string; card?: Record<string, unknown> };
    };
    needs_connector?: boolean;
    connector_id?: string;
    connector_name?: string;
    /** The run that produced this message — durable (see NaelaoAgentDO's own comment on this
     *  field), unlike the client-only `activity` below. Lets a reload re-fetch this exact run's
     *  activity trail via getAgentRunTrace instead of losing it. */
    run_id?: string;
    /** Set by thread.send_message: the business assistant spoke INTO this thread on the owner's
     *  behalf, and (unless awaiting_reply is false) the named agent replied right after. Rendered
     *  as ONE collapsible card covering both, so it doesn't read as the assistant answering its
     *  own question in two adjacent left-aligned bubbles. */
    assistant_delegation?: {
      agent_id?: string | null;
      on_behalf_of_user?: boolean;
      awaiting_reply?: boolean;
    };

    /** Step 5/7/11: artifacts the assistant CREATED during this run — rendered inline as a
     *  preview (iframe for HTML + download) at this turn, like Claude showing an artifact. */
    created_artifacts?: Array<{ artifact_id: string; filename: string; content_type?: string }>;
    widget_events?: Array<{ version: 1; id: string; type: string; data: Record<string, string | number | boolean | null> }>;
    /** Validated display-only output from signed, scoped extension event handlers. */
    widget_deliveries?: Array<{ event_id: string; installation_id: string; extension_id: string; view: {
      title: string; body?: string; tone?: "neutral" | "success" | "warning" | "danger"; layout?: "summary" | "list" | "table" | "progress";
      fields?: Array<{ label: string; value: string }>;
      items?: Array<{ title: string; detail?: string; status?: "pending" | "running" | "complete" | "blocked" | "failed" }>;
      progress?: number;
    } }>;
    /** Versioned immutable citation events emitted by the agent stream. Ordinals are assigned
     * once server-side and are never inferred from render order. */
    citations?: Array<{ version: 1; ordinal: number; identity: string; document_id: string; chunk_id: string; label?: string; heading_path?: string[];
      provenance?: { source_adapter?: string; source_revision?: number; source_content_sha256?: string;
        source_grant_revision?: number; chunk_content_sha256?: string } }>;
  };
  /** CLIENT-ONLY, never persisted server-side: the "currently doing X" activity trail this run
   *  produced (observe/find/gate/reason/run/answer steps, live while the run was in flight — see
   *  LiveRunStep). Attached locally to the completed assistant bubble by Chat.tsx once the run
   *  finishes, so the tool-call/thinking summary stays visible under that turn — lost on reload,
   *  same documented scope as the backend's own in-memory (not persisted) live-progress map. */
  activity?: LiveRunStep[];
  /** CLIENT-ONLY: attached by Chat.tsx when THIS turn's run stopped waiting on a person, so an
   *  inline approval card renders at the exact turn that asked for it. Not persisted — a reload
   *  loses this (the run is still genuinely pending; the separate /approvals inbox is the
   *  durable, reload-safe way to find and answer it). */
  pendingApproval?: RunPendingApproval;
  /** CLIENT-ONLY questionnaire card attached to the live turn that is waiting for an answer. */
  pendingQuestion?: RunPendingApproval;
  /** CLIENT-ONLY, same non-persisted scope as pendingApproval: one or more actions this run
   *  parked and carried on around (as opposed to pendingApproval, where the WHOLE run stopped).
   *  Rendered as the same inline card, one per entry. */
  deferredApprovals?: RunPendingApproval[];
  /** CLIENT-ONLY, set once at creation for a message finalized from a live run THIS session (never
   *  set on a message loaded from history). Tells RevealText to animate this bubble's text in
   *  rather than show it instantly — a reload must never re-animate a message it already showed. */
  justArrived?: boolean;
  /** CLIENT-ONLY: how much of this message's text the viewer had ALREADY watched stream in, in the
   *  live in-flight block, before this bubble replaced it. The live block and the finalized
   *  message are two different render branches, so React unmounts one and mounts the other — the
   *  reveal animation would otherwise restart from empty and re-type text that was just read (the
   *  visible "snap" at stream completion). RevealText seeds itself with this instead. */
  revealedPrefix?: string;
}

export async function decidePullRequestCard(spaceId: string, projectId: string, cardId: string,
  decision: "merge" | "request_changes" | "reject", session?: SessionCredentials): Promise<{ id: string; status: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/pull-request-cards/${encodeURIComponent(cardId)}/decision`, {
    method: "POST", body: JSON.stringify({ decision }), ...(session ? { session } : {}),
  });
}

export interface PullRequestCard {
  id: string; status: string; thread_id?: string | null; title?: string; baseBranch?: string;
  forkBranch?: string; baseCommit?: string; headCommit?: string; reasoning?: string; files?: Array<Record<string, unknown>>;
}

export async function listPullRequestCards(spaceId: string, projectId: string, session?: SessionCredentials): Promise<PullRequestCard[]> {
  const response = await apiFetch<{ data?: PullRequestCard[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/pull-request-cards?project_id=${encodeURIComponent(projectId)}`,
    session ? { session } : {});
  return response.data ?? [];
}

export async function resolveCitation(
  spaceId: string,
  projectId: string,
  citation: { document_id: string; chunk_id: string },
  session: SessionCredentials
): Promise<{ citation: Record<string, unknown> & { heading_path?: string[] }; content: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/citations/${encodeURIComponent(citation.document_id)}/${encodeURIComponent(citation.chunk_id)}`, { session });
}

export interface ConsultedThread {
  thread_id: string;
  agent_id: string;
  title: string;
  session_id?: string;
}

/** One "currently doing X" checkpoint from the script-native loop (observe/find/gate/reason/run/
 *  answer/give_up) — mirrors workers/agents/src/index.ts's LiveRunStep. Live while a run is in
 *  flight (NaelaoAgentDO's in-memory liveRuns map); the SAME shape is what loop.ts persists to
 *  run_traces once the run completes, so a step seen live never changes shape once it's "done". */
export interface LiveRunStep {
  seq: number;
  phase: string;
  name?: string;
  detail?: string;
  ok?: boolean;
  tier?: number;
  duration_ms?: number;
  tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  usage_source?: "provider";
  /** A reasoning-capable model's own chain-of-thought for a "reason" step, when the model
   *  returned one. Rendered as a separate collapsed "Thoughts" block, not folded into `detail`. */
  thinking?: string;
  /** The live STATUS for this step's action ("Checking your existing projects") — shown beside it
   *  while it runs and REPLACED by the next action's own, so a run of tool calls shows one status
   *  line rather than one per call. See TraceStep's own doc header. */
  narration?: string;
  /** A real MESSAGE the model chose to write to the person on this step. Unlike `narration` it is
   *  never replaced: it renders as its own line in order, so a run reads as message → tool calls →
   *  message → tool calls. Present only on the turns where the model judged one was warranted. */
  message?: string;
  /** For a "run" phase step: the exact arguments the tool was called with — the real command,
   *  not just a duration (Claude Code's own cmd-tool view). Set on both the "begin" and
   *  "complete" checkpoints for the same step. */
  params?: unknown;
  /** For a "run" phase step that succeeded: a size-capped, stringified view of the tool's raw
   *  return value. A failed call's outcome is in `detail` instead. */
  output?: string;
  /** This step is still being written: the model is mid-sentence and the next update will carry
   *  more of the same text under the SAME seq. Merge by seq, never append (see mergeActivitySteps),
   *  or one reasoning turn renders as a dozen half-finished rows. Never set on a persisted trace. */
  partial?: boolean;
  ts: number;
}

/**
 * Fold an incoming batch of activity steps into what's already on screen, keyed by `seq`.
 *
 * The stream now sends a step AGAIN whenever its text has grown — that's what makes a sentence
 * appear as it's written — so a plain append would print each fragment as its own row. Replacing
 * by seq keeps one row per real step, growing in place. Order follows first-appearance so a
 * re-sent step stays where it was rather than jumping to the end of the list.
 */
export function mergeActivitySteps(existing: LiveRunStep[], incoming: LiveRunStep[]): LiveRunStep[] {
  if (incoming.length === 0) return existing;
  const bySeq = new Map<number, LiveRunStep>();
  for (const s of existing) bySeq.set(s.seq, s);
  for (const s of incoming) bySeq.set(s.seq, s);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Re-fetches a COMPLETED run's persisted activity trail (§A1 HX1's run_traces, the same shape
 *  live_steps already used) — what makes a reload able to show the activity sequence again for a
 *  message that carries metadata.run_id, instead of the trail being gone the moment the client's
 *  own in-memory copy is. Business-member end users and builders alike; see the route's own
 *  header on the agents worker for the gating rationale. */
export async function getAgentRunTrace(
  spaceId: string,
  sessionId: string,
  runId: string,
  session: SessionCredentials
): Promise<LiveRunStep[]> {
  const res = await apiFetch<{ run_id: string; trace: LiveRunStep[] }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/trace`,
    { session }
  );
  return res.trace ?? [];
}

/** What a run is waiting on a PERSON for — the data an inline in-chat approval card renders.
 *  Mirrors workers/agents/src/index.ts's RunPendingApproval. */
export interface RunPendingApproval {
  approval_id: string;
  action_name: string;
  params?: Record<string, unknown>;
  expires_at?: number;
  kind?: "approval" | "question";
  question_id?: string;
  question?: string;
  options?: string[];
  questions?: Array<{ question: string; options?: string[] }>;
  /** Set when the run is waiting for the person's app to run one of its own tools (see lib/app-tools). */
  app_tool?: { call_id: string; name: string; args: Record<string, unknown>; source: string };
}

export interface AgentRun {
  id: string;
  /** `awaiting_approval` means the run paused at a gate and is waiting on a PERSON, not on the
   *  machine. It is not terminal and it is not a failure — the work is intact and continues once
   *  someone answers, which is a completely different thing to tell a user than "still working". */
  status: "running" | "completed" | "failed" | "cancelled" | "awaiting_approval";
  final_answer?: string;
  /** The answer as the model is WRITING it, present only while status is "running". Distinct from
   *  final_answer so a client can tell "still growing" from "this is the result" — render it, but
   *  never treat it as the run having finished. */
  partial_answer?: string;
  error?: string;
  /** Machine-readable classification of `error` when it's a billing gate (insufficient_credits,
   *  subscription_inactive, quota_exceeded, infra_quota_exceeded, ...) — lets a client render an
   *  upgrade dialog instead of a bare error banner. Absent for any non-billing failure. */
  error_code?: string;
  /** New steps recorded since the run started, present only while status is "running" — see
   *  LiveRunStep's own doc. */
  live_steps?: LiveRunStep[];
  /** Present when status is "awaiting_approval" — which action, with what parameters. */
  pending_approval?: RunPendingApproval;
  pending_question?: RunPendingApproval;
  /** Actions the run parked and carried on around — distinct from pending_approval (which means
   *  the WHOLE run suspended). A run can finish (or even fail on something unrelated afterward)
   *  while still carrying one or more of these — they must be rendered regardless of `status`. */
  deferred_approvals?: RunPendingApproval[];
}

/** POST /v1/spaces/:spaceId/sessions — start a new chat session.
 *  `title` rides in the session's own metadata (SpaceDO has no title column) so the recent-
 *  sessions list can label a conversation without an N+1 fetch of every session's first message.
 *  `threadId`, when this session is the chat transport for a structural project thread (not a
 *  bare assistant/Home conversation), links the two server-side (threads.session_id) — without
 *  it the thread's own session was indistinguishable from a top-level conversation and leaked
 *  into the flat Sessions sidebar as an apparent duplicate. */
export async function startSession(
  spaceId: string,
  session: SessionCredentials,
  title?: string,
  threadId?: string
): Promise<{ id: string; space_id: string }> {
  const body: Record<string, unknown> = {};
  if (title) body.metadata = { title };
  if (threadId) body.thread_id = threadId;
  return apiFetch(`/v1/spaces/${spaceId}/sessions`, { method: "POST", body: JSON.stringify(body), session });
}

export interface SessionSummary {
  id: string;
  status: string;
  created_at: string;
  updated_at: string;
  /** Derived from metadata.title (set at creation from the opening message). */
  title: string | null;
}

/**
 * If the given session is a heartbeat/cron-wake session (metadata.session_kind === "heartbeat"),
 * clears that flag so it starts appearing in the ordinary Sessions list/recents like any other
 * conversation — the "continue a heartbeat session as a normal one" ask. Never a no-op silent
 * failure: an already-promoted or ordinary session is simply left alone. `metadata` is a whole-
 * object PATCH server-side (updateSession), not a merge — so this reads the current value first
 * and writes back everything except the one key, rather than clobbering `title`/anything else.
 */
export async function promoteSessionIfHeartbeat(spaceId: string, sessionId: string, session: SessionCredentials): Promise<void> {
  try {
    const res = await apiFetch<{ metadata?: string }>(`/v1/spaces/${spaceId}/sessions/${sessionId}`, { session });
    const meta = JSON.parse(res.metadata ?? "{}") as Record<string, unknown>;
    if (meta["session_kind"] !== "heartbeat") return;
    delete meta["session_kind"];
    await apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify({ metadata: meta }),
      session,
    });
  } catch {
    // Best-effort — a failed promote just means this session stays filed as a heartbeat one;
    // never blocks the actual message being sent.
  }
}

/** GET /v1/spaces/:spaceId/sessions — the signed-in user's own recent conversations. The
 *  end_user_id filter is applied SERVER-side from verified claims; a client-supplied one is
 *  ignored, so this can only ever return the caller's own sessions. */
export async function listSessions(
  spaceId: string,
  session: SessionCredentials,
  limit = 20,
  kind?: "heartbeat"
): Promise<SessionSummary[]> {
  const res = await apiFetch<{ data?: Array<{ id: string; status: string; created_at: string; updated_at: string; metadata?: string }> }>(
    `/v1/spaces/${spaceId}/sessions?limit=${limit}${kind ? `&kind=${kind}` : ""}`,
    { session }
  );
  return (res.data ?? []).map((row) => {
    let title: string | null = null;
    try {
      title = (JSON.parse(row.metadata ?? "{}") as { title?: string }).title ?? null;
    } catch {
      // A session whose metadata isn't valid JSON still belongs in the list, just unlabeled.
    }
    return { id: row.id, status: row.status, created_at: row.created_at, updated_at: row.updated_at, title };
  });
}

export async function getMessages(spaceId: string, sessionId: string, session: SessionCredentials): Promise<Message[]> {
  // Ask for a deep tail explicitly. The server returns the NEWEST `limit` messages, and this client
  // has no "load older" affordance, so whatever is not in this one response is unreachable in the
  // UI — 200 covers any realistic conversation, where the default of 50 visibly cut history off.
  const res = await apiFetch<{ data?: Message[]; messages?: Message[] } | Message[]>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/messages?limit=200`,
    { session }
  );
  if (Array.isArray(res)) return res;
  return res.data ?? res.messages ?? [];
}

/**
 * Truncate a session's transcript from `fromMessageId` onward (that message included).
 *
 * Editing your last message is a re-ask, and a re-ask should REPLACE the exchange it corrects.
 * Without this the client dropped the old pair from its own array while the server kept it, so
 * the correction looked clean until a reload re-read the transcript and rendered both versions.
 * Best-effort by design: the caller re-asks either way, since losing the new question to a failed
 * cleanup would be worse than briefly showing a stale one.
 */
export async function truncateMessagesFrom(
  spaceId: string,
  sessionId: string,
  fromMessageId: string,
  session: SessionCredentials
): Promise<{ deleted: number }> {
  return apiFetch<{ deleted: number }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/messages?from=${encodeURIComponent(fromMessageId)}`,
    { method: "DELETE", session }
  );
}

/** Model switcher options for one send — both optional, both already validated server-side
 *  against billing-core's ALLOWED_MODELS/MODEL_CAPABILITIES; an invalid pairing 400s rather than
 *  silently running a different config than the user chose. */
export interface RunModelOptions {
  model?: string;
  reasoningEffort?: string;
  /** The escalation-budget dial (billing-core's EffortLevel — "low"/"medium"/"high"/"ultra") —
   *  caps which model any work THIS run delegates (a sub-agent spawn, a consult) is allowed to
   *  use, independent of reasoningEffort (which only tunes the active model's own thinking
   *  depth). Validated server-side against the resolved model before use. */
  effort?: string;
  /** Speed tier (billing-core's SpeedLevel). Faster tiers use pricier providers and bill at their
   *  multiplier; omitted or "standard" means the cheapest reliable providers. */
  speed?: string;
  /** Which project agent (a bare or `${spaceId}:` composite agent_definition id) should handle
   *  this run — the project thread agent switcher's own selection. Omitted for an assistant
   *  session (no second agent to pick) or when the default binding is fine. */
  agentDefinitionId?: string;
  /** The project this run's thread lives in, when there is one — see workspacePrefix() on the
   *  agents worker. Without this the backend can't tell a project thread's run apart from the
   *  Space Assistant's, so EVERY tool a project agent calls (r2-workspace, file-manager, KB,
   *  Memory OS, the project journal, lock) silently falls back to the space-wide scope instead
   *  of this thread's own project — a file the AI creates lands in the wrong workspace, and a
   *  file the person already uploaded (which the upload route DOES scope correctly) becomes
   *  unreadable to the AI, which is looking in the wrong place. Omitted for an assistant session,
   *  which is deliberately space-wide. */
  projectId?: string;
  /** Names of the exact session uploads attached to this turn. The server reconstructs and
   *  authorizes their workspace keys; browser-supplied storage keys are never trusted. */
  uploadNames?: string[];
}

/** Persists just the user's message (no agent run) — used by group threads, where mentionRun
 *  decides which bots reply. Same idempotency/retry behaviour as sendMessage's first half. */
export async function postUserMessage(spaceId: string, sessionId: string, content: string, session: SessionCredentials): Promise<Message> {
  return apiFetch<Message>(`/v1/spaces/${spaceId}/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ role: "user", content, client_message_id: crypto.randomUUID() }),
    session,
    timeoutMs: 30_000,
    retries: 2,
  });
}

export interface MentionRunResult {
  dispatched: Array<{ agent_id: string; final_answer: string | null; error?: string; status: number }>;
  mentioned_count: number;
  group_chain_id?: string;
  originator_user_id?: string;
  reply_count?: number;
  chain_limit_reached?: boolean;
  message?: string;
}

/** Group threads: mentioned members reply; with no mention every member replies in turn.
 *  Replies are persisted server-side as assistant messages carrying agent_id. */
export async function mentionRun(
  spaceId: string,
  sessionId: string,
  input: { text: string; project_id: string; thread_id: string },
  session: SessionCredentials,
): Promise<MentionRunResult> {
  return apiFetch<MentionRunResult>(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/mention-run`, {
    method: "POST",
    body: JSON.stringify(input),
    session,
    timeoutMs: 300_000,
  });
}

/** Persists the user's message, then kicks off an agent run.
 *  `onRetry`, when given, is called on every transient-failure retry attempt (network hiccup or
 *  a 5xx/429 from the gateway) — the caller's hook for showing "Request failed, retrying (x/10)…"
 *  instead of a multi-second silent stall or an immediate, unnecessary error. */
export async function sendMessage(
  spaceId: string,
  sessionId: string,
  content: string,
  session: SessionCredentials,
  modelOptions?: RunModelOptions,
  onRetry?: (attempt: number, max: number) => void
): Promise<{ userMessage: Message; agentRunId: string }> {
  // Minted ONCE, outside the retry loop inside apiFetch, so every retry of this same send carries
  // the same key. apiFetch retries a POST on a network-level throw or a 5xx/429 — and neither
  // proves the server didn't already commit the row (a reset connection or a response lost on the
  // way back both throw here while the write succeeded). Without this the retry wrote a second
  // identical message: invisible live, since the client only renders the one response it finally
  // got, and plainly visible the moment you reload. SpaceDO dedupes on (session_id, this).
  const clientMessageId = crypto.randomUUID();
  const userMessage = await apiFetch<Message>(`/v1/spaces/${spaceId}/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ role: "user", content, client_message_id: clientMessageId }),
    session,
    // The 10 s default aborted sends behind a slow first request ("The server didn't confirm this
    // change"). client_message_id makes retries safe, so allow a longer wait and two retries.
    timeoutMs: 30_000,
    retries: 2,
    ...(onRetry ? { onRetry } : {}),
  });
  // §A1.17 Phase Q: pass `goal` explicitly (the message just persisted above) — the backend
  // will still derive it from the session's latest user message if this is ever omitted, but
  // sending it directly avoids that extra round trip on every single message.
  const agentRun = await apiFetch<{ id?: string; run_id?: string; task_id?: string }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/run`,
    {
      method: "POST",
      body: JSON.stringify({
        session_id: sessionId,
        goal: content,
        ...(modelOptions?.model ? { model: modelOptions.model } : {}),
        ...(modelOptions?.reasoningEffort ? { reasoning_effort: modelOptions.reasoningEffort } : {}),
        ...(modelOptions?.effort ? { effort: modelOptions.effort } : {}),
        ...(modelOptions?.speed && modelOptions.speed !== "standard" ? { speed: modelOptions.speed } : {}),
        ...(modelOptions?.agentDefinitionId ? { agent_definition_id: modelOptions.agentDefinitionId } : {}),
        ...(modelOptions?.projectId ? { project_id: modelOptions.projectId } : {}),
        ...(modelOptions?.uploadNames?.length ? { upload_names: modelOptions.uploadNames } : {}),
        // Tools the open micro-app declared; the bot may call them as app.<name>.
        ...(activeAppTools() ?? {}),
      }),
      session,
      // Starting a run can take well over the 10 s default while the planner admits the model and
      // plans; aborting at 10 s cancelled real runs ("server didn't confirm"). No automatic retry:
      // a timed-out start may still be running, and a retry would start a duplicate run.
      timeoutMs: 120_000,
      retries: 0,
    }
  );
  return { userMessage, agentRunId: agentRun.id ?? agentRun.run_id ?? agentRun.task_id ?? "" };
}

/** Mint a short-lived (60s) single-use stream ticket, then build a stream URL that carries
 *  the ticket instead of the raw nps_ session token — keeps long-lived credentials out of
 *  CF access logs, proxy logs, and browser history. Falls back to the legacy ?session_token=
 *  path if the ticket endpoint is unreachable (e.g. during tests). */
export async function getStreamUrl(spaceId: string, sessionId: string, runId: string, session: SessionCredentials): Promise<string> {
  try {
    const ticket = await apiFetch<{ ticket: string }>(
      `/v1/spaces/${spaceId}/sessions/stream-ticket`,
      { method: "POST", body: JSON.stringify({}), session }
    );
    const params = new URLSearchParams({ stream_ticket: ticket.ticket, end_user_id: session.endUserId });
    return `${API_URL}/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/stream?${params.toString()}`;
  } catch {
    if (session.sessionToken === "cookie") throw new Error("Stream authorization is temporarily unavailable");
    // Legacy fallback: raw session token in URL (logged but functional — used during local dev).
    const params = new URLSearchParams({ session_token: session.sessionToken, end_user_id: session.endUserId });
    return `${API_URL}/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/stream?${params.toString()}`;
  }
}

/**
 * Is anything still running in this conversation?
 *
 * The in-flight run used to be tracked in sessionStorage, which is per-tab by construction — so
 * closing the tab meant the run carried on with nobody watching, and reopening showed a silent
 * transcript with no sign the agent was still working. The server knows, so ask it: this works
 * from a new tab, a different browser, or another device.
 *
 * Returns the steps and partial answer accumulated so far alongside the id, so the caller can
 * paint what it missed immediately and then continue live, rather than starting from blank.
 */
export async function getActiveRun(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials
): Promise<{ active: boolean; run_id?: string; latest_run_id?: string; live_steps?: LiveRunStep[]; partial_answer?: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/active-run`, { session });
}

/**
 * Ask a run to stop.
 *
 * Cooperative cancellation persists a stop request and aborts the active operation signal. The
 * worker checks the request at step boundaries; an in-flight external effect may have completed
 * before interruption, so callers must inspect the final task/run record before retrying.
 */
export async function cancelRun(
  spaceId: string,
  sessionId: string,
  runId: string,
  session: SessionCredentials
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/cancel`, {
    method: "POST",
    session,
  });
}

/** Polling fallback for environments without SSE. `onRetry` — see sendMessage's own doc. */
export async function pollRun(
  spaceId: string,
  sessionId: string,
  runId: string,
  session: SessionCredentials,
  onRetry?: (attempt: number, max: number) => void
): Promise<AgentRun> {
  const res = await apiFetch<{ id: string; status: string; final_answer?: string; partial_answer?: string; error?: string; error_code?: string; live_steps?: LiveRunStep[]; pending_approval?: RunPendingApproval; pending_question?: RunPendingApproval; deferred_approvals?: RunPendingApproval[] }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}`,
    { session, ...(onRetry ? { onRetry } : {}) }
  );
  return {
    id: res.id,
    status: (res.status as AgentRun["status"]) ?? "running",
    ...(res.final_answer !== undefined ? { final_answer: res.final_answer } : {}),
    ...(res.partial_answer !== undefined ? { partial_answer: res.partial_answer } : {}),
    ...(res.error !== undefined ? { error: res.error } : {}),
    ...(res.error_code !== undefined ? { error_code: res.error_code } : {}),
    ...(res.live_steps ? { live_steps: res.live_steps } : {}),
    ...(res.pending_approval ? { pending_approval: res.pending_approval } : {}),
    ...(res.pending_question ? { pending_question: res.pending_question } : {}),
    ...(res.deferred_approvals?.length ? { deferred_approvals: res.deferred_approvals } : {}),
  };
}

export interface TaskStopReceipt {
  id: string;
  task_id: string;
  action: string;
  requested_by: string;
  requested_at: string | number;
  outcome: "stopped" | "already_terminal" | "uncertain" | string;
  detail: string;
}

export interface DurableAgentTask {
  task_id: string;
  space_id: string;
  session_id: string;
  project_id?: string | null;
  status: "queued" | "processing" | "awaiting_approval" | "complete" | "failed" | string;
  result: unknown;
  error: string | null;
  created_at: string;
  /** Elapsed wall time; includes time spent waiting for user approval. */
  elapsed_ms?: number;
  /** Most recent operator stop receipt for this task (MS-07); omitted when none exists. */
  latest_control_receipt?: TaskStopReceipt;
  recovery?: {
    state: "checkpoint_available" | "no_durable_checkpoint" | "scope_mismatch" | "journal_unavailable";
    workflow_status?: string;
    checkpoint?: { sequence: number; step_name: string; recorded_at: number; artifact_sha256_prefix: string; artifact_bytes: number; stale: boolean };
    limitations: string[];
  };
  /** Content-free aggregate; safe to show in a project-wide task list. */
  coordination_summary?: {
    graph_count: number;
    task_count: number;
    statuses: { pending: number; running: number; cancelling?: number; cancelled?: number; verifying?: number; completed: number; failed: number; blocked: number; needs_review: number };
    escalation_count: number;
    fixer_count: number;
    shadow_review_count?: number;
    shadow_uncertain_count?: number;
    verification_passed_count?: number;
    verification_failed_count?: number;
    verification_review_count?: number;
    dispatch_blocked_count?: number;
    decision_budget?: { reserved_credits: number; settled_credits: number; uncertain_calls: number };
    runtime_workers?: Array<{ graph_id?: string; task_id: string; status: "waiting" | "assigned" | "running" | "completed" | "failed" | "cancelled"; verification_status?: "not_required" | "verifying" | "passed" | "failed" | "uncertain" | "review"; capability?: string; queue_position?: number; queue_wait_ms?: number; assigned_at_ms?: number; started_at_ms?: number; execution_ms?: number }>;
  };
  expires_at: string;
}

/** List durable background runs for one authorized conversation. */
export async function listDurableTasks(spaceId: string, session: SessionCredentials, scope: { sessionId?: string | null | undefined; projectId?: string | null | undefined }, cursor?: string | null) {
  const query = new URLSearchParams();
  if (scope.sessionId) query.set("session_id", scope.sessionId);
  if (scope.projectId) query.set("project_id", scope.projectId);
  if (cursor) query.set("cursor", cursor);
  return apiFetch<{ tasks: DurableAgentTask[]; has_more: boolean; next_cursor: string | null }>(`/v1/spaces/${encodeURIComponent(spaceId)}/durable-tasks?${query}`, { session, cache: "no-store" });
}

/** Stop a Project task (owner/admin or Project owner; enforced by the Agents worker). */
export async function stopProjectTask(spaceId: string, projectId: string, taskId: string, session: SessionCredentials) {
  return apiFetch<{ task_id: string; project_id: string; outcome: "stopped" | "already_terminal" | "uncertain"; status: string; receipt: TaskStopReceipt }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/task-stop`,
    { method: "POST", session, body: JSON.stringify({ task_id: taskId }) });
}


// ── Approvals — the things an agent is waiting on you for ────────────────────
//
// A gated action opens a request and does NOT run; the agent parks it and carries on with the
// rest of the task. Until this existed there was no way to answer one from the product at all,
// so every parked action sat until it expired — the feature was real end to end except for the
// one step that needs a person.

export interface PendingApproval {
  id: string;
  run_id: string;
  session_id: string;
  tool_name: string;
  /** JSON string of the arguments the agent wants to run with — shown so a decision is informed. */
  tool_input: string;
  action_description: string;
  status: "pending" | "approved" | "rejected" | "timeout";
  reject_reason: string | null;
  created_at: string;
  expires_at: number;
  kind?: "approval" | "question";
  question?: string | null;
  options_json?: string | null;
  questions_json?: string | null;
  answer?: string | null;
}

/** Every open request in this space. The list is space-wide — the session in the path is only
 *  there because that's where the route lives. */
export async function listApprovals(spaceId: string, session: SessionCredentials): Promise<PendingApproval[]> {
  const res = await apiFetch<{ approvals: PendingApproval[] }>(
    `/v1/spaces/${spaceId}/sessions/inbox/approvals`,
    { session }
  );
  return (res.approvals ?? []).filter((a) => a.status === "pending");
}

/** An approval tagged with its Space — see listAllApprovals's own header for
 *  why this exists. */
export interface PendingApprovalWithSpace extends PendingApproval {
  space_id: string;
  space_name: string;
}

/** Approvals belong to a single Space (HITLApprovalDO is addressed `hitl:{spaceId}`), but the
 *  sidebar badge and Approvals page should cover every Space the user can access, not just the
 *  active one. Otherwise a gated action parked in one Space would be invisible while using
 *  another: no badge and no entry in the approvals list.
 *
 *  A small parallel fan-out is appropriate here because the user can only create a plan-limited
 *  number of Spaces. Launchpad's product root is an account entry point, not a user Space. */
export async function listAllApprovals(
  _productSpaceId: string,
  _productName: string,
  spaces: SpaceSummary[],
  session: SessionCredentials
): Promise<PendingApprovalWithSpace[]> {
  const targets = spaces.map((space) => ({ id: space.id, name: space.name }));
  const results = await Promise.allSettled(
    targets.map(async (t) => {
      const items = await listApprovals(t.id, session);
      return items.map((a) => ({ ...a, space_id: t.id, space_name: t.name }));
    })
  );
  return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}

export async function approveAction(spaceId: string, approvalId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/inbox/approvals/${approvalId}/approve`, { method: "PUT", session });
}

export async function rejectAction(
  spaceId: string,
  approvalId: string,
  reason: string,
  session: SessionCredentials
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/inbox/approvals/${approvalId}/reject`, {
    method: "PUT",
    body: JSON.stringify({ reason }),
    session,
  });
}

/** What handleResumeRun's own continuation pass is called, once it's started — lets the chat
 *  surface attach to it via the SAME pollRun/streamRun machinery an ordinary run uses, instead of
 *  only learning the answer on reload with no activity trail. `resumed_run_id` is null until the
 *  continuation has actually begun (it's recorded the moment it's minted, ahead of it finishing). */
/** Returns an app tool's result to the paused run; the reply names the continuation run once it exists. */
export async function submitAppToolResult(
  spaceId: string,
  sessionId: string,
  callId: string,
  result: AppToolResult,
  session: SessionCredentials
): Promise<{ resumed_run_id: string | null }> {
  const res = await apiFetch<{ resumed_run_id?: string | null }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/app-tools/results`,
    { method: "POST", body: JSON.stringify({ call_id: callId, ...result }), session, timeoutMs: 30_000, retries: 0 }
  );
  return { resumed_run_id: res.resumed_run_id ?? null };
}

export async function getApprovalResumeStatus(
  spaceId: string,
  approvalId: string,
  session: SessionCredentials
): Promise<{ resumed_run_id: string | null; resume_status: string | null }> {
  const res = await apiFetch<{ resumed_run_id?: string | null; resume_status?: string | null }>(
    `/v1/spaces/${spaceId}/sessions/inbox/approvals/${approvalId}`,
    { session }
  );
  return { resumed_run_id: res.resumed_run_id ?? null, resume_status: res.resume_status ?? null };
}

// ── Notifications — what the assistant/its agents surface for a human to see ─
//
// Distinct from approvals: a notification doesn't necessarily need a decision (a run failed, a
// connector needs setup) — it just needs to be SEEN. Reading the list here does not mark
// anything read; call markNotificationRead explicitly (mirrors the approvals inbox's own
// explicit approve/reject, not an implicit "viewed it" side effect).

export interface AppNotification {
  id: string;
  space_id: string;
  project_id: string | null;
  kind: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  source_agent_id: string | null;
  related_id: string | null;
  status: "unread" | "read";
  read_at: string | null;
  delivered_at: string | null;
  created_at: string;
}

export async function listNotifications(
  spaceId: string,
  session: SessionCredentials,
  opts?: { status?: "unread" | "read"; limit?: number; projectId?: string | null | undefined }
): Promise<AppNotification[]> {
  const params = new URLSearchParams();
  if (opts?.status) params.set("status", opts.status);
  if (opts?.projectId) params.set("project_id", opts.projectId);
  params.set("limit", String(opts?.limit ?? 50));
  const res = await apiFetch<{ data: AppNotification[] }>(
    `/v1/spaces/${spaceId}/notifications?${params.toString()}`,
    { session }
  );
  return res.data ?? [];
}

export async function markNotificationRead(spaceId: string, notificationId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/notifications`, {
    method: "POST",
    body: JSON.stringify({ action: "mark_read", notification_id: notificationId }),
    session,
  });
}

export interface BrowserPushConfig { enabled: boolean; publicKey?: string }
export async function getBrowserPushConfig(spaceId: string, session: SessionCredentials): Promise<BrowserPushConfig> {
  return apiFetch<BrowserPushConfig>(`/v1/spaces/${spaceId}/push-notifications`, { session });
}
export async function saveBrowserPushSubscription(spaceId: string, subscription: PushSubscriptionJSON, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/push-notifications`, {
    method: "PUT", body: JSON.stringify({ subscription }), session,
  });
}
export async function removeBrowserPushSubscription(spaceId: string, endpoint: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/push-notifications`, {
    method: "DELETE", body: JSON.stringify({ endpoint }), session,
  });
}

// Per-user notification preferences in one Space (Activity page): which browser alerts are pushed,
// quiet hours, and the in-app daily digest. Defaults (nothing saved) push every alert.
export type NotificationAlertKind = "decision" | "failure" | "sign_in" | "credits" | "routine";
export interface NotificationPreferences {
  alerts: Record<NotificationAlertKind, boolean>;
  quiet_hours: { enabled: boolean; start: string; end: string };
  digest: { enabled: boolean; time: string; channel: "in_app" };
  timezone: string;
}
export interface NotificationPreferencesResponse {
  preferences: NotificationPreferences;
  stored: boolean;
  digest_channels: Array<NotificationPreferences["digest"]["channel"]>;
}
export interface NotificationPreferencesUpdate {
  alerts?: Partial<Record<NotificationAlertKind, boolean>>;
  quiet_hours?: Partial<NotificationPreferences["quiet_hours"]>;
  digest?: Partial<NotificationPreferences["digest"]>;
  timezone?: string;
}
export async function getNotificationPreferences(spaceId: string, session: SessionCredentials): Promise<NotificationPreferencesResponse> {
  return apiFetch<NotificationPreferencesResponse>(`/v1/spaces/${spaceId}/notification-preferences`, { session });
}
export async function saveNotificationPreferences(
  spaceId: string,
  update: NotificationPreferencesUpdate,
  session: SessionCredentials
): Promise<NotificationPreferencesResponse> {
  return apiFetch<NotificationPreferencesResponse>(`/v1/spaces/${spaceId}/notification-preferences`, {
    method: "PUT", body: JSON.stringify(update), session,
  });
}

// ── Context-window usage (§A1.27) ────────────────────────────────────────────

export interface ContextUsageBreakdown {
  key: string;
  label: string;
  tokens: number;
  estimated: boolean;
}

export interface ContextUsage {
  current_tokens: number;
  estimation_method?: string;
  /** False when the Spaces response could provide only a partial transcript page. */
  transcript_complete?: boolean;
  model: string;
  model_window: number;
  percent_full: number;
  /** Step 1: per-category breakdown for the Stats-tab segmented bar (conversation/overhead/free). */
  breakdown?: ContextUsageBreakdown[];
  daily_used: number | null;
  daily_limit: number | null;
  weekly_used: number | null;
  weekly_limit: number | null;
  monthly_used: number | null;
  monthly_limit: number | null;
}

export async function getContextUsage(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials,
  model?: string
): Promise<ContextUsage> {
  const qs = model ? `?model=${encodeURIComponent(model)}` : "";
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/context-usage${qs}`, { session });
}

/** Client-driven pre-send compaction — call when getContextUsage's percent_full crosses a
 *  threshold (the shell UI uses 85%, matching the compaction hook's own documented default). */
export async function compactSession(spaceId: string, sessionId: string, session: SessionCredentials): Promise<{ ok: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/compact`, { method: "POST", body: JSON.stringify({}), session });
}

// ── Projects ───────────────────────────────────────────────────────────────

export interface Project {
  id: string;
  name: string;
  /** "space" marks the Space bot: the auto-created, undeletable project whose bot has
   *  Space-wide reach (it replaced the projectless Space Assistant). */
  role?: "space" | null;
  description?: string;
  status: string;
  default_agent_id: string | null;
  max_threads: number;
  allowed_agent_ids: string[] | null;
  created_at: string;
  created_by?: string | null;
  last_activity_at?: string | null;
  bot_paused?: boolean | 0 | 1;
  bot_paused_at?: string | null;
  bot_paused_by?: string | null;
  viewer_can_pause?: boolean;
  viewer_can_change_avatar?: boolean;
  // Project kinds select interaction layout; domain capabilities come from templates/extensions.
  kind?: ProjectKind;
  external_channel_profile?: number | boolean;
  viewport_config?: { component?: string; resourceId?: string; canvasPrimary?: boolean; copilotPlacement?: string; mount?: string; tab?: string };
  execution_ceiling?: number;
  daily_spend_cap_credits?: number;
  external_daily_message_cap?: number;
  channel_config?: Record<string, unknown>;
  visibility?: "public" | "private";
  /** Stable optional per-Bot avatar selection; absent/null keeps the legacy initials avatar. */
  avatar_key?: string | null;
}

export async function setProjectAvatar(spaceId: string, projectId: string, avatarKey: string, session: SessionCredentials): Promise<{ project_id: string; avatar_key: string }> {
  const saved = await apiFetch<{ project_id: string; avatar_key: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/avatar`, {
    method: "PUT", session, body: JSON.stringify({ avatar_key: avatarKey }),
  });
  notifyBotListChanged({ spaceId, viewerId: session.endUserId, avatar: { botId: saved.project_id, key: saved.avatar_key } });
  return saved;
}

export async function listProjects(spaceId: string, session: SessionCredentials, options?: { includeSubspaces?: boolean }): Promise<Project[]> {
  const res = await apiFetch<{ data: Project[]; count: number }>(`/v1/spaces/${spaceId}/projects${options?.includeSubspaces ? "?include_subspaces=1" : ""}`, { session });
  return res.data;
}

export async function saveWorkflowPlanDraft(spaceId: string, projectId: string, session: SessionCredentials, input: { path: string; plan: { schemaVersion: "1.0"; steps: Array<{ id: string; operation: string; args: Record<string, unknown> }> } }) {
  return apiFetch<{ saved: boolean; path: string; digest: string; bytes: number }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/workflows/plan`,
    { method: "POST", session, body: JSON.stringify(input) },
  );
}

export interface ProjectStewardReview {
  project_id: string;
  project_name: string;
  recommendation: "inspect_routine" | "review_blocked_work" | "inspect_extension_health" | "owner_check_in";
  confidence: "low" | "high";
  priority: number;
  evidence: Array<{ kind: "routine_failures" | "blocked_tasks" | "connection_failures" | "inactivity" | "pending_tasks" | "active_extensions"; count?: number; days?: number; last_activity_at?: string | null }>;
  review_key: string;
  decision?: { action: "acknowledge"; actor_id: string; note: string | null; created_at: number };
}

/** Advisory-only, deterministic portfolio signals. No lifecycle changes are performed. */
export async function listProjectStewardReviews(spaceId: string, session: SessionCredentials): Promise<ProjectStewardReview[]> {
  const res = await apiFetch<{ data: ProjectStewardReview[] }>(`/v1/spaces/${spaceId}/project-steward/reviews`, { session });
  return res.data;
}

export async function recordProjectStewardDecision(spaceId: string, session: SessionCredentials, input: {
  projectId: string; reviewKey: string; recommendation: ProjectStewardReview["recommendation"];
  action: "acknowledge" | "snooze" | "dismiss"; note?: string;
}): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/project-steward/reviews/decision`, { method: "POST", session,
    body: JSON.stringify({ project_id: input.projectId, review_key: input.reviewKey, recommendation: input.recommendation,
      action: input.action, ...(input.note ? { note: input.note } : {}) }) });
}

export interface ProjectDepartment {
  id: string;
  name: string;
  status: string;
  created_at: string;
  is_primary: number;
}

export interface DepartmentOption {
  id: string;
  parent_id: string | null;
  name: string;
  status: string;
  depth: number;
  /** Current lead (an active Space member), or null/absent when none is set. */
  lead_end_user_id?: string | null;
}

/** Owner/admin: set or clear (null) a subspace's lead. The lead must be a member of the Space. */
export async function setDepartmentLead(spaceId: string, departmentId: string, leadEndUserId: string | null, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces/${encodeURIComponent(departmentId)}`, {
    method: "PATCH", body: JSON.stringify({ lead_end_user_id: leadEndUserId }), session,
  });
}

export async function listDepartments(spaceId: string, session: SessionCredentials): Promise<DepartmentOption[]> {
  const result = await apiFetch<{ data: DepartmentOption[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces`, { session, cache: "no-store" });
  return result.data;
}

export async function createDepartment(spaceId: string, name: string, session: SessionCredentials): Promise<DepartmentOption> {
  return apiFetch<DepartmentOption>(`/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces`, {
    method: "POST", body: JSON.stringify({ name }), session,
  });
}

export async function listProjectDepartments(spaceId: string, projectId: string, session: SessionCredentials): Promise<ProjectDepartment[]> {
  const result = await apiFetch<{ data: ProjectDepartment[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/sub-spaces`, { session, cache: "no-store" });
  return result.data;
}

export async function listDepartmentProjects(spaceId: string, departmentId: string, session: SessionCredentials): Promise<Project[]> {
  const result = await apiFetch<{ data: Project[]; count: number }>(`/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces/${encodeURIComponent(departmentId)}/projects`, { session, cache: "no-store" });
  return result.data;
}

export interface SubspaceBlackboardRoute {
  route_id: string;
  source_subspace_id: string;
  target_subspace_id: string;
  allow_reply: boolean;
  route_revision: number;
  can_manage: boolean;
}

export interface SubspaceBlackboardMessage {
  id: string;
  routeId: string;
  sourceSubspaceId: string;
  targetSubspaceId: string;
  senderSubspaceId: string;
  senderId: string;
  kind: "finding" | "artifact" | "question" | "blocker" | "risk" | "completion" | "verification";
  text: string;
  createdAt: string;
  replyTo?: string;
  resource_ref?: { type: "knowledge_document"; target_space_id: string; document_id: string };
}

export interface SubspaceResourceDocument {
  id: string;
  title: string;
  source_url: string | null;
  content: string;
}

export async function listSubspaceBlackboardRoutes(spaceId: string, departmentId: string, session: SessionCredentials): Promise<SubspaceBlackboardRoute[]> {
  const result = await apiFetch<{ routes: SubspaceBlackboardRoute[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/subspace-blackboard/routes?subspace_id=${encodeURIComponent(departmentId)}`,
    { session, cache: "no-store" },
  );
  return result.routes;
}

export async function createSubspaceBlackboardRoute(spaceId: string, input: {
  id: string; sourceSubspaceId: string; targetSubspaceId: string; allowedKinds: string[]; allowReply: boolean;
}, session: SessionCredentials): Promise<{ route_id: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/subspace-blackboard/routes`, {
    method: "POST", session,
    body: JSON.stringify({ id: input.id, source_subspace_id: input.sourceSubspaceId, target_subspace_id: input.targetSubspaceId,
      allowed_kinds: input.allowedKinds, allow_reply: input.allowReply }),
  });
}

export async function revokeSubspaceBlackboardRoute(spaceId: string, routeId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/subspace-blackboard/routes/${encodeURIComponent(routeId)}/revoke`, { method: "POST", session });
}

export async function listSubspaceBlackboardMessages(spaceId: string, departmentId: string, routeId: string, session: SessionCredentials): Promise<SubspaceBlackboardMessage[]> {
  const result = await apiFetch<{ messages: SubspaceBlackboardMessage[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces/${encodeURIComponent(departmentId)}/blackboard?route_id=${encodeURIComponent(routeId)}`,
    { session, cache: "no-store" },
  );
  return result.messages;
}

export async function openSubspaceResource(spaceId: string, routeId: string, messageId: string, session: SessionCredentials): Promise<SubspaceResourceDocument> {
  const result = await apiFetch<{ document: SubspaceResourceDocument }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/subspace-blackboard/resource?route_id=${encodeURIComponent(routeId)}&message_id=${encodeURIComponent(messageId)}`,
    { session, cache: "no-store" },
  );
  return result.document;
}

export interface SubspaceRouteProposal {
  id: string; blueprint_id: string;
  source_subspace_id: string; source_subspace_name: string;
  target_subspace_id: string; target_subspace_name: string;
  allowed_kinds: string[]; allow_reply: boolean; status: string; created_at: string;
}

export async function listSubspaceRouteProposals(spaceId: string, session: SessionCredentials): Promise<SubspaceRouteProposal[]> {
  const result = await apiFetch<{ proposals: SubspaceRouteProposal[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/subspace-route-proposals`,
    { session, cache: "no-store" },
  );
  return result.proposals;
}

export function decideSubspaceRouteProposal(spaceId: string, body: { id: string; decision: "approve" | "dismiss"; route_id?: string },
  session: SessionCredentials): Promise<{ id: string; status: string; route_id?: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/subspace-route-proposals/decide`, {
    method: "POST", session, body: JSON.stringify(body), cache: "no-store",
  });
}

export async function publishSubspaceBlackboardMessage(spaceId: string, departmentId: string, input: {
  routeId: string; id: string; kind: SubspaceBlackboardMessage["kind"]; text: string; replyTo?: string;
}, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces/${encodeURIComponent(departmentId)}/blackboard`, {
    method: "POST", session,
    body: JSON.stringify({ route_id: input.routeId, id: input.id, kind: input.kind, text: input.text,
      ...(input.replyTo ? { reply_to: input.replyTo } : {}) }),
  });
}

export async function publishSubspaceBlackboardBroadcast(spaceId: string, departmentId: string, input: {
  id: string; routeIds: string[]; kind: SubspaceBlackboardMessage["kind"]; text: string;
}, session: SessionCredentials): Promise<{ id: string; messages: SubspaceBlackboardMessage[]; deduplicated?: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/sub-spaces/${encodeURIComponent(departmentId)}/blackboard/broadcast`, {
    method: "POST", session,
    body: JSON.stringify({ id: input.id, route_ids: input.routeIds, kind: input.kind, text: input.text }),
  });
}

export async function associateProjectDepartment(spaceId: string, projectId: string, departmentId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/sub-spaces`, {
    method: "POST", body: JSON.stringify({ subspace_id: departmentId }), session,
  });
}

export async function detachProjectDepartment(spaceId: string, projectId: string, departmentId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/sub-spaces/${encodeURIComponent(departmentId)}`, { method: "DELETE", session });
}

/** Create a generic project. Domain-specific capabilities arrive through installed extensions. */
export async function createProject(
  spaceId: string,
  session: SessionCredentials,
  name: string,
  description?: string,
  kind: ProjectKind = "DualPane"
): Promise<Project> {
  return apiFetch(`/v1/spaces/${spaceId}/projects`, {
    method: "POST",
    body: JSON.stringify({ name, ...(description ? { description } : {}), ...(kind ? { kind } : {}) }),
    session,
  });
}

/** Ordinary Hire-a-bot flow. Its Project kind and Live Plan canvas configuration are selected by
 *  the Spaces worker, never by this public Product-session request. */
export async function createBotProject(
  spaceId: string,
  session: SessionCredentials,
  name: string,
  description?: string,
): Promise<Project> {
  const bot = await apiFetch<Project & { created?: boolean }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects`, {
    method: "POST",
    body: JSON.stringify({ name, ...(description ? { description } : {}) }),
    session,
  });
  notifyBotListChanged({ spaceId, viewerId: session.endUserId, ...(bot.created ? { created: { ...bot, ...(description ? { description } : {}) } } : {}) });
  return bot;
}

/** One call, fully configured — the project row (kind, execution ceiling, spend cap, agent
 *  binding) plus its starter rules/scheduled jobs, from any entry in the manifest's
 *  `project_template_catalog`. The same mechanism a business's own onboarding already uses. */
export async function createProjectFromTemplate(
  spaceId: string,
  session: SessionCredentials,
  templateId: string,
  name?: string
): Promise<{ project_id: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/from-template`, {
    method: "POST",
    body: JSON.stringify({ template_id: templateId, ...(name ? { name } : {}) }),
    session,
  });
}

export async function getProject(spaceId: string, projectId: string, session: SessionCredentials): Promise<Project> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${projectId}`, { session });
}

export interface ProjectUsageBreakdown {
  event_type: string;
  unit: string;
  payer_kind: string;
  installation_id: string | null;
  provider: string | null;
  connector_provider: string | null;
  event_count: number;
  quantity: number;
  cost_credits: number | null;
  unpriced_event_count: number;
}

export interface ProjectUsageSummary {
  project_id: string;
  space_id: string;
  days: number;
  cost_credits: number;
  event_count: number;
  unpriced_event_count: number;
  breakdown: ProjectUsageBreakdown[];
}

export function getProjectUsageSummary(spaceId: string, projectId: string, session: SessionCredentials, days = 30) {
  const query = new URLSearchParams({ days: String(days) });
  return apiFetch<ProjectUsageSummary>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/usage?${query}`, { session, cache: "no-store" });
}

// WS-4.2: surfaces the already-built rich project config (customer_bot kind, execution ceiling,
// spend cap, max threads, agent bindings) — PATCH succeeds for an admin/owner in the target
// business (or fails 403, same "identity here, authorization there" pattern as every other
// business-scoped route; the UI surfaces that error rather than pre-computing role).
export async function updateProject(
  spaceId: string,
  projectId: string,
  session: SessionCredentials,
  patch: Partial<{
    name: string;
    description: string;
    kind: string;
    execution_ceiling: number;
    daily_spend_cap_credits: number;
    external_daily_message_cap: number;
    max_threads: number;
    default_agent_id: string | null;
    allowed_agent_ids: string[] | null;
  }>
): Promise<Project> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${projectId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
    session,
  });
}

export interface ProjectWorkspaceCleanupResult {
  archived: true;
  erased: boolean;
  hasMore: boolean;
  nextCursor?: string;
  providerConnectionsDeleted: false;
  providerDeletion?: { queued: number; pending: number; unresolved: number };
}

export interface ProjectWorkspaceCleanupStatusItem {
  projectId: string;
  status: "pending" | "cleaning" | "complete";
  phase: "legacy" | "bridge" | "complete";
  cleanupPage: number;
  jurisdiction: "global" | "eu";
  requestedAt: string;
  updatedAt: string;
  completedAt?: string;
  providerDeletion: { total: number; deleted: number; pending: number; unresolved: number };
}

/** Owner/admin-confirmed, retryable archive and project workspace cleanup. Provider connections
 * and Space-shared extension installs are outside this project-scoped operation. */
export async function archiveAndCleanupProjectWorkspace(
  spaceId: string,
  projectId: string,
  session: SessionCredentials,
  cursor?: string,
): Promise<ProjectWorkspaceCleanupResult> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE", session,
    body: JSON.stringify({ confirm: true, ...(cursor ? { cursor } : {}) }),
  });
}

/** Owner/admin-only bounded cleanup receipts for exact generated Project IDs. */
export async function getProjectWorkspaceCleanupStatus(
  spaceId: string,
  projectIds: string[],
  session: SessionCredentials,
): Promise<{ items: ProjectWorkspaceCleanupStatusItem[] }> {
  if (projectIds.length > 256) throw new Error("workspace_cleanup_status_scope_too_large");
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/workspace-cleanup-status`, {
    method: "POST", session,
    body: JSON.stringify({ projectIds }),
    cache: "no-store",
  });
}

// ── Business-wide BYOK LLM keys (step 28) ────────────────────────────────────

/** Which BYOK providers this business has a key configured for. Never carries the key value. */
export interface ByokProviderStatus {
  provider: string;
  configured: boolean;
  active_key_id?: string | null;
  keys: ByokKeyMetadata[];
}

/** Submit the answer to a planner questionnaire and resume the suspended run. */
export async function answerQuestion(
  spaceId: string,
  questionId: string,
  answer: string,
  session: SessionCredentials
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/inbox/approvals/${questionId}/answer`, {
    method: "PUT",
    body: JSON.stringify({ answer }),
    session,
  });
}

export interface ByokKeyMetadata {
  id: string;
  label: string;
  created_at?: string;
  active: boolean;
}

export interface OpenRouterModelCandidate {
  id: string;
  model: string;
  name: string;
  contextLength?: number;
  promptPriceUsdPerToken?: number;
  completionPriceUsdPerToken?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedParameters?: string[];
}

export interface OpenRouterModelRecommendation {
  category: "general_text" | "vision_input" | "long_context" | "lower_published_cost";
  label: string;
  candidates: OpenRouterModelCandidate[];
  evidence: string;
}

export interface DomainGlossaryEntry { term: string; meaning: string; locale: string; notes?: string }
export async function getDomainGlossary(spaceId: string, session: SessionCredentials): Promise<DomainGlossaryEntry[]> {
  const result = await apiFetch<{ entries: DomainGlossaryEntry[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/domain-glossary`, { session });
  return result.entries;
}
export async function putDomainGlossary(spaceId: string, session: SessionCredentials, entry: DomainGlossaryEntry): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/domain-glossary`, { method: "POST", session, body: JSON.stringify(entry) });
}
export async function deleteDomainGlossary(spaceId: string, session: SessionCredentials, term: string, locale: string): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/domain-glossary?term=${encodeURIComponent(term)}&locale=${encodeURIComponent(locale)}`, { method: "DELETE", session });
}

/** GET /v1/spaces/:spaceId/llm-byok — which providers are wired (member+). */
export async function getByokStatus(spaceId: string, session: SessionCredentials): Promise<ByokProviderStatus[]> {
  const res = await apiFetch<{ providers: ByokProviderStatus[] }>(`/v1/spaces/${spaceId}/llm-byok`, { session });
  return res.providers;
}

/** Fetch the public OpenRouter model catalog after the selected Space key is validated. Catalog
 * membership is not a promise that the key can invoke a particular model. */
export async function getOpenRouterModels(spaceId: string, session: SessionCredentials): Promise<{
  configured: boolean; key_validated?: boolean; availability_note?: string; active_model?: string | null; models: OpenRouterModelCandidate[]; recommendations?: OpenRouterModelRecommendation[];
}> {
  return apiFetch(`/v1/spaces/${spaceId}/llm-byok/models`, { session });
}

/** Owner-confirmed activation runs a fixed one-token preflight with the selected Space BYOK key
 * before changing the active model. */
export async function activateOpenRouterModel(spaceId: string, session: SessionCredentials, model: string): Promise<{ model: string; activated: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/llm-byok/models/activate`, {
    method: "POST", session, body: JSON.stringify({ model, preflight_confirmed: true }),
  });
}

/** PUT — store a business's own provider key (admin). The key is vaulted, never returned again. */
export async function setByokKey(
  spaceId: string,
  session: SessionCredentials,
  provider: string,
  key: string,
  label?: string,
): Promise<ByokKeyMetadata> {
  return apiFetch<ByokKeyMetadata>(`/v1/spaces/${spaceId}/llm-byok`, {
    method: "PUT",
    body: JSON.stringify({ provider, key, ...(label?.trim() ? { label: label.trim() } : {}) }),
    session,
  });
}

/** POST — make one of several stored keys for a provider the active key (admin). */
export async function selectByokKey(
  spaceId: string,
  session: SessionCredentials,
  provider: string,
  keyId: string,
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/llm-byok/select`, {
    method: "POST",
    body: JSON.stringify({ provider, key_id: keyId }),
    session,
  });
}

/** POST — remove one stored key (admin). */
export async function deleteByokKey(
  spaceId: string,
  session: SessionCredentials,
  provider: string,
  keyId?: string,
): Promise<void> {
  if (keyId) {
    await apiFetch(`/v1/spaces/${spaceId}/llm-byok/remove`, {
      method: "POST",
      body: JSON.stringify({ provider, key_id: keyId }),
      session,
    });
    return;
  }
  // Compatibility for callers that still remove the single legacy provider key.
  await apiFetch(`/v1/spaces/${spaceId}/llm-byok/${provider}`, { method: "DELETE", session });
}

// ── Threads ────────────────────────────────────────────────────────────────

export interface ThreadSummary {
  id: string;
  space_id: string;
  project_id: string | null;
  title: string | null;
  status: string;
  thread_kind: string;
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
const spaceBotCache = new Map<string, Promise<Project>>();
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
  manifest: { id?: string; name?: string; declaredPermissions?: string[]; capabilityRequirements?: string[]; resourceRequirements?: ProjectExtensionResourceRequirement[]; settingsSchema?: import("@naelao/agent-sdk").ExtensionSettingsSchema; settingsActivation?: "owner_publish"; containers?: Array<{ id?: string }>; bundle?: { id?: string; version?: string; primitives?: Array<{ kind?: string; id?: string; name?: string; scope?: string; gadgetReads?: Array<{ gadgetId: string; tables: string[] }>; businessActions?: Array<{ id: string }> }> } };
}
export async function listContainerInstallations(spaceId: string, session: SessionCredentials, projectId?: string, includeDisabled = false) {
  const params = new URLSearchParams();
  if (projectId) params.set("project_id", projectId);
  if (includeDisabled) params.set("include_disabled", "1");
  const query = params.size ? `?${params}` : "";
  return apiFetch<{ installations: ContainerInstallation[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/container-installations${query}`, { session });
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
function managedRuntimeProfilePath(spaceId: string, projectId: string, installationId: string, containerId: string) {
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
function sidecarRuntimeExecutionProfilePath(spaceId: string, projectId: string, installationId: string, containerId: string) {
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
function projectComputeAdmissionsPath(spaceId: string, projectId: string) {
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
function projectMainRuntimeProfilePath(spaceId: string, projectId: string) {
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
function projectMainPrivateStatePath(spaceId: string, projectId: string) {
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
function projectMainRestartRecipesPath(spaceId: string, projectId: string) {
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
function workspaceRetentionPath(spaceId: string, projectId: string) {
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
  id: string; kind: "structured_data" | "objects" | "jobs" | "knowledge"; apiVersion?: string; scope: string;
  binding?: { gadgetId: string; tables: string[] } | { workflowIds: string[] } | { publicationIds: string[] };
  operations: Array<{ id: string; input?: unknown; output?: unknown; idempotency?: string; meteringUnit?: string }>;
}
/** Requirements with an owner grant-review flow. A declaration alone never enables a host adapter. */
export function hasReviewableProjectExtensionResources(requirements: ProjectExtensionResourceRequirement[] | undefined): boolean {
  return (requirements ?? []).some(requirement => requirement.kind === "structured_data" || requirement.kind === "objects" || requirement.kind === "jobs" || requirement.kind === "knowledge");
}
export function projectExtensionSetupStatusLabel(status: string, requirements: ProjectExtensionResourceRequirement[] | undefined) {
  if (status === "active") return "enabled" as const;
  if (status === "staging") return hasReviewableProjectExtensionResources(requirements) ? "resource approval required" as const : "setup incomplete" as const;
  return "paused" as const;
}
export interface ProjectExtensionResourceGrant {
  requirement_id: string; manifest_sha256: string; resource_sha256: string; installation_generation: number;
  operations: string[]; tables: string[]; status: "approved" | "revoked"; revision: number;
  installed_by?: string; approved_by?: string; approved_at?: string; updated_by?: string; updated_at?: string;
  revoked_by?: string | null; revoked_at?: string | null;
}
export interface ProjectExtensionResourceGrantSnapshot {
  installation: { instance_id: string; extension_id: string; tenant_id: string; space_id: string; project_id: string;
    scope: "PROJECT_BOUND"; status: string; generation: number; installed_by: string; manifest_sha256: string; release_version: string };
  requirements: Array<{ requirement_id: string; kind: "structured_data" | "objects" | "jobs" | "knowledge"; scope: string; gadget_id: string | null;
    requested_tables: string[]; requested_workflows: string[]; requested_publications?: string[];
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
function projectExtensionResourceGrantsPath(spaceId: string, projectId: string, instanceId: string) {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(instanceId)}/resource-grants`;
}
export function getProjectExtensionResourceGrants(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials) {
  return apiFetch<ProjectExtensionResourceGrantSnapshot>(projectExtensionResourceGrantsPath(spaceId, projectId, instanceId), { session, cache: "no-store" });
}
export function getProjectExtensionResourceUsage(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials) {
  return apiFetch<ProjectExtensionResourceUsageSnapshot>(`${projectExtensionResourceGrantsPath(spaceId, projectId, instanceId)}/usage`, { session, cache: "no-store" });
}
export function approveProjectExtensionResourceGrant(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials,
  input: { requirement_id: string; expected_revision: number; operations: string[]; tables: string[] }) {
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

export function callProjectExtensionCanvasGadgetRead(spaceId: string, projectId: string, installationId: string, canvasId: string, gadgetId: string, session: SessionCredentials, request: { operation: "list" | "get"; table: string; id?: string; limit?: number }) {
  const query = new URLSearchParams({ operation: request.operation, table: request.table });
  if (request.id !== undefined) query.set("id", request.id);
  if (request.limit !== undefined) query.set("limit", String(request.limit));
  return apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/canvases/${encodeURIComponent(canvasId)}/gadgets/${encodeURIComponent(gadgetId)}/records?${query}`, { session, cache: "no-store" });
}

/** AVOS plan step 5 — the capability-firewall archetype presets a custom agent can opt into. */
export interface ArchetypePreset {
  role: string;
  label: string;
  description: string;
  allowedScripts: string[];
}
export async function listArchetypes(spaceId: string, session: SessionCredentials): Promise<ArchetypePreset[]> {
  const res = await apiFetch<{ archetypes: ArchetypePreset[] }>(`/v1/spaces/${spaceId}/archetypes`, { session });
  return res.archetypes ?? [];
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

// ── Space Assistant surface (WS-2) — read-only panels, all pure consumers of existing backends ──

export interface AssistantPolicy {
  approval_mode: "always_ask" | "gate_unless_listed" | "gate_listed" | "yolo";
  auto_approved_actions: string[];
  /** Actions that always ask, even in yolo; overrides auto-approve. "Bash" is trusted unless listed. */
  ask_before_actions?: string[];
}

export async function getAssistantPolicy(spaceId: string, session: SessionCredentials): Promise<AssistantPolicy> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant-policy`, { session });
}

export async function getAttachmentOcrSettings(spaceId: string, session: SessionCredentials): Promise<{ enabled: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant/attachment-ocr`, { session });
}

export async function updateAttachmentOcrSettings(spaceId: string, session: SessionCredentials, enabled: boolean): Promise<{ enabled: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant/attachment-ocr`, { method: "PATCH", body: JSON.stringify({ enabled }), session });
}

export async function getVideoFrameAnalysisSettings(spaceId: string, session: SessionCredentials): Promise<{ enabled: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant/video-frame-analysis`, { session });
}

export async function updateVideoFrameAnalysisSettings(spaceId: string, session: SessionCredentials, enabled: boolean): Promise<{ enabled: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant/video-frame-analysis`, { method: "PATCH", body: JSON.stringify({ enabled }), session });
}

// item 79: a business admin can now change their OWN business's guided/autonomous policy — this
// was previously a builder-dashboard-only write (the route 403'd every product_end_user caller
// outright). Not exposed for a plain member — the caller composing the request enforces that in
// the UI, and requireSpaceMembership enforces it for real on the backend either way.
export async function updateAssistantPolicy(
  spaceId: string,
  session: SessionCredentials,
  patch: Partial<AssistantPolicy>
): Promise<AssistantPolicy> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant-policy`, { method: "PATCH", body: JSON.stringify(patch), session });
}

/** "Always approve": add the action to the space's auto-approved list AND drop it from
 *  ask_before_actions in one PATCH (ask_before_actions overrides auto-approve, so leaving it
 *  would make "always" untrue). Read-modify-write; throws when the caller isn't an admin. */
export async function alwaysApproveAction(spaceId: string, actionName: string, session: SessionCredentials): Promise<AssistantPolicy> {
  const policy = await getAssistantPolicy(spaceId, session);
  const auto = policy.auto_approved_actions ?? [];
  const ask = policy.ask_before_actions ?? [];
  if (auto.includes(actionName) && !ask.includes(actionName)) return policy;
  return updateAssistantPolicy(spaceId, session, {
    auto_approved_actions: auto.includes(actionName) ? auto : [...auto, actionName],
    ask_before_actions: ask.filter((a) => a !== actionName),
  });
}

// item 79: which model this business's assistant/agents run on — a business-scoped counterpart
// to the dashboard's own product-level model picker (Configuration tab), reachable by whoever
// actually owns the business rather than only the platform builder account.
export async function updateModelConfig(
  spaceId: string,
  session: SessionCredentials,
  model: string,
  effort?: string
): Promise<{ model: string; effort?: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/model-config`, {
    method: "PATCH",
    body: JSON.stringify({ model, ...(effort ? { effort } : {}) }),
    session,
  });
}

/** PATCH model-config for one media model (sttModel, ttsModel, visionModel, embeddingModel,
 *  knowledgeEmbeddingModel); null returns the slot to its default. A 400 `invalid_model` names the field. */
export async function setMediaModel(
  spaceId: string,
  session: SessionCredentials,
  field: "sttModel" | "ttsModel" | "visionModel" | "embeddingModel" | "knowledgeEmbeddingModel",
  model: string | null,
): Promise<Record<string, string | null>> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/model-config`, {
    method: "PATCH",
    body: JSON.stringify({ [field]: model }),
    session,
  });
}

/** PATCH model-config, toggle only: "Use my own OpenRouter key (BYOK)". Owner/admin. */
export async function setUseOwnOpenRouterKey(
  spaceId: string,
  session: SessionCredentials,
  enabled: boolean,
): Promise<{ model?: string; use_own_openrouter_key: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/model-config`, {
    method: "PATCH",
    body: JSON.stringify({ use_own_openrouter_key: enabled }),
    session,
  });
}

export interface MemoryFact {
  key: string;
  category: string;
  value: unknown;
  confidence: number;
  id?: string;
  deletable?: boolean;
  source?: string;
}

export async function getAssistantMemory(spaceId: string, session: SessionCredentials): Promise<MemoryFact[]> {
  const res = await apiFetch<{ entries: MemoryFact[]; count: number }>(`/v1/spaces/${spaceId}/assistant/memory`, { session });
  return res.entries;
}

export async function deleteAssistantMemory(spaceId: string, category: string, id: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/assistant/memory/${encodeURIComponent(category)}/${encodeURIComponent(id)}`, { method: "DELETE", session });
}

export interface ScheduledJob {
  id: string;
  name: string;
  cron_expression: string;
  script_name?: string;
  goal?: string | null;
  approved_actions?: string[];
  max_run_credits?: number;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
  quiet_hours_timezone?: string;
  params?: string;
  enabled: number;
  last_run_at: string | null;
  consecutive_failures: number;
  last_error?: string | null;
  project_id?: string | null;
  agent_id?: string | null;
  created_at?: string;
  updated_at?: string;
  /** Phase 3 item 27/28 — computed fresh on every read, never stored. Null for a disabled job. */
  next_run_at: number | null;
}

/** Scope jobs to one readable project, to the assistant-only legacy scope, or to the caller's
 *  visible project set. The backend resolves visibility before returning schedule metadata. */
export async function listScheduledJobs(
  spaceId: string,
  session: SessionCredentials,
  scope?: { projectId: string | null; visibleProjects?: boolean }
): Promise<ScheduledJob[]> {
  const qs = scope?.visibleProjects
    ? "?scope=visible-projects"
    : scope ? (scope.projectId ? `?project_id=${encodeURIComponent(scope.projectId)}` : "?scope=assistant") : "";
  const res = await apiFetch<{ data: ScheduledJob[] }>(`/v1/spaces/${spaceId}/scheduled-jobs${qs}`, { session });
  return res.data;
}

// Phase 3 item 27/28 — the backend CRUD routes (POST/PATCH/DELETE
// /spaces/:spaceId/scheduled-jobs[/:jobId]) have existed since scheduled jobs shipped; only a
// read wrapper existed here, so the Crons panel could show a job but never create, edit, or
// remove one.
/** Discover → Workflows: a published workflow template with this Space's app readiness and credit
 *  figure (measured from this Space's runs when there are any, else the author's estimate). */
export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  suits_roles: string[];
  required_apps: Array<{ key: string; connected: boolean }>;
  cron_expression: string;
  goal: string;
  approved_actions: string[];
  max_run_credits: number;
  credits: { per_run: number | null; measured: boolean; runs_measured: number };
  added_job_ids: string[];
}

export async function listWorkflowTemplates(spaceId: string, session: SessionCredentials): Promise<WorkflowTemplate[]> {
  const res = await apiFetch<{ templates?: WorkflowTemplate[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/workflow-templates`, { session });
  return res.templates ?? [];
}

/** "Add to Space": creates an ordinary scheduled job for one bot from the template. */
export async function addWorkflowTemplate(spaceId: string, session: SessionCredentials, input: { workflow_template_id: string; project_id: string }): Promise<ScheduledJob> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/scheduled-jobs`, { method: "POST", body: JSON.stringify(input), session });
}

export async function createScheduledJob(
  spaceId: string,
  session: SessionCredentials,
  input: {
    name: string;
    cron_expression: string;
    script_name?: string;
    goal?: string;
    params?: Record<string, unknown>;
    project_id?: string;
    agent_id?: string;
    quiet_hours_start?: string | null;
    quiet_hours_end?: string | null;
    quiet_hours_timezone?: string;
    approved_actions?: string[];
    max_run_credits?: number;
  }
): Promise<ScheduledJob> {
  return apiFetch(`/v1/spaces/${spaceId}/scheduled-jobs`, { method: "POST", body: JSON.stringify(input), session });
}

export async function updateScheduledJob(
  spaceId: string,
  jobId: string,
  session: SessionCredentials,
  patch: Partial<{
    name: string;
    cron_expression: string;
    script_name: string;
    goal: string;
    params: Record<string, unknown>;
    agent_id: string;
    enabled: boolean;
    quiet_hours_start: string | null;
    quiet_hours_end: string | null;
    quiet_hours_timezone: string;
    approved_actions: string[];
    max_run_credits: number;
  }>
): Promise<{ id: string; updated_at: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/scheduled-jobs/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
    session,
  });
}

/** A dedicated enable/disable helper — the common case, without needing to remember the shape
 *  of a full PATCH body just to flip one field. */
export async function toggleScheduledJob(
  spaceId: string,
  jobId: string,
  session: SessionCredentials,
  enabled: boolean
): Promise<{ id: string; updated_at: string }> {
  return updateScheduledJob(spaceId, jobId, session, { enabled });
}

export async function deleteScheduledJob(spaceId: string, jobId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/scheduled-jobs/${encodeURIComponent(jobId)}`, { method: "DELETE", session });
}

export interface ScheduledJobRun {
  id: string;
  run_id: string | null;
  fired_at: number;
  ok: number;
  error: string | null;
  duration_ms: number | null;
  skipped_busy: number;
  outcome_status: "completed" | "failed" | "skipped" | "outcome_unknown" | "reconciled_completed" | "reconciled_no_effect";
  attempt_receipt: string | null;
  resolved_at: number | null;
  resolved_by: string | null;
  resolution_note: string | null;
  /** Set when someone started this run by hand ("Run from here"); null for a scheduled tick. */
  requested_by_user_id?: string | null;
}

export interface ScheduledJobManualRun {
  job_id: string;
  run_id: string;
  /** "queued" until the shared scheduled dispatch path picks it up; a replayed request id reports
   *  the existing run's status instead of starting another. */
  status: "queued" | "completed" | "failed" | "skipped" | "outcome_unknown" | "reconciled_completed" | "reconciled_no_effect";
  replayed: boolean;
}

/** Start one scheduled job now, by hand. Space owners/admins and the job's creator only. Reuse the
 *  same clientRequestId when retrying one click: the server starts at most one run per id, and
 *  answers 409 while another run of the job is still in progress. */
export async function runScheduledJobNow(
  spaceId: string,
  jobId: string,
  session: SessionCredentials,
  clientRequestId: string,
): Promise<ScheduledJobManualRun> {
  return apiFetch(`/v1/spaces/${spaceId}/scheduled-job-manual-runs`, {
    method: "POST",
    session,
    body: JSON.stringify({ job_id: jobId, client_request_id: clientRequestId }),
  });
}

export interface RehearsalStep {
  name: string;
  params: Record<string, unknown>;
  /** What a real run would do here under the bot's current approval policy. */
  mode: "alone" | "asks_you";
  reason: "allowed" | "read_only" | "needs_approval" | "always_asks" | "question" | "app_tool";
}

export interface RehearsalResult {
  rehearsal_id: string;
  steps: RehearsalStep[];
  asks: number;
  /** e.g. "With these settings Pia would ask you once, at payment." */
  summary: string;
  /** The bot's own closing words from the dry run, when it wrote any. */
  answer: string | null;
  error?: string;
  tokens_used: number;
  /** Always false: no action ran and nothing was sent or saved. */
  executed: false;
}

/** Rehearse (dry run): run the bot's real loop with every action intercepted and classified by
 *  its approval policy. The model calls are real and billed like a run, so this is a POST that is
 *  never retried automatically. Give project_id for a Project bot, agent_id for a worker. */
export async function rehearseBot(
  spaceId: string,
  session: SessionCredentials,
  input: { prompt: string; project_id?: string; agent_id?: string; bot_name?: string },
): Promise<RehearsalResult> {
  return apiFetch(`/v1/spaces/${spaceId}/rehearsals`, { method: "POST", session, body: JSON.stringify(input), timeoutMs: 150_000 });
}

/** Recent fires for one job (migration 0071), newest first. */
export async function listScheduledJobRuns(
  spaceId: string,
  jobId: string,
  session: SessionCredentials,
  limit = 20
): Promise<ScheduledJobRun[]> {
  const res = await apiFetch<{ data: ScheduledJobRun[] }>(
    `/v1/spaces/${spaceId}/scheduled-job-runs?job_id=${encodeURIComponent(jobId)}&limit=${limit}`,
    { session }
  );
  return res.data;
}

/** An owner/admin's evidence-backed resolution for one exact indeterminate scheduled attempt. */
export async function reconcileScheduledJobRun(
  spaceId: string,
  session: SessionCredentials,
  input: { jobId: string; runId: string; resolution: "effect_completed" | "verified_no_effect"; evidence: string }
): Promise<{ job_id: string; run_id: string; outcome_status: "reconciled_completed" | "reconciled_no_effect"; resolved_at: number }> {
  return apiFetch(`/v1/spaces/${spaceId}/scheduled-job-run-reconciliations`, {
    method: "POST",
    session,
    body: JSON.stringify({ job_id: input.jobId, run_id: input.runId, resolution: input.resolution, evidence: input.evidence }),
  });
}

export interface ChannelLink {
  channel: string;
  enabled: number;
  created_at: string;
  project_id?: string | null;
  model_override?: string | null;
  extension_instance_id?: string | null;
  member_routing_mode?: "customer_service_only" | "staff_and_customers";
  member_routing_revision?: number;
}

export interface ChannelMediaCapabilities {
  schema_version: 1;
  channels: {
    discord?: {
      inbound_attachments: {
        supported: boolean;
        retrieval: string;
        ordinary_server_attachments_supported: boolean;
        max_files: number;
        max_file_bytes: number;
        max_total_bytes: number;
        retained_up_to_days: number;
        content_type_behavior: string;
        extension_file_handles: boolean;
      };
    };
  };
}

export async function getChannelMediaCapabilities(
  spaceId: string,
  session: SessionCredentials
): Promise<ChannelMediaCapabilities> {
  return apiFetch<ChannelMediaCapabilities>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channel-capabilities`, { session, cache: "no-store" }
  );
}

/** Same scoping convention as listScheduledJobs. */
export async function listAssistantChannels(
  spaceId: string,
  session: SessionCredentials,
  scope?: { projectId: string | null }
): Promise<ChannelLink[]> {
  const qs = scope ? (scope.projectId ? `?project_id=${encodeURIComponent(scope.projectId)}` : "?scope=assistant") : "";
  const res = await apiFetch<{ data: ChannelLink[] }>(`/v1/spaces/${spaceId}/assistant/channels${qs}`, { session });
  return res.data;
}

export interface ChannelConnectResult {
  connected?: boolean;
  channel: string;
  enabled?: boolean;
  /** Paste this into the provider's own dashboard — connecting on our side isn't enough on its
   *  own for messages to actually arrive. */
  webhook_url?: string;
}

export interface ChannelExtensionInstallation {
  instance_id: string;
  extension_id: string;
  instance_key?: string;
  scope: "PROJECT_BOUND" | "PROJECT_SHARED";
  status: "active" | "disabled";
  name: string;
  version?: string;
  release_version: string | null;
  permissions?: string[];
  capabilities?: string[];
  channels: Array<{ id: string; provider: string; handlerScript: string; connection_id?: string; attachment_access?: { mode: "read_text" | "read_image"; max_files: number; max_total_bytes: number }; session?: { enabled: true; max_bytes: number; ttl_days: number } }>;
  connections?: Array<{ id: string; provider: string; purpose: string; required: boolean }>;
}

export interface ExtensionProviderConnection {
  provider: string;
  account_id: string;
  account_label: string | null;
  routing_keys: string[];
  scopes: string[];
  status: "active" | "expired" | "revoked" | "error";
  connected_at: string;
  last_verified_at: string | null;
}

export async function getExtensionProviderConnection(spaceId: string, projectId: string, installationId: string, connectionId: string, session: SessionCredentials): Promise<ExtensionProviderConnection | null> {
  const result = await apiFetch<{ connection: ExtensionProviderConnection | null }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}`, { session });
  return result.connection;
}

export async function startExtensionSlackOAuth(spaceId: string, projectId: string, installationId: string, connectionId: string, returnUrl: string, session: SessionCredentials): Promise<{ authorize_url: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}/oauth/slack/start`, { method: "POST", session, body: JSON.stringify({ return_url: returnUrl }) });
}

export async function connectExtensionTelegram(spaceId: string, projectId: string, installationId: string, connectionId: string, botToken: string, session: SessionCredentials): Promise<{ connected: boolean; account_label: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}/telegram/connect`, { method: "POST", session, body: JSON.stringify({ bot_token: botToken }) });
}

export async function connectExtensionWhatsApp(spaceId: string, projectId: string, installationId: string, connectionId: string, accessToken: string, phoneNumberId: string, session: SessionCredentials): Promise<{ connected: boolean; account_label: string; webhook_url: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}/whatsapp/connect`, { method: "POST", session, body: JSON.stringify({ access_token: accessToken, phone_number_id: phoneNumberId }) });
}

export async function listExtensionSlackRoutes(spaceId: string, projectId: string, installationId: string, connectionId: string, session: SessionCredentials): Promise<Array<{ id: string; name: string; private: boolean }>> {
  const result = await apiFetch<{ channels: Array<{ id: string; name: string; private: boolean }> }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}/routes/available`, { session });
  return result.channels;
}

export async function saveExtensionSlackRoutes(spaceId: string, projectId: string, installationId: string, connectionId: string, channelIds: string[], session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}/routes`, { method: "PUT", session, body: JSON.stringify({ channel_ids: channelIds }) });
}

export interface ExtensionProviderRevocationAttempt {
  operation_id: string;
  operation_kind: "cleanup" | "setup";
  installation_id: string;
  connection_id: string;
  provider: string;
  status: "pending" | "complete" | "not_supported";
  action_code: string | null;
  last_error_code: string | null;
}

export async function disconnectExtensionProvider(spaceId: string, projectId: string, installationId: string, connectionId: string, session: SessionCredentials): Promise<{ removed: boolean; providerRevocation?: ExtensionProviderRevocationAttempt }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(installationId)}/connections/${encodeURIComponent(connectionId)}`, { method: "DELETE", session });
}

export interface ExtensionRelease { version: string; artifactSha256: string; hostSignature: string; signatureValid: boolean; createdAt: string; permissions?: string[]; capabilities?: string[]; publisher?: { id?: string | null; keyId?: string; revoked?: boolean } }

export interface ExtensionPublisherKey {
  publisher_id: string;
  key_id: string;
  algorithm: "ECDSA_P256_SHA256";
  public_key_b64url: string;
  status: "active" | "revoked";
  created_at: string;
  revoked_at: string | null;
}

export interface ExtensionPublisherRevocationReceipt {
  tenant_id: string;
  space_id: string;
  key_id: string;
  revoked_by: string;
  revoked_at: string;
  release_count: number;
  disabled_installation_count: number;
  active_work_count: number;
  status: "draining" | "drained";
  updated_at: string;
}

export function listExtensionPublisherKeys(spaceId: string, session: SessionCredentials) {
  return apiFetch<{ publishers: ExtensionPublisherKey[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/extension-publishers`, { session, cache: "no-store" });
}

export function registerExtensionPublisherKey(spaceId: string, session: SessionCredentials, publisherId: string, publicKeyB64Url: string) {
  return apiFetch<{ registered: boolean; publisher_id: string; key_id: string; algorithm: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/extension-publishers`, {
    method: "POST", session, body: JSON.stringify({ publisher_id: publisherId, public_key_b64url: publicKeyB64Url }),
  });
}

export function revokeExtensionPublisherKey(spaceId: string, session: SessionCredentials, keyId: string) {
  return apiFetch<{ revoked: boolean; key_id: string; changed: boolean; revoked_at: string; revoked_by: string;
    revoked_release_count: number; disabled_installation_count: number; active_work_count: number;
    state: "draining" | "drained"; new_work_denied: true; admitted_work_policy: "allowed_to_finish" }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/extension-publishers/${encodeURIComponent(keyId)}`, { method: "DELETE", session, body: "{}" });
}

export async function getExtensionPublisherRevocation(spaceId: string, session: SessionCredentials, keyId: string): Promise<ExtensionPublisherRevocationReceipt> {
  const result = await apiFetch<{ receipt: ExtensionPublisherRevocationReceipt }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/extension-publishers/${encodeURIComponent(keyId)}/revocation`, { session, cache: "no-store" });
  return result.receipt;
}

export async function listProjectExtensionReleases(spaceId: string, projectId: string, extensionId: string, session: SessionCredentials): Promise<ExtensionRelease[]> {
  const result = await apiFetch<{ releases: ExtensionRelease[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions/${encodeURIComponent(extensionId)}/releases`, { session });
  return result.releases;
}

export interface ProjectExtensionUpdateReview {
  installation_id: string;
  installation_generation: number;
  current: { version: string | null; manifest_sha256: string; artifact_sha256: string | null };
  candidate: { version: string; manifest_sha256: string; artifact_sha256: string; publisher_id: string; publisher_key_id: string; signature_verified: true };
  permissions: { added: string[]; removed: string[] };
  capabilities: { added: string[]; removed: string[] };
  resources: { added: string[]; removed: string[]; changed: string[] };
  resource_requirements: {
    added: ProjectExtensionResourceReviewDeclaration[];
    removed: ProjectExtensionResourceReviewDeclaration[];
    changed: Array<{ id: string; before: ProjectExtensionResourceReviewDeclaration; after: ProjectExtensionResourceReviewDeclaration }>;
  };
  dependencies: { added: string[]; removed: string[]; changed: string[] };
  primitives: { added: string[]; removed: string[]; changed: string[] };
  gadget_migrations?: Array<{ id: string; migrations: Array<{ version: number; description: string; up: string }> }>;
  cost_terms: { status: "unknown"; reason: string };
  apply_supported: boolean;
  apply_block_reason: string | null;
  mutates_installation: false;
  update_review_token?: string;
  update_review_expires_at?: number;
  update_review_request_id?: string;
}

export interface ProjectExtensionResourceReviewDeclaration {
  id: string; kind: string; apiVersion: string; scope: string; operations: readonly unknown[];
  limits: { requestsPerMinute: number; maxConcurrent: number; maxBytesPerOperation: number }; binding?: unknown;
}

export async function reviewProjectExtensionUpdate(spaceId: string, projectId: string, installationId: string,
  input: { candidateVersion: string; expectedGeneration: number; expectedCurrentVersion: string; expectedManifestSha256: string },
  session: SessionCredentials): Promise<ProjectExtensionUpdateReview> {
  return apiFetch<ProjectExtensionUpdateReview>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/update-review`, {
    method: "POST", session, body: JSON.stringify({ candidate_version: input.candidateVersion,
      expected_generation: input.expectedGeneration, expected_current_version: input.expectedCurrentVersion,
      expected_manifest_sha256: input.expectedManifestSha256 }),
  });
}

export interface ProjectExtensionUpdateReceipt {
  request_id: string; tenant_id: string; space_id: string; project_id: string; instance_id: string;
  extension_id: string; actor_id: string; source_generation: number; applied_generation: number;
  from_version: string; to_version: string; source_manifest_sha256: string; candidate_manifest_sha256: string;
  source_artifact_sha256: string; artifact_sha256: string; publisher_id: string; publisher_key_id: string;
  status: "staged" | "active" | "aborted"; created_at: string; updated_at: string;
}

export async function getProjectExtensionUpdateReceipt(spaceId: string, projectId: string, installationId: string,
  requestId: string, session: SessionCredentials): Promise<ProjectExtensionUpdateReceipt> {
  const result = await apiFetch<{ receipt: ProjectExtensionUpdateReceipt }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/update-receipts/${encodeURIComponent(requestId)}`,
    { session, cache: "no-store" });
  return result.receipt;
}

/** Resume the newest durable staged Project update for the same owner and installation. */
export async function recoverStagedProjectExtensionUpdate(spaceId: string, projectId: string, installationId: string,
  session: SessionCredentials): Promise<{ installed?: boolean; installationId?: string; error_code?: string; message?: string;
    projectUpdateReceipt?: { requestId: string; status: "staged" | "active"; installationGeneration?: number } }> {
  const base = `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-installations/${encodeURIComponent(installationId)}/update-receipts`;
  const { receipts } = await apiFetch<{ receipts: ProjectExtensionUpdateReceipt[] }>(base, { session, cache: "no-store" });
  const receipt = receipts?.find(item => item.status === "staged");
  if (!receipt) throw new Error("No staged update receipt is available for this installation.");
  const { recovery } = await apiFetch<{ recovery: { manifest: unknown; artifacts: Record<string, string>;
    publisherSignature: { key_id: string; signature: string }; instanceKey: string; updateReviewToken: string; requestId: string } }>(
    `${base}/${encodeURIComponent(receipt.request_id)}/recover`, { method: "POST", session, body: "{}", cache: "no-store" });
  if (recovery.requestId !== receipt.request_id) throw new Error("The staged update recovery request changed.");
  return installProjectCanvasExtension(spaceId, projectId, session, recovery.manifest, recovery.artifacts, true, recovery.instanceKey,
    recovery.publisherSignature, true, true, recovery.updateReviewToken);
}

export async function rollbackProjectExtension(spaceId: string, projectId: string, extensionId: string, installationId: string, expectedCurrentVersion: string | null, version: string, permissionExpansionApproved: boolean, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/extension-releases/rollback`, { method: "POST", body: JSON.stringify({ project_id: projectId, extension_id: extensionId, installation_id: installationId,
    expected_current_version: expectedCurrentVersion, version, permission_expansion_approved: permissionExpansionApproved }), session });
}

export interface ChannelExtensionSessionSummary {
  activeConversations: number;
  storedBytes: number;
  nextExpiryAt: number | null;
}

export interface ChannelExtensionInboxEvent {
  event_id: string;
  channel: string;
  human_takeover: boolean;
  customer_test?: boolean;
  text: string;
  status: "queued" | "processing" | "running" | "delivering" | "sent" | "uncertain" | "failed";
  error_code: string | null;
  reply_text: string | null;
  human_reply_text?: string | null;
  human_reply_status?: "delivering" | "sent" | "uncertain" | null;
  assigned_to?: string | null;
  assigned_by?: string | null;
  assigned_at?: number | null;
  first_response_seconds?: number | null;
  response_due_at?: number | null;
  created_at: number;
}

export interface ChannelExtensionInboxSla { first_response_seconds: number; updated_by: string; updated_at: number }
export async function getChannelExtensionInboxSla(spaceId: string, projectId: string, installationId: string, session: SessionCredentials): Promise<ChannelExtensionInboxSla | null> {
  const result = await apiFetch<{ policy: ChannelExtensionInboxSla | null }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(installationId)}/inbox/sla`, { session });
  return result.policy;
}
export async function setChannelExtensionInboxSla(spaceId: string, projectId: string, installationId: string, firstResponseSeconds: number, session: SessionCredentials): Promise<ChannelExtensionInboxSla> {
  const result = await apiFetch<{ policy: ChannelExtensionInboxSla }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(installationId)}/inbox/sla`, { method: "PUT", session, body: JSON.stringify({ first_response_seconds: firstResponseSeconds }) });
  return result.policy;
}

export interface ChannelExtensionInboxNote { note_id: string; actor_id: string; note_text: string; created_at: number }

export async function listChannelExtensionInboxNotes(spaceId: string, projectId: string, installationId: string, eventId: string, session: SessionCredentials): Promise<ChannelExtensionInboxNote[]> {
  const result = await apiFetch<{ notes: ChannelExtensionInboxNote[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(installationId)}/inbox/notes?${new URLSearchParams({ event_id: eventId })}`, { session });
  return result.notes;
}

export async function addChannelExtensionInboxNote(spaceId: string, projectId: string, installationId: string, eventId: string, noteText: string, session: SessionCredentials): Promise<ChannelExtensionInboxNote> {
  const result = await apiFetch<{ note: ChannelExtensionInboxNote }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(installationId)}/inbox/notes`, { method: "POST", session, body: JSON.stringify({ event_id: eventId, note_text: noteText }) });
  return result.note;
}

export interface ChannelExtensionInboxPage {
  events: ChannelExtensionInboxEvent[];
  next_before: number | null;
  next_before_id: string | null;
}

export async function listChannelExtensionInbox(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials, cursor?: { before: number; beforeId: string }): Promise<ChannelExtensionInboxPage> {
  const query = cursor ? `?${new URLSearchParams({ before: String(cursor.before), before_id: cursor.beforeId })}` : "";
  return apiFetch<ChannelExtensionInboxPage>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/inbox${query}`, { session }
  );
}

export async function takeOverChannelExtensionInboxEvent(spaceId: string, projectId: string, instanceId: string, eventId: string, session: SessionCredentials): Promise<{ human_takeover: true; paused_pending_reply: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/inbox/takeover`, {
    method: "POST", session, body: JSON.stringify({ event_id: eventId }),
  });
}

export async function assignChannelExtensionInboxEvent(spaceId: string, projectId: string, instanceId: string, eventId: string,
  assignedTo: string | null, expectedAssignedTo: string | null, session: SessionCredentials): Promise<{ assigned: true; assigned_to: string | null }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/inbox/assign`, {
    method: "POST", session, body: JSON.stringify({ event_id: eventId, assigned_to: assignedTo, expected_assigned_to: expectedAssignedTo }),
  });
}

export async function deleteChannelExtensionConversation(spaceId: string, projectId: string, instanceId: string, eventId: string, session: SessionCredentials): Promise<{ deleted: true }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/inbox/delete-conversation`, {
    method: "POST", session, body: JSON.stringify({ event_id: eventId }),
  });
}

export async function replyToChannelExtensionEvent(spaceId: string, projectId: string, instanceId: string, eventId: string, text: string, session: SessionCredentials): Promise<{ status: "sent" | "uncertain" }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/inbox/reply`, {
    method: "POST", session, body: JSON.stringify({ event_id: eventId, text }),
  });
}

export async function exportChannelExtensionConversation(spaceId: string, projectId: string, instanceId: string, eventId: string, session: SessionCredentials): Promise<{ schema_version: number; channel: string; events: Array<{ direction: string; text: string; created_at: number; replies: Array<{ text: string; by: string; status: string | null; created_at: number | null }> }> }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/inbox/export?${new URLSearchParams({ event_id: eventId })}`, { session });
}

export async function getChannelExtensionSessionSummary(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials): Promise<ChannelExtensionSessionSummary> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/session-state`, { session });
}

export async function clearChannelExtensionSessionState(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials): Promise<{ deletedConversations: number }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}/session-state`, { method: "DELETE", session });
}

export async function removeChannelExtension(spaceId: string, projectId: string, instanceId: string, session: SessionCredentials): Promise<{ removed: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/channel-extensions/${encodeURIComponent(instanceId)}`, { method: "DELETE", session });
}

export interface ExtensionProviderRevocationOutcome {
  operation_id: string;
  operation_kind: "cleanup" | "setup";
  installation_id: string;
  connection_id: string;
  provider: string;
  status: "pending" | "complete" | "not_supported";
  attempt_count: number;
  last_attempt_at: string | null;
  action_code: string | null;
  last_error_code: string | null;
  updated_at: string;
}

export async function listExtensionProviderRevocations(spaceId: string, projectId: string, session: SessionCredentials): Promise<ExtensionProviderRevocationOutcome[]> {
  const result = await apiFetch<{ outcomes: ExtensionProviderRevocationOutcome[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-provider-revocations`, { session });
  return result.outcomes ?? [];
}

export async function retryExtensionProviderRevocation(spaceId: string, projectId: string, operationId: string, session: SessionCredentials): Promise<{ outcome: ExtensionProviderRevocationOutcome }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-provider-revocations`, {
    method: "POST", session, body: JSON.stringify({ operation_id: operationId }),
  });
}

export async function listChannelExtensionInstallations(
  spaceId: string,
  projectId: string,
  session: SessionCredentials
): Promise<ChannelExtensionInstallation[]> {
  const response = await apiFetch<{ installations: ChannelExtensionInstallation[] }>(
    `/v1/spaces/${spaceId}/assistant/channel-extensions?project_id=${encodeURIComponent(projectId)}`,
    { session }
  );
  return response.installations;
}

export async function installProjectChannelExtension(
  spaceId: string,
  projectId: string,
  session: SessionCredentials,
  manifest: unknown,
  scope: "PROJECT_BOUND" | "PROJECT_SHARED" = "PROJECT_BOUND",
  handlerSources?: Record<string, string>,
  upgrade = false,
  permissionExpansionApproved = false,
  attachmentAccessApproved = false
): Promise<{ installed?: boolean; installationId?: string; error_code?: string; message?: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${encodeURIComponent(projectId)}/channel-extensions`, {
    method: "POST", body: JSON.stringify({ manifest, scope, ...(handlerSources ? { handlerSources } : {}), ...(upgrade ? { upgrade: true } : {}), ...(permissionExpansionApproved ? { permissionExpansionApproved: true } : {}), ...(attachmentAccessApproved ? { attachmentAccessApproved: true } : {}) }), session,
  });
}

export async function installProjectCanvasExtension(
  spaceId: string, projectId: string, session: SessionCredentials, manifest: unknown,
  artifacts: Record<string, string>, upgrade = false, instanceKey = "default", publisherSignature?: { key_id: string; signature: string },
  permissionExpansionApproved = false, attachmentAccessApproved = false, updateReviewToken?: string,
): Promise<{ installed?: boolean; installationId?: string; error_code?: string; message?: string; canvas_mount_warning?: string;
  projectUpdateReceipt?: { requestId: string; status: "staged" | "active"; installationGeneration?: number } }> {
  const request = { method: "POST", body: JSON.stringify({ manifest, artifacts, instanceKey, ...(publisherSignature ? { publisherSignature } : {}), ...(upgrade ? { upgrade: true } : {}), ...(updateReviewToken ? { updateReviewToken } : {}), ...(permissionExpansionApproved ? { permissionExpansionApproved: true } : {}), ...(attachmentAccessApproved ? { attachmentAccessApproved: true } : {}) }), session };
  const path = `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extensions`;
  try { return await apiFetch(path, request); }
  catch (error) {
    // This one reviewed update has a durable request receipt and exact replay contract.
    // A bounded identical retry resumes a staged receipt after an ambiguous response.
    if (!upgrade || !updateReviewToken || !(error instanceof ApiError) || (error.status !== 0 && error.status < 500)) throw error;
    return apiFetch(path, request);
  }
}

/** Connect a channel, or turn one off/back on. Owner/admin only, enforced server-side. */
/** What the server hands back for action:"pair" — a link to open (or scan) plus human steps. */
export interface ChannelPairing {
  channel: string;
  pair_url: string;
  mode: "scan" | "redirect";
  completion: "message" | "callback";
  steps: string[];
  expires_in_seconds: number;
}

export async function pairAssistantChannel(
  spaceId: string,
  session: SessionCredentials,
  channel: string,
  projectId?: string
): Promise<ChannelPairing> {
  return apiFetch<ChannelPairing>(`/v1/spaces/${spaceId}/assistant/channels`, {
    method: "POST",
    body: JSON.stringify({ action: "pair", channel, ...(projectId ? { project_id: projectId } : {}) }),
    session,
  });
}

export async function updateAssistantChannel(
  spaceId: string,
  session: SessionCredentials,
  body: { action: "connect" | "disconnect" | "enable" | "set_model" | "bind_extension" | "unbind_extension" | "set_member_routing_mode"; channel: string; secret?: string; project_id?: string; extension_instance_id?: string; media_access_token?: string; whatsapp_phone_number_id?: string; whatsapp_access_token?: string; model_override?: string | null; member_routing_mode?: "customer_service_only" | "staff_and_customers" }
): Promise<ChannelConnectResult> {
  return apiFetch<ChannelConnectResult>(`/v1/spaces/${spaceId}/assistant/channels`, {
    method: "POST",
    body: JSON.stringify(body),
    session,
  });
}

export interface CustomerChannelSimulationResult {
  simulation: true;
  provider: "whatsapp";
  installation_id: string;
  extension_id: string;
  handler_sha256: string;
  settings_source: "active";
  handoff?: { outcome: "staff_review"; inbox_item_created: false };
  reply?: { text: string; delivery: "not_sent" };
  answer_request?: { question: string; attachment_count: number; execution: "not_run" };
  staged_session_updates?: { default?: unknown; named?: Array<{ sessionId: string; value: unknown }> };
  omitted_context: string[];
  disclosure: string;
}

export interface ChannelExtensionReplayResult {
  replay_id: string;
  simulation: true;
  provider: "whatsapp";
  source_event_id: string;
  source_status: string;
  source_handler_sha256: string | null;
  installation_id: string;
  installation_version: string;
  extension_id: string;
  handler_sha256: string;
  settings_snapshot: { source: "active" | "none"; revision: number | null; schema_version: number | null; sha256: string | null };
  starting_state: { source: "empty" | "current"; available: boolean; bytes: number; sha256: string };
  handoff?: { outcome: "staff_review"; inbox_item_created: false };
  reply?: { text: string; delivery: "not_sent" };
  answer_request?: { question: string; attachment_count: number; execution: "not_run" };
  staged_session_updates?: { default?: unknown; named?: Array<{ sessionId: string; value: unknown }> };
  adapters: { knowledge: string; tools: string; attachments: string; outbound_delivery: string };
  omitted_context: string[];
  disclosure: string;
}

/** Replay one owner-visible WhatsApp inbox event in a new isolated synthetic conversation. */
export async function replayChannelExtensionEvent(
  spaceId: string,
  session: SessionCredentials,
  input: { project_id: string; extension_instance_id: string; source_event_id: string;
    replay_text?: string; starting_state: "empty" | "current" },
): Promise<ChannelExtensionReplayResult> {
  return apiFetch<ChannelExtensionReplayResult>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST",
    body: JSON.stringify({ action: "replay_extension", channel: "whatsapp", ...input }),
    session,
  });
}

/** Run one synthetic message through the exact active WhatsApp customer handler. */
export async function simulateAssistantChannelExtension(
  spaceId: string,
  session: SessionCredentials,
  input: { project_id: string; extension_instance_id: string; test_message: string },
): Promise<CustomerChannelSimulationResult> {
  return apiFetch<CustomerChannelSimulationResult>(`/v1/spaces/${spaceId}/assistant/channels`, {
    method: "POST",
    body: JSON.stringify({ action: "simulate_extension", channel: "whatsapp", ...input }),
    session,
  });
}

export interface AssistantChannelMemberAccess {
  user_id: string;
  channel: "whatsapp";
  project_id: string | null;
  status: "enabled" | "suspended" | "revoked";
  revision: number;
  granted_by: string;
  created_at: string;
  updated_at: string;
  contact_verified?: boolean | number;
  last_used_at?: string | null;
  selected_until?: string | null;
}

export async function listAssistantChannelMemberAccess(
  spaceId: string,
  session: SessionCredentials,
  options?: { mine?: boolean },
): Promise<AssistantChannelMemberAccess[]> {
  const result = await apiFetch<{ data?: AssistantChannelMemberAccess[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels?member_access=whatsapp${options?.mine ? "&mine=1" : ""}`, { session, cache: "no-store" },
  );
  return result.data ?? [];
}

export async function setAssistantChannelMemberAccess(
  spaceId: string,
  session: SessionCredentials,
  input: { user_id: string; project_id: string | null; status: AssistantChannelMemberAccess["status"] },
): Promise<AssistantChannelMemberAccess> {
  const result = await apiFetch<{ grant: AssistantChannelMemberAccess }>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST", session, body: JSON.stringify({ action: "set_member_access", channel: "whatsapp", user_id: input.user_id,
      project_id: input.project_id, member_access_state: input.status }),
  });
  return result.grant;
}

export interface AssistantChannelMemberContactChallenge {
  challenge: string;
  expires_at: string;
  instructions: string;
}

export interface AssistantWhatsAppCustomerTestStatus {
  active: boolean;
  expires_at: string | null;
}

export async function getAssistantWhatsAppCustomerTestStatus(
  spaceId: string,
  projectId: string,
  installationId: string,
  session: SessionCredentials,
): Promise<AssistantWhatsAppCustomerTestStatus> {
  const query = new URLSearchParams({ member_access: "whatsapp_customer_test", project_id: projectId,
    extension_instance_id: installationId });
  return apiFetch<AssistantWhatsAppCustomerTestStatus>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels?${query}`, { session, cache: "no-store" },
  );
}

export async function beginAssistantWhatsAppCustomerTest(
  spaceId: string,
  projectId: string,
  installationId: string,
  session: SessionCredentials,
): Promise<AssistantChannelMemberContactChallenge> {
  return apiFetch<AssistantChannelMemberContactChallenge>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST", session,
    body: JSON.stringify({ action: "begin_member_customer_test", channel: "whatsapp", project_id: projectId,
      extension_instance_id: installationId }),
  });
}

export async function endAssistantWhatsAppCustomerTest(
  spaceId: string,
  projectId: string,
  installationId: string,
  session: SessionCredentials,
): Promise<{ tests_ended: number }> {
  return apiFetch<{ tests_ended: number }>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST", session,
    body: JSON.stringify({ action: "end_member_customer_test", channel: "whatsapp", project_id: projectId,
      extension_instance_id: installationId }),
  });
}

/** Begin self-verification for the signed-in member's own WhatsApp sender. */
export async function beginAssistantChannelMemberContactVerification(
  spaceId: string,
  session: SessionCredentials,
): Promise<AssistantChannelMemberContactChallenge> {
  return apiFetch<AssistantChannelMemberContactChallenge>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST", session, body: JSON.stringify({ action: "begin_member_contact_verification", channel: "whatsapp" }),
  });
}

export async function revokeAssistantChannelMemberContact(
  spaceId: string,
  session: SessionCredentials,
): Promise<{ contacts_revoked: number }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST", session, body: JSON.stringify({ action: "revoke_member_contact", channel: "whatsapp" }),
  });
}

export async function setAssistantChannelMemberRoutingMode(
  spaceId: string,
  session: SessionCredentials,
  mode: "customer_service_only" | "staff_and_customers",
): Promise<{ member_routing_mode: "customer_service_only" | "staff_and_customers"; member_routing_revision: number }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/channels`, {
    method: "POST", session,
    body: JSON.stringify({ action: "set_member_routing_mode", channel: "whatsapp", member_routing_mode: mode }),
  });
}

export interface SubAgentSummary {
  id: string;
  goal: string;
  status: string;
  progress_note: string | null;
  result?: string | null;
  error?: string | null;
  tokens_used?: number;
  budget_tokens?: number;
  workspace_branch?: string | null;
  attempt?: number;
  checkpoint_updated_at?: number | null;
  created_at: string;
  updated_at: string;
}

export interface SubAgentUsageSummary {
  space_id: string;
  project_id: string | null;
  scope: "space" | "project";
  currency: "internal_credits";
  provider_invoice: false;
  workers: Array<{ worker_id: string; event_count: number; cost_credits: number;
    unpriced_event_count: number; status: "reported" | "partially_unpriced" }>;
}

/** Owner/admin-only internal-credit totals for exact delegated worker attempt run IDs. */
export function getSubAgentUsage(spaceId: string, projectId: string | undefined, workerIds: string[], session: SessionCredentials) {
  const query = new URLSearchParams();
  for (const id of workerIds.slice(0, 50)) query.append("worker_id", id);
  const path = projectId
    ? `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/assistant/worker-usage`
    : `/v1/spaces/${encodeURIComponent(spaceId)}/assistant/worker-usage`;
  return apiFetch<SubAgentUsageSummary>(`${path}?${query}`, {
    session, cache: "no-store",
  });
}

export interface WorkerWorkspaceConflictResolution {
  path: string;
  paths: string[];
  deleted: boolean;
  deletedPaths: string[];
  copiedVersions: Array<{ path: string; from: "target" | "worker"; hash: string }>;
  idempotencyKey: string;
  reviewBranch: string;
  targetBranch: string;
  status: "published" | "noop";
  revision: number;
  publicationId: string;
  completedAt: string;
  validation: {
    status: "passed";
    paths: string[];
    branch: string;
    revision: number;
    manifestHash: string;
    targetRevision: number;
    targetManifestHash: string;
    commandHash: string;
    executionId: string;
    runId: string;
    durationMs: number;
    completedAt: string;
    exitCode?: number;
  };
}

export interface WorkerWorkspaceConflictPreviewVersion {
  hash: string | null;
  content: string | null;
  copyAllowed?: boolean;
  unavailableReason?: "missing" | "size_limit" | "unsupported_type" | "invalid_text";
}

export interface WorkerWorkspaceConflictPreview {
  path: string;
  target: WorkerWorkspaceConflictPreviewVersion;
  worker: WorkerWorkspaceConflictPreviewVersion;
  stale: boolean;
  paired?: { path: string; target: WorkerWorkspaceConflictPreviewVersion; worker: WorkerWorkspaceConflictPreviewVersion };
}

export interface WorkerWorkspaceConflictResolutionChange {
  path: string;
  expectedTargetHash: string | null;
  expectedSourceHash: string | null;
  content: string | null;
  copyFrom?: "target" | "worker";
}

export interface ProjectJournalDecision {
  id: string;
  topicKey: string;
  proposal: string;
  rationale: string;
  interfaces: string[];
  status: "proposed" | "active" | "rejected" | "superseded";
  revision: number;
  proposer: string;
  proposedAt: string;
  baseWorkspace?: { branch: string; revision: number; manifestHash: string };
  reviewer?: string;
  reviewedAt?: string;
  reviewNote?: string;
  supersedes?: string;
  workspaceStatus?: "current" | "stale" | "unavailable" | "unpinned" | "not_active";
}

export interface ProjectJournalDecisionRegister {
  ok: boolean;
  decisions: ProjectJournalDecision[];
  legacy_active_decisions: string[];
  legacy_entries_are_unreviewed: true;
  can_review: boolean;
}

export function listProjectJournalDecisions(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<ProjectJournalDecisionRegister>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/assistant/project-journal/decisions`,
    { session, cache: "no-store" },
  );
}

export function reviewProjectJournalDecision(spaceId: string, projectId: string, decisionId: string, session: SessionCredentials,
  input: { expectedRevision: number; outcome: "approve" | "reject"; reviewNote?: string; supersedes?: string }) {
  return apiFetch<{ ok: true; decision: ProjectJournalDecision }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/assistant/project-journal/decisions/${encodeURIComponent(decisionId)}/review`,
    { method: "POST", session, body: JSON.stringify({ expected_revision: input.expectedRevision, outcome: input.outcome,
      ...(input.reviewNote ? { review_note: input.reviewNote } : {}), ...(input.supersedes ? { supersedes: input.supersedes } : {}) }) },
  );
}

export async function readWorkerWorkspaceConflictPreview(
  spaceId: string,
  workerId: string,
  session: SessionCredentials,
  input: { sessionId: string; agentId?: string | null; projectId: string; path: string; pairedPath?: string }
): Promise<{ preview: WorkerWorkspaceConflictPreview }> {
  const query = new URLSearchParams({ session_id: input.sessionId, project_id: input.projectId, path: input.path });
  if (input.agentId) query.set("agent_id", input.agentId);
  if (input.pairedPath) query.set("paired_path", input.pairedPath);
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/sub-agents/${encodeURIComponent(workerId)}/workspace-conflicts/preview?${query}`, { session });
}

/** Publish a reviewer-authored worker conflict resolution through checked Coordinator publication. */
export async function resolveWorkerWorkspaceConflict(
  spaceId: string,
  workerId: string,
  session: SessionCredentials,
  input: { sessionId: string; agentId?: string | null; projectId: string; path: string; expectedTargetHash: string | null; expectedSourceHash: string | null; content: string | null; copyFrom?: "target" | "worker"; changes?: WorkerWorkspaceConflictResolutionChange[]; idempotencyKey: string; validationCommand: string }
): Promise<{ resolution: WorkerWorkspaceConflictResolution; replay?: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/sub-agents/${encodeURIComponent(workerId)}/workspace-conflicts/resolve`, {
    method: "POST", session, body: JSON.stringify({ session_id: input.sessionId, ...(input.agentId ? { agent_id: input.agentId } : {}),
      project_id: input.projectId, path: input.path, expected_target_hash: input.expectedTargetHash,
      expected_source_hash: input.expectedSourceHash, content: input.content,
      ...(input.copyFrom ? { copy_from: input.copyFrom } : {}),
      ...(input.changes ? { changes: input.changes } : {}),
      idempotency_key: input.idempotencyKey, validation_command: input.validationCommand }),
  });
}

export interface GoalWorkspaceLineage {
  branch: string;
  attempt: number;
  base?: { parentBranch: string; revision: number; manifestHash: string };
  lastCheckpoint?: { attempt?: number; savedAt?: number; revision: number; manifestHash: string; freshness: "recorded_not_rechecked" };
  validationReceipts: Array<{
    status: "passed" | "failed" | "uncertain" | "blocked";
    branch: string;
    revision: number;
    manifestHash: string;
    targetRevision: number;
    targetManifestHash: string;
    commandHash: string;
    durationMs: number;
    completedAt: string;
    candidateBranch: string;
    candidateCommitId: string | null;
    sourceBranch: string;
    sourceCommitId: string | null;
    targetBranch: string;
    targetCommitId: string | null;
    publicationStatus: "published" | "not_published" | "uncertain";
    exitCode?: number;
  }>;
  publicationAttempts: Array<{ attempt: number; targetBranch: string; targetRevision: number;
    status: "authorized" | "published" | "not_published" | "uncertain" | "outcome_unknown"; updatedAt: string }>;
}

export interface GoalActivity {
  id: string;
  verificationRequired: boolean;
  decisionChangeCandidates?: Array<{ decision: { id: string; revision: number }; tasks: Array<{ id: string; reportedPaths: string[] }>;
    kind: "shared_decision_distinct_path_reports"; evidence: "worker_reported_paths"; status: "review_candidate" }>;
  routing?: { mode: "single_worker" | "sequential" | "parallel"; taskCount: number; selectedConcurrency: number; hostConcurrencyCeiling: number;
    policy?: "progressive-v1"; adjustmentReason?: "initial_probe" | "verified_progress" | "failure_or_review" | "frontier_narrowed";
    adjustments?: Array<{ fromConcurrency: number | null; toConcurrency: number; reason: "initial_probe" | "verified_progress" | "failure_or_review" | "frontier_narrowed"; at: number;
      taskId?: string; taskOutcome?: "completed" | "failed" | "needs_review"; verificationOutcome?: "passed" | "failed" | "uncertain" | "not_required" | "unavailable" }> };
  tasks: Array<{ id: string; title: string; status: string; dependencies: string[]; redundancy_group?: string; workerId?: string; assigned_role?: string; budget_tokens?: number; acceptance_criteria?: string[]; decision_refs?: Array<{ id: string; revision: number }>; decision_review_reason?: string; runtime_capability?: string; dispatch?: { status: "intent" | "delivering" | "acknowledged" | "uncertain" | "review"; cancel_requested?: boolean; attempt?: number }; cancellation?: { status: "not_dispatched" | "requested" | "acknowledged" | "uncertain" | "already_complete" | "late_result"; winner_task_id: string; requested_at: number; acknowledged_at?: number; late_result_at?: number; reason?: string; effects: "none" | "unknown" }; late_result_available?: boolean; verification?: { outcome: "passed" | "failed" | "uncertain"; reason: string }; workspaceLineage?: GoalWorkspaceLineage; runtime?: { status: "waiting" | "assigned" | "running" | "completed" | "failed" | "cancelled"; capability?: string; queuePosition?: number; queuedAt?: number; assignedAt?: number; startedAt?: number; completedAt?: number; queueWaitMs?: number; executionMs?: number } }>;
  escalations: Array<{ taskId: string; reason: string; nextAction: string; blockedTasks: string[] }>;
  fixers: Record<string, { status: string }>;
  messages: Array<{ id: string; sender: string; recipients: string[]; kind: string; text: string; replyTo?: string }>;
}

export async function listGoalActivity(spaceId: string, session: SessionCredentials, runId: string, opts?: { sessionId?: string | null | undefined; agentId?: string | null | undefined }): Promise<GoalActivity[]> {
  const qs = new URLSearchParams({ run_id: runId });
  if (opts?.sessionId) qs.set("session_id", opts.sessionId);
  if (opts?.agentId) qs.set("agent_id", opts.agentId);
  const result = await apiFetch<{ goals: GoalActivity[] }>(`/v1/spaces/${spaceId}/assistant/goal-activity?${qs.toString()}`, { session });
  return result.goals;
}

/** Recent task graphs for one authorized conversation; the host verifies its session and actor. */
export async function listConversationGoalActivity(spaceId: string, session: SessionCredentials, opts: { sessionId: string; agentId?: string | null | undefined }): Promise<GoalActivity[]> {
  const qs = new URLSearchParams({ history: "true", session_id: opts.sessionId });
  if (opts.agentId) qs.set("agent_id", opts.agentId);
  const result = await apiFetch<{ goals: GoalActivity[] }>(`/v1/spaces/${spaceId}/assistant/goal-activity?${qs.toString()}`, { session });
  return result.goals;
}

/**
 * Sub-agents for a conversation. `sessionId` is what makes this work at all: an agent DO is
 * addressed per conversation, so without it the server falls back to the space-wide assistant DO
 * — an instance that never ran this chat's spawns and therefore always answers "none".
 * `agentId` mirrors /agent/run's own `{sessionId}:{agentId}` addressing for an explicitly bound
 * project agent.
 */
export async function listSubAgents(
  spaceId: string,
  session: SessionCredentials,
  parentRunId: string,
  opts?: { sessionId?: string | null | undefined; agentId?: string | null | undefined }
): Promise<SubAgentSummary[]> {
  const qs = new URLSearchParams({ parent_run_id: parentRunId });
  if (opts?.sessionId) qs.set("session_id", opts.sessionId);
  if (opts?.agentId) qs.set("agent_id", opts.agentId);
  const res = await apiFetch<{ data?: SubAgentSummary[] } | SubAgentSummary[]>(
    `/v1/spaces/${spaceId}/assistant/sub-agents?${qs.toString()}`,
    { session }
  );
  return Array.isArray(res) ? res : res.data ?? [];
}

export interface WorkspaceFile {
  path: string;
  size: number;
  uploaded: string;
}

export async function listAssistantFiles(spaceId: string, session: SessionCredentials): Promise<WorkspaceFile[]> {
  const res = await apiFetch<{ data: WorkspaceFile[] }>(`/v1/spaces/${spaceId}/assistant/files`, { session });
  return res.data;
}

/** A read workspace file: text inline (`content`), or a bounded binary (`encoding:"base64"` +
 *  `content_type`) that the UI can preview or offer as a download, or `too_large`. */
export interface WorkspaceFileContent {
  path: string;
  size?: number;
  content?: string;
  too_large?: boolean;
  encoding?: "base64";
  content_type?: string;
}

export async function readAssistantFile(spaceId: string, path: string, session: SessionCredentials): Promise<WorkspaceFileContent> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant/files/${path.split("/").map(encodeURIComponent).join("/")}`, { session });
}

// Phase 5: agent-authored deliverables — distinct from the workspace files above.
export interface ArtifactSummary {
  artifact_id: string;
  filename: string;
  content_type: string;
  size: number;
  uploaded: string;
}
export interface ArtifactContent {
  artifact_id: string;
  filename: string;
  content_type: string;
  content?: string;
  too_large?: boolean;
  binary?: boolean;
}
export interface ArtifactListPage {
  data: ArtifactSummary[];
  count: number;
  has_more: boolean;
  next_cursor?: string;
}
export async function listArtifactsPage(
  spaceId: string,
  session: SessionCredentials,
  options: { limit?: number; cursor?: string } = {},
): Promise<ArtifactListPage> {
  const query = new URLSearchParams();
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.cursor) query.set("cursor", options.cursor);
  const suffix = query.toString();
  return apiFetch<ArtifactListPage>(`/v1/spaces/${spaceId}/assistant/artifacts${suffix ? `?${suffix}` : ""}`, { session });
}
export async function listArtifacts(spaceId: string, session: SessionCredentials): Promise<ArtifactSummary[]> {
  return (await listArtifactsPage(spaceId, session)).data;
}
export async function getArtifact(spaceId: string, artifactId: string, session: SessionCredentials): Promise<ArtifactContent> {
  return apiFetch(`/v1/spaces/${spaceId}/assistant/artifacts/${encodeURIComponent(artifactId)}`, { session });
}
export async function deleteArtifact(spaceId: string, artifactId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/assistant/artifacts/${encodeURIComponent(artifactId)}`, { method: "DELETE", session });
}

export interface PrebuiltCapability {
  name: string;
  description: string;
  domain: string;
  requires_tier: number;
  operations: string[];
  source: "prebuilt";
}

export interface LearnedSkill {
  name: string;
  source: "learned";
}

export interface AssistantCapabilities {
  prebuilts: PrebuiltCapability[];
  skills: LearnedSkill[];
  prebuilt_count: number;
  skill_count: number;
}

/** What the assistant can actually do — built-in scripts plus the space's own learned skills.
 *  Metadata only; script source is deliberately not exposed to the end-user shell. */
export async function getAssistantCapabilities(
  spaceId: string,
  session: SessionCredentials,
  /** Step 15: pass the project id inside a project thread so the space-assistant-only
   *  orchestration scripts (create project/thread, spawn, schedule) are hidden — a project
   *  agent doesn't have them. */
  projectId?: string
): Promise<AssistantCapabilities> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  return apiFetch<AssistantCapabilities>(`/v1/spaces/${spaceId}/assistant/capabilities${qs}`, { session });
}

// ── Skills directory (the shared, fleet-learned template library a business can browse and pull
// individual skills from — distinct from Learned Skills above, which is what a space already has;
// see workers/agents/src/index.ts's /skills/directory and /skills/inherit) ────────────────────

export interface DirectorySkill {
  name: string;
  description: string;
  domain: string;
  version: number;
  requires_tier: number;
  installed: boolean;
}

/** Resolves the business's own template server-side — the caller never needs to know its id. A
 *  template-less space (none was picked, or no template ships a shared library) is a real,
 *  distinct 409, not an error the caller should surface as broken. */
export async function getSkillsDirectory(
  spaceId: string,
  session: SessionCredentials
): Promise<{ template_id: string; skills: DirectorySkill[] } | null> {
  try {
    return await apiFetch<{ template_id: string; skills: DirectorySkill[] }>(
      `/v1/skills/directory?space_id=${encodeURIComponent(spaceId)}`,
      { session }
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return null;
    throw e;
  }
}

/** names omitted = pull in everything the space is missing; a specific list = the directory's
 *  per-skill Add button. */
export async function inheritSkills(
  spaceId: string,
  session: SessionCredentials,
  names?: string[]
): Promise<{ inherited: string[]; skipped: string[] }> {
  return apiFetch(`/v1/skills/inherit`, {
    method: "POST",
    body: JSON.stringify({ space_id: spaceId, ...(names ? { names } : {}) }),
    session,
  });
}

// ── Businesses (Phase C — reseller-mode end users create/switch/invite into their own
// businesses) ─────────────────────────────────────────────────────────────────

export interface SpaceSummary {
  id: string;
  name: string;
  role: "member" | "admin" | "owner";
  membership_status: string;
  space_status: string;
  joined_at: string;
  template_id?: string | null;
  /** Certified template awaiting explicit owner/admin activation after provisioning. */
  pending_blueprint_id?: string | null;
}

/** List Spaces owned or joined by the signed-in user inside this product. */
export async function listMySpaces(productSpaceId: string, session: SessionCredentials): Promise<SpaceSummary[]> {
  // Membership is live authorization state (and drives the compatibility route that switches
  // active Spaces). Never reuse a cached roster after a create, invite, removal, or role change.
  const res = await apiFetch<{ data: SpaceSummary[]; count: number }>(`/v1/spaces/${productSpaceId}/my-spaces`, { session, cache: "no-store" });
  return res.data;
}

/** Read or save this Product user's last selected Space across authenticated devices. */
export function getPreferredProductSpace(productSpaceId: string, session: SessionCredentials): Promise<{ active_space_id: string | null }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(productSpaceId)}/product-users/me/active-space`, { session });
}

export function savePreferredProductSpace(productSpaceId: string, activeSpaceId: string, session: SessionCredentials): Promise<{ active_space_id: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(productSpaceId)}/product-users/me/active-space`, {
    method: "PUT", body: JSON.stringify({ active_space_id: activeSpaceId }), session,
  });
}

/** Retry a failed Space setup from its original durable provisioning intent. */
export function retrySpaceProvisioning(spaceId: string, session: SessionCredentials): Promise<{ status: "retry_queued" }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/provisioning/retry`, { method: "POST", session });
}

/** Create a user-owned Space in the current product. A selected template is optional. */
export async function createSpace(
  productSpaceId: string,
  session: SessionCredentials,
  input: { name: string; template_listing_id?: string; blueprint_id?: string; assistant_email_mode?: "none"|"naelao_managed"|"user_connected" }
): Promise<{ id: string; name: string; status: string; pending_blueprint_id?: string }> {
  return apiFetch(`/v1/spaces/${productSpaceId}/spaces`, { method: "POST", body: JSON.stringify(input), session });
}

export interface SpaceTemplateListing {
  id: string;
  space_type_id: string;
  name: string;
  description: string;
  author_name: string;
  price_cents: number;
  pricing_model: string;
  /** Marketplace-declared features whose availability can depend on the Space plan. */
  planGatedFeatures?: string[];
  requirements?: {
    extensions: Array<{ id: string; version?: string }>;
    credentials: Array<{ name: string; description: string; required: boolean }>;
    runtimes: Array<{ project_id: string; id: string; required: boolean; capabilities: string[] }>;
    /** Declared Project runtime: approved image profile, size, plan floor and allocation credits per hour (MS-51). */
    runtime_profiles?: Array<{ project_id: string; image_profile: string; size_profile: string | null; required: boolean; minimum_plan: string | null; credits_per_hour: number | null }>;
  };
}

/** Published, FDE-authored Space Templates from the Naelao marketplace. */
export async function listSpaceTemplates(session: SessionCredentials): Promise<SpaceTemplateListing[]> {
  const pageSize = 100;
  const templates = new Map<string, SpaceTemplateListing>();
  for (let page = 1; page <= 1_001; page++) {
    const query = new URLSearchParams({ per_page: String(pageSize), page: String(page), sort: "newest" });
    const result = await apiFetch<{ data?: SpaceTemplateListing[]; meta?: { total?: number } }>(`/v1/marketplace?${query}`, {
      session, cache: "no-store",
    });
    const rows = Array.isArray(result.data) ? result.data : [];
    for (const template of rows) templates.set(template.id, template);
    const total = result.meta?.total;
    if (rows.length < pageSize || (Number.isSafeInteger(total) && templates.size >= (total as number))) {
      return [...templates.values()];
    }
    // The Marketplace API bounds offsets at 100,000. Fail visibly if the catalog grows
    // past that bound instead of presenting an incomplete list as the complete catalog.
    if (page === 1_001) throw new Error("Marketplace template catalog exceeds the supported paging range.");
  }
  return [...templates.values()];
}

export async function forkSpaceTemplate(rootSpaceId: string, listingId: string, session: SessionCredentials): Promise<{ space_type_id: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(rootSpaceId)}/template-listings/${encodeURIComponent(listingId)}/fork`, { method: "POST", session });
}

export type SpaceTemplateFilesystemGrant = { path: string; access: "READ" | "READ_WRITE" };
export type SpaceTemplateSetupValue = string | number | boolean;
export type SpaceTemplateSetupValues = Record<string, Record<string, SpaceTemplateSetupValue>>;
export interface SpaceTemplateSetupMigrationPreview {
  blueprint_id: string;
  installed_artifact_sha256: string;
  installed_listing_id: string;
  setup_revision: number;
  source_artifact_sha256: string;
  source_listing_id: string;
  setup_schema_version: 1 | 2 | null;
  setup_schema_groups: Array<{ project_id: string; project_name: string; fields: import("@naelao/agent-sdk").BlueprintSetupField[] }>;
  setup_migration_operations: Array<
    | { kind: "rename"; fromProjectId: string; fromFieldId: string; toProjectId: string; toFieldId: string }
    | { kind: "drop"; projectId: string; fieldId: string }
    | { kind: "default"; projectId: string; fieldId: string; value: string | number | boolean }
  >;
  values: SpaceTemplateSetupValues;
  missing_required: Array<{ project_id: string; field_id: string; label: string }>;
}
export function previewSpaceTemplateSetupUpdate(spaceId: string, blueprintId: string, session: SessionCredentials,
  input: { source_listing_id: string; source_artifact_sha256: string; expected_artifact_sha256: string; expected_setup_revision: number; owner_values?: SpaceTemplateSetupValues }): Promise<SpaceTemplateSetupMigrationPreview> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/setup-update-preview`, {
    method: "POST", session, body: JSON.stringify(input), cache: "no-store",
  });
}
export function applySpaceTemplateSetupUpdate(spaceId: string, blueprintId: string, session: SessionCredentials,
  input: { source_listing_id: string; source_artifact_sha256: string; expected_artifact_sha256: string; expected_setup_revision: number;
    setup_values: SpaceTemplateSetupValues; clear_fields?: Array<{ project_id: string; field_id: string }>; confirm_data_loss?: boolean }): Promise<{
    applied: true; event_id: string; blueprint_id: string; artifact_sha256: string; listing_id: string; setup_revision: number; updated_at: string;
  }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/setup-update-apply`, {
    method: "POST", session, body: JSON.stringify({ ...input, confirmed: true, confirm_data_loss: input.confirm_data_loss === true }),
  });
}
export interface SpaceTemplateActivationResult extends Record<string, unknown> {
  projectIds?: string[];
  runtimeProfiles?: {
    decisions: NonNullable<SpaceTemplateActivationPreview["runtime_profiles"]>;
    applied: Array<{ project_id: string; project_label: string; image_profile: string; size_profile: "lite" | "standard-1" | "standard-2" | "standard-3" | "standard-4"; status: "applied" | "retry_required"; error_code?: string }>;
  };
  coordinationSingletonPolicyApplication?: {
    status: "not_requested" | "applied" | "existing_policy_preserved" | "active_duplicates" | "retry_in_settings";
    singleton_capability_keys?: string[];
    revision?: number;
  };
}
export async function activateSpaceTemplate(spaceId: string, blueprintId: string, session: SessionCredentials,
  approvedSharedFilesystem: Record<string, SpaceTemplateFilesystemGrant[]> = {}, setupValues: SpaceTemplateSetupValues = {}, applyCoordinationDefault = false,
  confirmExtensionRequirements = false, applyCoordinationSingletonDefault = false,
  projectKnowledgeSelections: Record<string, Record<string, string[]>> = {},
  subspaceRoleBindings: Record<string, string> = {}): Promise<SpaceTemplateActivationResult> {
  return apiFetch<SpaceTemplateActivationResult>(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/activate`, {
    method: "POST", session, body: JSON.stringify({ approved_shared_filesystem: approvedSharedFilesystem, setup_values: setupValues,
      apply_coordination_default: applyCoordinationDefault, apply_coordination_singleton_default: applyCoordinationSingletonDefault,
      extension_requirements_reviewed: confirmExtensionRequirements, project_knowledge_selections: projectKnowledgeSelections,
      ...(Object.keys(subspaceRoleBindings).length ? { subspace_role_bindings: subspaceRoleBindings } : {}) }),
  });
}
export interface SpaceTemplateSetupDraftSnapshot {
  exists: boolean;
  binding_matches: boolean;
  revision: number;
  values?: SpaceTemplateSetupValues;
  updated_at?: string;
}
export function getSpaceTemplateSetupDraft(spaceId: string, blueprintId: string, session: SessionCredentials): Promise<SpaceTemplateSetupDraftSnapshot> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/setup-draft`, { session, cache: "no-store" });
}
export function saveSpaceTemplateSetupDraft(spaceId: string, blueprintId: string, session: SessionCredentials,
  values: SpaceTemplateSetupValues, expectedRevision: number, replaceContext = false): Promise<SpaceTemplateSetupDraftSnapshot> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/setup-draft`, {
    method: "PUT", session, body: JSON.stringify({ values, expected_revision: expectedRevision, replace_context: replaceContext }),
  });
}

export interface SpaceTemplateInstallationRecord {
  blueprint_id: string;
  artifact_sha256: string;
  listing_id: string | null;
  setup_schema_version: 1 | 2 | null;
  setup_revision: number;
  required_extension_ids: string[];
  project_ids: string[];
  status: "installing" | "installed" | "failed";
  lifecycle_state: "active" | "detached";
  detached_by: string | null;
  detached_at: string | null;
  lifecycle_events: Array<{ action: "detached" | "reattached"; actor_id: string; created_at: string }>;
  extension_requirements_review?: { reviewed_by: string; reviewed_at: string; requirements_sha256: string;
    project_knowledge_selections?: Record<string, Record<string, string[]>> };
  error_code: string | null;
  created_at: string;
  updated_at: string;
  source_update?: {
    status: "current" | "update_available" | "source_unavailable" | "unknown_legacy";
    checked_at: string;
    source_listing_id: string | null;
    source_artifact_sha256: string | null;
    terms_changed: boolean | null;
    setup_schema_changed: boolean | null;
    setup_migration_available: boolean;
    added_required_extensions: string[];
    removed_required_extensions: string[];
    changed_required_extension_versions: Array<{ extension_id: string; installed_version: string | null; source_version: string | null }>;
  };
}

export interface SpaceTemplateInstallationLifecyclePreview {
  blueprint_id: string;
  operation: "detach" | "reattach";
  artifact_sha256: string;
  setup_revision: number;
  lifecycle_state: "active" | "detached";
  generated_project_ids: string[];
  required_extension_ids: string[];
  effects: {
    template_setup_association: "detached" | "reattached";
    pending_setup_draft: "deleted" | "unchanged";
    saved_setup_values: "retained";
    generated_projects: "preserved";
    required_extensions: "preserved";
    project_knowledge_grants: "preserved";
    provider_connections: "unchanged";
    licenses_and_recurring_charges: "unchanged";
  };
}

export function previewSpaceTemplateInstallationLifecycle(spaceId: string, blueprintId: string, session: SessionCredentials,
  operation: "detach" | "reattach"): Promise<SpaceTemplateInstallationLifecyclePreview> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/lifecycle-preview`, {
    method: "POST", session, body: JSON.stringify({ operation }), cache: "no-store",
  });
}

export function applySpaceTemplateInstallationLifecycle(spaceId: string, session: SessionCredentials,
  preview: SpaceTemplateInstallationLifecyclePreview): Promise<{
    applied: true; event_id: string; blueprint_id: string; lifecycle_state: "active" | "detached";
    detached_by: string | null; detached_at: string | null; generated_project_ids: string[]; required_extension_ids: string[];
    effects: SpaceTemplateInstallationLifecyclePreview["effects"];
  }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(preview.blueprint_id)}/lifecycle-apply`, {
    method: "POST", session, body: JSON.stringify({ operation: preview.operation, expected_artifact_sha256: preview.artifact_sha256,
      expected_setup_revision: preview.setup_revision, expected_lifecycle_state: preview.lifecycle_state, confirmed: true }), cache: "no-store",
  });
}

export function listSpaceTemplateInstallations(spaceId: string, session: SessionCredentials): Promise<{ installations: SpaceTemplateInstallationRecord[] }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/installations`, { session, cache: "no-store" });
}

export interface SpaceTemplateActivationPreview {
  ready: boolean; blueprint_id: string; target_space_id: string;
  projects: Array<{ project_id: string; project_name: string }>;
  business_roles: Array<{ id: string; name: Record<string, string>; description: Record<string, string> | null;
    recommended_space_role: "member" | "admin" | null; resource_requests: Array<{ resource:
      | { kind: "project"; projectId: string } | { kind: "extension"; extensionId: string }
      | { kind: "microapp"; extensionId: string; microappId: string } | { kind: "knowledge"; extensionId: string; knowledgeId: string }
      | { kind: "collection"; extensionId: string; collectionId: string }
      | { kind: "shared_data"; projectId: string; extensionId: string; microappId: string; collectionId: string };
      actions: string[]; purpose: Record<string, string> }>;
    resource_reviews: Array<{ resource: SpaceTemplateActivationPreview["business_roles"][number]["resource_requests"][number]["resource"];
      availability: "planned_project" | "installed" | "available_in_catalog" | "declared_only" | "unavailable" | "resource_not_declared" | "unsupported";
      requested_actions: string[]; declared_actions: string[]; effective_role_actions: string[];
      access_state: "not_granted_by_proposal"; grants_applied: false; cost_estimate: null; cost_reason: "no_role_budget_rate_contract" }>;
    assistant: { mode?: "inherit" | "read_only" | "none"; instructions?: Record<string, string>; allowedActions?: string[] } | null;
    onboarding_steps: Array<{ id: string; title: Record<string, string>; instructions: Record<string, string>; required: boolean }>;
    spending_suggestion: { monthlyCredits?: number; approvalActions?: string[] } | null;
    status: "proposal_requires_owner_review"; grants_applied: false }>;
  coordination_defaults: { memberFactsEnabled?: boolean; singletonCapabilityKeys?: string[] } | null;
  expected_usage_defaults: SpaceTemplateExpectedUsageV1 | null;
  coordination_policy_current: { configured: boolean; member_facts_enabled: boolean; revision: number; active_member_facts: number } | null;
  coordination_singleton_policy_current: { configured: boolean; singleton_capability_keys: string[]; revision: number } | null;
  setup_schema_version: 1 | 2 | null;
  setup_fields: Array<{ project_id: string; project_name: string; fields: import("@naelao/agent-sdk").BlueprintSetupField[] }>;
  assistant_channel_defaults: Pick<import("@naelao/agent-sdk").AssistantChannelTemplateDefaults, "spaceAssistant" | "projectAssistants"> | null;
  dependencies: Array<{ extension_id: string; status: "installed" | "version_unpinned" | "disabled" | "not_active" | "installable" | "unavailable" | "version_mismatch"; required_version?: string; available_version?: string; required_digest?: string; available_digest?: string; summary?: {
    primitives: Array<{ kind: string; id: string; capabilities: string[]; permissions: string[]; permission_grants?: Array<{ scope: string; resource: string; action: string }>; tools?: string[]; scope?: string; provider?: string; inbound_events?: string[]; outbound_events?: string[]; resources?: { cpu_cores: number; memory_mb: number; timeout_seconds: number }; network_policy?: string; gadget_reads?: Array<{ gadget_id: string; tables: string[] }> }>;
    capabilities: string[]; permissions: string[];
    commands: string[]; background_jobs: Array<{ id: string; schedule?: string; memory_scope: string }>;
    widgets: Array<{ event: string; component: string }>;
    connections: Array<{ id: string; provider: string; purpose: string; required: boolean }>;
    knowledge: Array<{ id: string; purpose: string; access: string }>;
    shared_filesystem: Array<{ path: string; access: "READ" | "READ_WRITE" }>;
    approved_shared_filesystem?: Array<{ path: string; access: "READ" | "READ_WRITE" }>;
    worker_roles: Array<{ id: string; execution: string; invocation: string; primitive_ids: string[]; gadget_actions: Array<{ gadget_id: string; operations: string[]; tables: string[] }> }>;
  } }>;
  extension_connections: Array<{ extension_id: string; connection_id: string; provider: string; purpose: string; required: boolean; status: "unsupported" | "optional_unsupported" }>;
  extension_requirements: {
    knowledge: Array<{ extension_id: string; knowledge_id: string; purpose: string; access: "member_only" | "owner_published_external"; required: boolean; status: "available" | "unavailable"; package_purpose?: string }>;
    actions: Array<{ extension_id: string; primitive_id: string; scope: string; resource: string; action: string; purpose: string; required: boolean; status: "available" | "unavailable" }>;
  };
  runtime_requirements: Array<{ project_id: string; runtime_id: string; required: boolean; status: "installable" | "unavailable" | "deferred"; reason: "runtime_provisioning_unavailable" | "owner_approval_required" | "runtime_not_deployed" | "runtime_capability_mismatch" | "subscription_plan_required" | "subscription_resource_limit" | "subscription_slot_limit" | "project_execution_ceiling_required" | "optional_runtime_omitted"; project_slots_required?: number; project_slots_limit?: number; resources?: { cpu_cores: number; memory_mb: number } }>;
  runtime_profiles?: Array<{ project_id: string; project_index: number; image_profile: string; size_profile: string | null; required: boolean; status: "selected" | "downgraded" | "blocked"; reason: string | null; minimum_plan: string | null; credits_per_hour: number | null }>;
  setup_credentials: Array<{ name: string; description: string; required: boolean }>;
  blockers: string[]; requires_human_activation: true; installs_or_grants_applied: false;
  subspace_roles?: Array<{ key: string; name: string; description?: string }>;
  route_proposals?: Array<{ source_role: string; target_role: string; allowed_kinds: string[]; allow_reply: boolean }>;
  subspace_mapping_options?: Array<{ id: string; name: string }>;
  security: { publishable: boolean; blockers?: string[] };
  evaluation: { passed: number; total: number; evidence: "literal-lint" | "state-delta"; issued_at: string };
  cost_estimate: {
    status: "partial" | "unavailable";
    currency: "USD";
    as_of: string;
    known_one_time_costs: Array<{
      component: "marketplace_template_license";
      amount_cents: number;
      basis: "recorded_purchase" | "current_zero_price_listing";
      already_paid: boolean;
      paid_at?: string;
    }>;
    not_estimated: string[];
    total_estimate_cents: null;
    managed_model_catalog_status: "available" | "unavailable";
    available_managed_models: Array<{
      provider: "cloudflare"; service_id: "workers-ai"; operation_name: "generate-text"; model_id: string;
      region: "global"; price_version: string; credits_per_operation: number; max_credits_per_operation: number;
      max_output_tokens: number; max_operations_per_period: number | null; valid_until: string;
    }>;
    managed_model_scenario: null | {
      status: "estimated" | "unavailable"; basis: "customer_entered_operation_assumption" | "template_author_operation_assumption"; model_id: string;
      provider: "cloudflare"; service_id: "workers-ai"; operation_name: "generate-text"; region: "global";
      price_version?: string; credit_unit: "naelao_credit"; credits_per_operation?: number; operations_per_month: number;
      max_credits_per_operation?: number; projected_credits?: number; max_output_tokens?: number; max_operations_per_period?: number | null;
      within_plan_operation_limit?: boolean | null; rate_valid_until?: string;
      customer_budget_comparison?: {
        basis: "customer_entered_planning_assumption"; credits_per_month: number;
        within_projected_credits: boolean | null; enforcement: "not_enforced";
      };
      reason?: "active_model_entitlement_unavailable" | "model_rate_catalog_unavailable" | "projection_out_of_range";
    };
    expected_monthly_usage: null | {
      basis: "customer_entered_assumption" | "template_author_assumption";
      conversations: number;
      interactions_per_conversation: number;
      projected_interactions: number;
      estimated_cost_cents: null;
      model_id?: string;
      model_calls_per_interaction?: number;
      model_credits_budget_per_month?: number;
    };
    reason?: "selected_listing_not_recorded" | "listing_price_unavailable";
  };
}
export interface SpaceTemplateExpectedUsageV1 {
  conversations_per_month: number;
  interactions_per_conversation: number;
  managed_model_id?: string;
  model_calls_per_interaction?: number;
  model_credits_budget_per_month?: number;
}
export function previewSpaceTemplateActivation(spaceId: string, blueprintId: string, session: SessionCredentials,
  expectedUsage?: SpaceTemplateExpectedUsageV1): Promise<SpaceTemplateActivationPreview> {
  const query = expectedUsage ? `?${new URLSearchParams({ conversations_per_month: String(expectedUsage.conversations_per_month),
    interactions_per_conversation: String(expectedUsage.interactions_per_conversation),
    ...(expectedUsage.managed_model_id ? { managed_model_id: expectedUsage.managed_model_id } : {}),
    ...(expectedUsage.model_calls_per_interaction === undefined ? {} : { model_calls_per_interaction: String(expectedUsage.model_calls_per_interaction) }),
    ...(expectedUsage.model_credits_budget_per_month === undefined ? {} : { model_credits_budget_per_month: String(expectedUsage.model_credits_budget_per_month) }) })}` : "";
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/blueprints/${encodeURIComponent(blueprintId)}/activation-preview${query}`, { session, cache: "no-store" });
}

export interface SpaceAnalytics {
  window_days: number;
  runs: { total: number; completed: number; failed: number; success_rate: number | null; vs_prior_period: number | null };
  autonomy: { tracked_runs: number; approval_interrupted_runs: number; completed_with_approval: number; completed_without_approval: number; completion_without_approval_rate: number | null; approval_requests: number };
  reliability: { avg_completion_duration_ms: number | null; recovered_runs: number; completed_runs_with_duration: number; recovery_rate: number | null; repeated_mutation_calls: number };
  credits: { used: number; vs_prior_period: number | null };
  tokens_used: number;
  by_agent: Array<{ agent_id: string; runs: number; completed: number; failed: number; success_rate: number | null; credits: number }>;
  daily: Array<{ day: string; credits: number; runs: number; by_bot: Array<{ bot_id: string | null; runs: number; credits: number }> }>;
  /** Per bot (project) totals; bot_id null is the Space assistant. */
  bots: Array<{ bot_id: string | null; name: string; runs: number; completed: number; failed: number; success_rate: number | null; credits: number }>;
  /** How people answered approvals; null when the approvals store could not be reached. */
  decisions: { approved: number; declined: number; expired: number; pending: number; median_answer_ms: number | null } | null;
  safety: { runs_recovered: number; runs_failed_for_good: number; paused_by_you: number; actions_blocked: number; sign_ins_expired: number | null; recorded_since: string | null };
  heartbeats: { completed_with_work: number; failed: number; by_trigger: Array<{ trigger: string; failed: number }> };
  structure: { projects: number; threads: number };
}

/** Analytics page — pure aggregate rollups of agent_activity_log, safe for any Space member
 *  (see the route's own header on the spaces worker for why this differs from the builder-only
 *  agent-activity/agent-diagnostics endpoints it shares a table with). */
export async function getSpaceAnalytics(spaceId: string, session: SessionCredentials, window: "7d" | "14d" | "30d" | "90d" = "7d"): Promise<SpaceAnalytics> {
  return apiFetch(`/v1/spaces/${spaceId}/agent-analytics?window=${window}`, { session });
}

export interface SpaceMember {
  end_user_id: string;
  role: "member" | "admin" | "owner";
  status: string;
  joined_at: string;
  display_name?: string | null;
  /** Sent by the memberships route; used when a member has no display name. */
  email?: string | null;
}

export async function listSpaceMembers(spaceId: string, session: SessionCredentials): Promise<SpaceMember[]> {
  const res = await apiFetch<{ data: SpaceMember[]; count: number }>(`/v1/spaces/${spaceId}/memberships`, { session });
  return res.data;
}

/** Owner/admin: change one member's role. Only an owner may grant or remove owner; the server
 *  refuses self-promotion and removing the last owner. */
export async function updateSpaceMemberRole(spaceId: string, endUserId: string, role: SpaceMember["role"], session: SessionCredentials): Promise<{ end_user_id: string; role: SpaceMember["role"]; changed: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/memberships/${encodeURIComponent(endUserId)}`, {
    method: "PATCH", body: JSON.stringify({ role }), session,
  });
}

/** D02.W3: owner/admin removes a member from the Space (DELETE membership). */
export async function removeSpaceMember(spaceId: string, endUserId: string, session: SessionCredentials): Promise<{ end_user_id: string; removed: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/memberships/${encodeURIComponent(endUserId)}`, { method: "DELETE", session });
}

/** D02.W3: owner/admin suspends a member; the member keeps no access until reinstated. */
export async function suspendSpaceMember(spaceId: string, endUserId: string, session: SessionCredentials): Promise<{ end_user_id: string; suspended: boolean; changed: boolean }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/memberships/${encodeURIComponent(endUserId)}/suspend`, { method: "POST", body: "{}", session });
}

/** Chat-history retention window in days; null keeps chats forever (the default). */
export type ChatRetentionDays = 30 | 90 | 365 | null;

export async function getChatRetention(spaceId: string, session: SessionCredentials): Promise<{ retention_days: ChatRetentionDays; updated_at: string | null; last_swept_at: string | null }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/chat-retention`, { session, cache: "no-store" });
}

export async function setChatRetention(spaceId: string, retentionDays: ChatRetentionDays, session: SessionCredentials): Promise<{ retention_days: ChatRetentionDays }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/chat-retention`, {
    method: "PUT", body: JSON.stringify({ retention_days: retentionDays }), session,
  });
}

export interface SpaceMemberInvitation {
  id: string;
  role: "viewer" | "member" | "admin";
  status: "pending" | "accepted" | "revoked" | "expired";
  blueprint_id: string | null;
  artifact_sha256: string | null;
  business_role_id: string | null;
  created_at: string;
  expires_at: string;
  redeemed_by: string | null;
  redeemed_at: string | null;
  revoked_by: string | null;
  revoked_at: string | null;
}

export interface SpaceBusinessRoleReview {
  id: string;
  end_user_id: string;
  membership_created_at: string;
  membership_role: string;
  blueprint_id: string;
  artifact_sha256: string;
  business_role_id: string;
  status: "proposal_only" | "revoked";
  grants_applied: false;
  reviewed_by: string;
  reviewed_at: string;
  revoked_by: string | null;
  revoked_at: string | null;
}

export interface SpaceBusinessRoleOptionCatalog {
  blueprints: Array<{ blueprint_id: string; artifact_sha256: string;
    roles: Array<{ id: string; name: Record<string, string>; recommended_space_role: string }> }>;
  grants_applied: false;
}

export interface MySpaceBusinessRole {
  id: string;
  status: "proposal_only" | "revoked" | "stale";
  grants_applied: false;
  blueprint_id?: string;
  artifact_sha256?: string;
  business_role_id?: string;
  name?: Record<string, string>;
  description?: Record<string, string>;
  onboarding_steps?: Array<{ id: string; title: Record<string, string>; instructions: Record<string, string>; required: boolean }>;
  assistant_policy?: { mode?: "inherit" | "read_only" | "none"; instructions?: Record<string, string>; allowedActions?: string[] } | null;
  reviewed_at?: string;
}

export async function listMySpaceBusinessRoles(spaceId: string, session: SessionCredentials): Promise<{ space_role: "owner" | "admin" | "moderator" | "member" | "viewer"; roles: MySpaceBusinessRole[] }> {
  const result = await apiFetch<{ space_role: "owner" | "admin" | "moderator" | "member" | "viewer"; data: MySpaceBusinessRole[]; grants_applied: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/my-business-roles`, { session, cache: "no-store" });
  return { space_role: result.space_role, roles: result.data ?? [] };
}

export function listSpaceBusinessRoleOptions(spaceId: string, session: SessionCredentials) {
  return apiFetch<SpaceBusinessRoleOptionCatalog>(`/v1/spaces/${encodeURIComponent(spaceId)}/business-role-options`, { session, cache: "no-store" });
}

export async function listSpaceMemberInvitations(spaceId: string, session: SessionCredentials): Promise<SpaceMemberInvitation[]> {
  const result = await apiFetch<{ data: SpaceMemberInvitation[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/member-invitations`, { session, cache: "no-store" });
  return result.data ?? [];
}

export function createSpaceMemberInvitation(spaceId: string, session: SessionCredentials, input: {
  email: string; role: "viewer" | "member" | "admin"; blueprint_id?: string; business_role_id?: string;
}) {
  return apiFetch<{ id: string; role: string; status: "pending"; business_role_id: string | null; grants_applied: false;
    expires_in_seconds: number; delivery: "accepted" | "queued" | "failed" }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/member-invitations`, { method: "POST", session, body: JSON.stringify(input) });
}

export function revokeSpaceMemberInvitation(spaceId: string, session: SessionCredentials, invitationId: string) {
  return apiFetch<{ id: string; status: "revoked" }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/member-invitations/${encodeURIComponent(invitationId)}`,
    { method: "DELETE", session, body: "{}" });
}

export function redeemSpaceMemberInvitation(spaceId: string, session: SessionCredentials, invitationId: string, token: string) {
  return apiFetch<{ id: string; status: "accepted"; role: string; business_role_id: string | null;
    role_review?: { id: string; status: string; grants_applied: false } | null; grants_applied?: false; replayed: boolean }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/member-invitations/${encodeURIComponent(invitationId)}/redeem`,
    { method: "POST", session, body: JSON.stringify({ token }) });
}

export async function listSpaceBusinessRoleReviews(spaceId: string, session: SessionCredentials): Promise<SpaceBusinessRoleReview[]> {
  const result = await apiFetch<{ data: SpaceBusinessRoleReview[]; grants_applied: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/member-role-reviews`, { session, cache: "no-store" });
  return result.data ?? [];
}

export function createSpaceBusinessRoleReview(spaceId: string, session: SessionCredentials, input: {
  blueprint_id: string; end_user_id: string; business_role_id: string;
}) {
  return apiFetch<{ id: string; status: "proposal_only"; business_role_id: string; grants_applied: false; reviewed_at: string }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/member-role-reviews`, { method: "POST", session, body: JSON.stringify(input) });
}

export function revokeSpaceBusinessRoleReview(spaceId: string, session: SessionCredentials, reviewId: string) {
  return apiFetch<{ id: string; status: "revoked"; grants_applied: false }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/member-role-reviews/${encodeURIComponent(reviewId)}`,
    { method: "DELETE", session, body: "{}" });
}

// Legacy business-plan and credit-pack checkout APIs were removed. Platform subscriptions
// remain available through the Naelao billing API; FDE template purchases use the marketplace API.

// F-39: read-only workspace file viewer for a project.
export interface WorkspaceFile { path: string; size: number; uploaded: string }
export async function listWorkspaceFiles(spaceId: string, projectId: string, session: SessionCredentials): Promise<WorkspaceFile[]> {
  const res = await apiFetch<{ data: WorkspaceFile[] }>(`/v1/spaces/${spaceId}/projects/${projectId}/workspace/files`, { session });
  return res.data ?? [];
}
export async function readWorkspaceFile(spaceId: string, projectId: string, path: string, session: SessionCredentials): Promise<WorkspaceFileContent> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${projectId}/workspace/files/${path.split("/").map(encodeURIComponent).join("/")}`, { session });
}

export type DocumentNodeLeaseOperation = "claim" | "renew" | "release";
export async function updateDocumentNodeLease(
  spaceId: string, projectId: string, nodeId: string, operation: DocumentNodeLeaseOperation, session: SessionCredentials
): Promise<{ acquired?: boolean; renewed?: boolean; released?: boolean; error_code?: string; holderType?: string; holderId?: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${projectId}/document-nodes/${encodeURIComponent(nodeId)}/lease`, {
    method: "POST", body: JSON.stringify({ operation }), session,
  });
}

// §A1.17 Phase S: local-machine-as-container grants — a business member opting THEIR OWN
// machine in so the business's assistant can read/write files or run exact commands on it. The
// spaces worker filters GET to the caller's own grants automatically (requireSpaceMembership
// + SpaceDO's user_id filter) — never trust a client-supplied user_id for that.
export interface LocalGrant {
  id: string;
  space_id: string;
  project_id: string | null;
  user_id: string;
  grant_type: "read" | "write" | "readwrite" | "exec";
  directory?: string | null;
  commands: string[];
  created_at: string;
}

export async function listLocalGrants(
  spaceId: string,
  session: SessionCredentials,
  opts?: { projectId?: string }
): Promise<LocalGrant[]> {
  const qs = opts?.projectId ? `?project_id=${encodeURIComponent(opts.projectId)}` : "";
  const res = await apiFetch<{ data: LocalGrant[] }>(`/v1/spaces/${spaceId}/local-grants${qs}`, { session });
  return res.data;
}

export async function createLocalGrant(
  spaceId: string,
  session: SessionCredentials,
  input: { grant_type: "read" | "write" | "readwrite" | "exec"; directory?: string; commands?: string[]; project_id?: string }
): Promise<LocalGrant> {
  return apiFetch(`/v1/spaces/${spaceId}/local-grants`, { method: "POST", body: JSON.stringify(input), session });
}

export async function deleteLocalGrant(spaceId: string, grantId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/local-grants/${encodeURIComponent(grantId)}`, { method: "DELETE", session });
}

export interface LocalTunnelConnectInfo {
  token: string;
  space_id: string;
  user_id: string;
  connect_path: string;
  expires_in_seconds: number;
}

export async function mintLocalTunnelConnectToken(spaceId: string, session: SessionCredentials): Promise<LocalTunnelConnectInfo> {
  return apiFetch(`/v1/spaces/${spaceId}/local-tunnel/connect-token`, { method: "POST", session });
}

export interface NamedMachineGrant {
  id: string; actorId: string; projectId?: string; expiresAt: number;
  roots: Array<{ path: string; access: "read" | "write" | "readwrite" }>;
  commands: string[]; inference: boolean; shellAccess?: "sandboxed";
  externalUse?: Array<"capability" | "fallback">;
}
export interface NamedTunnel {
  machineId: string; name: string; status: "active" | "revoked" | "removed"; ownerId: string;
  hardware: { platform: string; arch: string; cpuCount: number; memoryBytes: number; capabilities: string[]; apps?: Array<{ id: string; version?: string; connectionId?: string; authenticatedAt?: number }> };
  grants: NamedMachineGrant[]; heartbeatAt?: number;
}
export interface TunnelEnrollment {
  enrollmentToken: string; expiresAt: number; tenantId: string; spaceId: string; name: string;
}
export async function listNamedTunnels(spaceId: string, session: SessionCredentials): Promise<NamedTunnel[]> {
  const result = await apiFetch<{ machines: NamedTunnel[] }>(`/v1/spaces/${encodeURIComponent(spaceId)}/tunnels`, { session });
  return result.machines ?? [];
}
export function createTunnelEnrollment(spaceId: string, session: SessionCredentials, input: { name: string; grants: NamedMachineGrant[] }): Promise<TunnelEnrollment> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/tunnels/enrollment`, { method: "POST", body: JSON.stringify(input), session });
}
export async function updateNamedTunnel(spaceId: string, machineId: string, action: "rename" | "revoke" | "remove" | "grants", session: SessionCredentials, body: Record<string, unknown> = {}): Promise<NamedTunnel> {
  const result = await apiFetch<{ machine: NamedTunnel }>(`/v1/spaces/${encodeURIComponent(spaceId)}/tunnels/${encodeURIComponent(machineId)}/${action}`, { method: "POST", body: JSON.stringify(body), session });
  return result.machine;
}

// ── Knowledge Base (WS-4: optional project_id isolates a document to a project's own KB;
// omitted = the pre-existing space-wide default) ─────────────────────────────────────────────

export interface KbDocument {
  id: string;
  space_id: string;
  project_id: string | null;
  title: string;
  source_url: string | null;
  content_type: "text" | "url" | "code" | "pdf" | "docx" | "xlsx" | "pptx" | "image";
  status: "pending" | "processing" | "indexed" | "flagged" | "failed" | "deleting" | "reindex_required";
  chunk_count: number;
  source_adapter?: "manual" | "website" | "connector";
  source_revision?: number;
  source_state?: "current" | "stale" | "revoked" | "unsupported";
  source_requested_url?: string | null;
  source_last_attempt_at?: string | null;
  source_last_success_at?: string | null;
  source_next_attempt_at?: string | null;
  source_refresh_failures?: number;
  source_last_error_code?: string | null;
  source_refresh_schedule_enabled?: 0 | 1;
  source_refresh_schedule_available?: boolean;
  source_refresh_interval_hours?: 24 | 168 | null;
  source_refresh_next_run_at?: string | null;
  source_refresh_last_run_at?: string | null;
  source_refresh_last_result?: "updated" | "unchanged" | "failed" | "paused" | null;
  source_refresh_last_error_code?: string | null;
  created_at: string;
  updated_at: string;
}

export async function listKbDocuments(spaceId: string, session: SessionCredentials, projectId?: string): Promise<KbDocument[]> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  const res = await apiFetch<{ data: KbDocument[]; count: number }>(`/v1/spaces/${spaceId}/kb/documents${qs}`, { session });
  return res.data;
}

export type KnowledgePdfPreview = KnowledgeFilePreview;

export interface WebsiteKnowledgePreview {
  content: string;
  requested_url: string;
  final_url: string;
  content_type: string;
  preview_sha256: string;
  preview_token: string;
  expires_in_seconds: number;
  warnings: string[];
  refresh_operation_id?: string;
  expected_source_revision?: number;
}

export interface WebsiteKnowledgeCrawlResult {
  operation_id: string;
  status: "partial" | "completed" | "paused" | "running";
  continuation_available: boolean;
  lease_expires_at?: string | null;
  limits: { max_pages: number; max_depth: number; max_page_bytes: number; max_total_bytes: number;
    max_links_per_page: number; max_redirects: number; elapsed_ms_per_request: number };
  totals: { page_count: number; byte_count: number; queued_count: number; retryable_count: number };
  pages: Array<{ requested_url: string; final_url: string | null; depth: number; status: string;
    content_sha256: string | null; byte_count: number; error_code: string | null }>;
}

export async function getWebsiteKnowledgeCrawlCapability(spaceId: string, projectId: string, session: SessionCredentials) {
  return apiFetch<{ available: boolean; max_pages: number; max_depth: number; active_operations_per_tenant: number;
    requires_owner_site_terms_confirmation: boolean }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/sources/website/crawl/capability`,
    { session, cache: "no-store" },
  );
}

export async function previewWebsiteKnowledgeCrawl(spaceId: string, projectId: string, session: SessionCredentials, input: {
  connection_id: string; url: string; idempotency_key: string; max_pages: number; max_depth: number;
  owner_confirmed_site_terms: true;
}): Promise<WebsiteKnowledgeCrawlResult> {
  return apiFetch<WebsiteKnowledgeCrawlResult>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/sources/website/crawl/preview`,
    { method: "POST", body: JSON.stringify(input), session, cache: "no-store" },
  );
}

export async function getWebsiteKnowledgeCrawlStatus(spaceId: string, projectId: string, operationId: string, session: SessionCredentials) {
  if (!/^[0-9a-f-]{36}$/i.test(operationId)) throw new Error("Invalid website crawl operation id");
  return apiFetch<WebsiteKnowledgeCrawlResult>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/sources/website/crawl/operations/${encodeURIComponent(operationId)}`,
    { session, cache: "no-store" },
  );
}

export async function cancelWebsiteKnowledgeCrawl(spaceId: string, projectId: string, operationId: string, session: SessionCredentials) {
  if (!/^[0-9a-f-]{36}$/i.test(operationId)) throw new Error("Invalid website crawl operation id");
  await apiFetch<unknown>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/sources/website/crawl/operations/${encodeURIComponent(operationId)}`,
    { method: "DELETE", session, cache: "no-store" },
  );
}

export async function previewWebsiteKnowledgeSource(
  spaceId: string,
  projectId: string,
  session: SessionCredentials,
  input: { connection_id?: string; url: string; document_id?: string; idempotency_key?: string },
): Promise<WebsiteKnowledgePreview> {
  const response = await apiFetch<{ preview: WebsiteKnowledgePreview }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/sources/website/preview`,
    { method: "POST", body: JSON.stringify(input), session, cache: "no-store" },
  );
  assertKnowledgeContentWithinScope(response.preview.content, projectId);
  return response.preview;
}

export async function applyWebsiteKnowledgeRefresh(
  spaceId: string,
  documentId: string,
  projectId: string,
  session: SessionCredentials,
  input: { title: string; content: string; requested_url: string; final_url: string; preview_sha256: string;
    preview_token: string; refresh_operation_id: string; expected_source_revision: number },
): Promise<KbDocument> {
  assertKnowledgeContentWithinScope(input.content, projectId);
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents/${encodeURIComponent(documentId)}`, {
    method: "PATCH",
    body: JSON.stringify({ title: input.title, content: input.content, website_refresh: {
      operation_id: input.refresh_operation_id,
      expected_source_revision: input.expected_source_revision,
      requested_url: input.requested_url,
      final_url: input.final_url,
      preview_sha256: input.preview_sha256,
      preview_token: input.preview_token,
    } }),
    session,
  });
}

export async function setWebsiteKnowledgeRefreshSchedule(
  spaceId: string,
  projectId: string,
  documentId: string,
  session: SessionCredentials,
  input: { enabled: boolean; interval_hours: 24 | 168 },
): Promise<{ schedule: { enabled: number; interval_hours: number; next_run_at: string | null; last_run_at?: string | null;
  last_result?: "updated" | "unchanged" | "failed" | "paused" | null; last_error_code?: string | null } }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/sources/website/${encodeURIComponent(documentId)}/schedule`, {
    method: "POST", body: JSON.stringify(input), session, cache: "no-store",
  });
}

export interface KnowledgeFilePreview {
  content: string;
  source_sha256: string;
  extraction_sha256: string;
  parser_version: string;
  preview_token: string;
  source_file_name: string;
  source_bytes: number;
  extracted_bytes: number;
  extraction_warnings: string[];
}

export async function previewKnowledgeFile(
  spaceId: string,
  session: SessionCredentials,
  input: { content: string; source_file_name: string; project_id?: string }
): Promise<KnowledgeFilePreview> {
  const response = await apiFetch<{ preview: KnowledgeFilePreview }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents/preview`,
    { method: "POST", body: JSON.stringify(input), session, cache: "no-store" },
  );
  return response.preview;
}

/** Backward-compatible PDF wrapper; the endpoint also supports the bounded DOCX preview path. */
export const previewKbPdf = previewKnowledgeFile;

export async function createKbDocument(
  spaceId: string,
  session: SessionCredentials,
  input: { title: string; content: string; idempotency_key: string; content_type?: string; source_url?: string; project_id?: string;
    preview_content?: string; preview_token?: string; preview_extraction_sha256?: string; source_file_name?: string;
    website_connection_id?: string; website_requested_url?: string; website_preview_sha256?: string; website_preview_token?: string }
): Promise<KbDocument> {
  if (input.content_type === "pdf" || input.content_type === "docx" || input.content_type === "xlsx" || input.content_type === "pptx" || input.content_type === "image") {
    if (!input.preview_content) throw new Error("Preview and approve the document extraction before saving.");
    assertKnowledgeContentWithinScope(input.preview_content, input.project_id);
  } else {
    assertKnowledgeContentWithinScope(input.content, input.project_id);
  }
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents`, { method: "POST", body: JSON.stringify(input), session });
}

export async function getRestoredKbDocumentContent(spaceId: string, docId: string, session: SessionCredentials) {
  return apiFetch<{ id: string; title: string; content: string; source: "restored_indexed_chunks" }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents/${encodeURIComponent(docId)}/reindex-content`, { session, cache: "no-store" });
}

export async function reindexRestoredKbDocument(spaceId: string, docId: string, session: SessionCredentials, input: { title: string; content: string }) {
  return apiFetch<KbDocument>(`/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents/${encodeURIComponent(docId)}`,
    { method: "PATCH", body: JSON.stringify(input), session });
}

export interface KbDocumentDeletion {
  document_id: string;
  state: "pending" | "complete";
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  provider_mirror_status: string;
  completed_at: string | null;
}

export async function getKbDocumentDeletion(spaceId: string, docId: string, session: SessionCredentials): Promise<KbDocumentDeletion> {
  const response = await apiFetch<{ deletion: KbDocumentDeletion }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents/${encodeURIComponent(docId)}/deletion`,
    { session, cache: "no-store" },
  );
  return response.deletion;
}

export async function deleteKbDocument(
  spaceId: string, docId: string, session: SessionCredentials
): Promise<{ state: "pending" | "complete" }> {
  const response = await apiFetch<{ deletion?: Pick<KbDocumentDeletion, "state"> } | undefined>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/documents/${encodeURIComponent(docId)}`,
    { method: "DELETE", session },
  );
  return { state: response?.deletion?.state ?? "complete" };
}

export interface ExternalKnowledgePublication {
  id: string;
  name: string;
  updated_at: string;
  revision: number;
  archived: boolean;
  document_count: number;
}

export interface ExternalKnowledgePublicationSources {
  publication_id: string;
  revision: number;
  document_ids: string[];
}

export interface ExternalKnowledgeSearchPreviewResult {
  publication_id: string;
  revision: number;
  data: Array<{
    chunk_id: string;
    document_id: string;
    title: string;
    score: number;
    content: string;
    content_hash: string;
    provenance: {
      source_adapter: string;
      source_revision: number;
      source_content_sha256?: string;
      source_grant_revision?: number;
      byte_start: number;
      byte_end: number;
      line_start: number;
      line_end: number;
      heading_path?: string[];
    };
  }>;
}

export interface ExternalKnowledgePublicationEvent {
  event_id: string;
  actor_id: string;
  action: "published" | "updated" | "archived" | "restored_as_draft" | "deleted";
  from_revision: number;
  to_revision: number;
  created_at: string;
}

export interface SpaceSharedChannelKnowledgeInstallation {
  instance_id: string;
  extension_id: string;
  name: string;
  declared_publication_ids: string[];
  configured: boolean;
  granted_publication_ids: string[];
  granted_publications?: Array<{ id: string; revision: number }>;
  revision: number;
  updated_by?: string;
  updated_at?: string;
  activation_selected_publication_ids?: string[];
  grant_history?: Array<{ revision: number; publication_ids: string[]; publication_revisions: Record<string, number>; actor_id: string; created_at: string }>;
}

export async function listSpaceSharedChannelKnowledge(
  spaceId: string, projectId: string, session: SessionCredentials
): Promise<SpaceSharedChannelKnowledgeInstallation[]> {
  const response = await apiFetch<{ installations: SpaceSharedChannelKnowledgeInstallation[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/space-shared-channel-knowledge`,
    { session, cache: "no-store" },
  );
  return response.installations;
}

export async function setSpaceSharedChannelKnowledge(
  spaceId: string, projectId: string, installationId: string, session: SessionCredentials,
  expectedRevision: number, publicationIds: string[],
): Promise<{ instance_id: string; project_id: string; configured: true; granted_publication_ids: string[]; revision: number; updated_by: string; updated_at: string }> {
  return apiFetch(
    `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/space-shared-channel-knowledge/${encodeURIComponent(installationId)}/knowledge-grants`,
    { method: "PUT", session, body: JSON.stringify({ expected_revision: expectedRevision, publication_ids: publicationIds }) },
  );
}

export async function listExternalKnowledgePublications(
  spaceId: string, projectId: string, session: SessionCredentials
): Promise<ExternalKnowledgePublication[]> {
  const response = await apiFetch<{ publications: ExternalKnowledgePublication[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/external-publications`, { session, cache: "no-store" }
  );
  return response.publications;
}

export async function getExternalKnowledgePublicationSources(
  spaceId: string, projectId: string, publicationId: string, session: SessionCredentials,
): Promise<ExternalKnowledgePublicationSources> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/external-publications/${encodeURIComponent(publicationId)}/sources`, {
    session, cache: "no-store",
  });
}

export async function searchExternalKnowledgePublication(
  spaceId: string, projectId: string, publicationId: string, session: SessionCredentials,
  input: { expected_revision: number; query: string; top_k?: 1 | 2 | 3 },
): Promise<ExternalKnowledgeSearchPreviewResult> {
  return apiFetch(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/external-publications/${encodeURIComponent(publicationId)}/search-preview`,
    { method: "POST", session, body: JSON.stringify(input), cache: "no-store" },
  );
}

export async function listExternalKnowledgePublicationEvents(
  spaceId: string, projectId: string, publicationId: string, session: SessionCredentials,
): Promise<ExternalKnowledgePublicationEvent[]> {
  const response = await apiFetch<{ publication_id: string; events: ExternalKnowledgePublicationEvent[] }>(
    `/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/external-publications/${encodeURIComponent(publicationId)}/events`,
    { session, cache: "no-store" },
  );
  return response.events;
}

export async function publishExternalKnowledge(
  spaceId: string, projectId: string, publicationId: string, session: SessionCredentials,
  input: { name: string; document_ids: string[]; expected_revision: number }
): Promise<{ revision: number }> {
  return apiFetch(`/v1/spaces/${spaceId}/kb/projects/${encodeURIComponent(projectId)}/external-publications/${encodeURIComponent(publicationId)}`, {
    method: "PUT", body: JSON.stringify(input), session,
  });
}

export async function unpublishExternalKnowledge(
  spaceId: string, projectId: string, publicationId: string, session: SessionCredentials, expectedRevision: number
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/kb/projects/${encodeURIComponent(projectId)}/external-publications/${encodeURIComponent(publicationId)}`, {
    method: "DELETE", body: JSON.stringify({ expected_revision: expectedRevision }), session,
  });
}

export async function setExternalKnowledgePublicationArchived(
  spaceId: string, projectId: string, publicationId: string, session: SessionCredentials,
  expectedRevision: number, archived: boolean,
): Promise<{ publication_id: string; archived: boolean; revision: number }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/kb/projects/${encodeURIComponent(projectId)}/external-publications/${encodeURIComponent(publicationId)}/archive`, {
    method: "PUT", body: JSON.stringify({ expected_revision: expectedRevision, archived }), session,
  });
}

export interface KbSearchResult {
  chunk_id: string;
  doc_id: string;
  chunk_index: number;
  content: string;
  score: number;
}

export async function searchKb(
  spaceId: string,
  session: SessionCredentials,
  query: string,
  projectId?: string
): Promise<KbSearchResult[]> {
  const params = new URLSearchParams({ q: query });
  if (projectId) params.set("project_id", projectId);
  const res = await apiFetch<{ data: KbSearchResult[] }>(`/v1/spaces/${spaceId}/kb/search?${params.toString()}`, { session });
  return res.data ?? [];
}

// ── Chat uploads (input-bar attachments the agent reads directly — NOT knowledge-base
// ingestion; see the agents-worker route's own header for the distinction) ────────────────────

export interface ChatUpload {
  name: string;
  key: string;
  size: number;
  content_type: string;
  uploaded?: string;
}

export async function uploadChatFiles(
  spaceId: string,
  sessionId: string,
  files: File[],
  session: SessionCredentials,
  projectId?: string
): Promise<ChatUpload[]> {
  const form = new FormData();
  for (const f of files) form.append("files", f);
  if (projectId) form.append("project_id", projectId);
  const headers: Record<string, string> = {
    ...(session.sessionToken === "cookie" ? {} : { Authorization: `Bearer ${session.sessionToken}` }),
    "x-naelao-end-user-id": session.endUserId,
  };
  const res = await fetch(`${session.sessionToken === "cookie" ? "/api/naelao" : API_URL}/v1/spaces/${spaceId}/sessions/${sessionId}/uploads`, {
    method: "POST", headers, body: form, ...(session.sessionToken === "cookie" ? { credentials: "include" as const } : {}),
  });
  const body = (await res.json()) as { uploaded?: ChatUpload[]; message?: string; error_code?: string };
  if (!res.ok) throw new ApiError(body.message ?? "Upload failed", res.status, body.error_code, readRequestId(res, body as { request_id?: unknown }));
  return body.uploaded ?? [];
}

export async function listChatUploads(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials,
  projectId?: string
): Promise<ChatUpload[]> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  const res = await apiFetch<{ files: ChatUpload[] }>(`/v1/spaces/${spaceId}/sessions/${sessionId}/uploads${qs}`, { session });
  return res.files ?? [];
}

export async function deleteChatUpload(
  spaceId: string,
  sessionId: string,
  filename: string,
  session: SessionCredentials,
  projectId?: string
): Promise<void> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  await apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/uploads/${encodeURIComponent(filename)}${qs}`, {
    method: "DELETE", session,
  });
}

export interface ConnectorInfo {
  id: string;
  name: string;
  category: string;
  status: "available" | "coming_soon";
  summary: string;
  connected?: boolean;
  /** Real provider logo, resolved server-side from whichever provider brokers this app. Absent
   *  for a connector neither brokers (Whop, Gumroad) — the card falls back to its initial. */
  logo?: string;
  oauth?: unknown;
  composio?: unknown;
  /** Pipedream Connect — the second hosted "click Install" provider (item 57), e.g. Notion.
   *  Mutually exclusive with `composio` in practice, same real-catalogue precedent as that field. */
  pipedream?: unknown;
  /** The durable workspace provider pin for an already connected app. */
  connected_provider?: "composio" | "pipedream" | "direct";
  /** "space" (default, absent = space): one shared connection for the whole business. "user":
   *  each member connects their OWN account — never visible to or usable by anyone else. */
  scope_model?: "space" | "user";
}

// §A1 connector default-vs-personal switch: which credential tier a session's connector calls use
// — "business" (default, the shared account) or "personal" (this member's own connected one). A
// missing entry means business. Read once by the agent per run, so a mismatch ("do X on my Gmail"
// while still on business) can be reported instead of silently used against the wrong account.

export async function getConnectorMode(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials
): Promise<Record<string, "business" | "personal">> {
  const res = await apiFetch<{ modes?: Record<string, string> }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/connector-mode`,
    { session }
  );
  const out: Record<string, "business" | "personal"> = {};
  for (const [k, v] of Object.entries(res.modes ?? {})) if (v === "personal") out[k] = "personal";
  return out;
}

export async function setConnectorMode(
  spaceId: string,
  sessionId: string,
  connectorId: string,
  mode: "business" | "personal",
  session: SessionCredentials
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/connector-mode`, {
    method: "PATCH",
    body: JSON.stringify({ connector_id: connectorId, mode }),
    session,
  });
}

/** Which hosted-connect provider (or mechanism) a connector uses — for the Connectors page's
 *  provider filter. Composio is the default/most common; Pipedream and bespoke OAuth/manual-key
 *  connectors are real but fewer. */
export function connectorProvider(c: ConnectorInfo): "composio" | "pipedream" | "oauth" | "manual" {
  if (c.composio) return "composio";
  if (c.pipedream) return "pipedream";
  if (c.oauth) return "oauth";
  return "manual";
}

export async function getConnectorStatus(spaceId: string, session: SessionCredentials): Promise<ConnectorInfo[]> {
  const res = await apiFetch<{ connectors: ConnectorInfo[] }>(`/v1/spaces/${spaceId}/connectors/status`, { session });
  return res.connectors ?? [];
}

// Per-bot app permissions (Connected apps → "Who can touch what"). A missing grant is today's
// behaviour (read & write); business cells need Space owner/admin, personal cells are the caller's
// own. The server re-checks every change and the MCP hub enforces grants on every bot action.
export type BotAppGrantLevel = "no_access" | "asks_first" | "read" | "read_write";

export interface BotAppGrant {
  app_key: string;
  project_id: string;
  personal: boolean;
  level: BotAppGrantLevel;
  updated_at?: string;
}

export interface BotAppGrantsResponse {
  levels: Array<{ level: BotAppGrantLevel; label: string }>;
  default_level: BotAppGrantLevel;
  can_edit_business: boolean;
  can_edit_personal: boolean;
  apps: Array<{ key: string; provider: string; enabled: boolean }>;
  grants: BotAppGrant[];
}

export async function getBotAppGrants(spaceId: string, session: SessionCredentials): Promise<BotAppGrantsResponse> {
  return apiFetch<BotAppGrantsResponse>(`/v1/spaces/${spaceId}/connectors/app-grants`, { session });
}

export async function setBotAppGrant(
  spaceId: string,
  grant: { app_key: string; project_id: string; level: BotAppGrantLevel; personal: boolean },
  session: SessionCredentials,
): Promise<BotAppGrant> {
  const res = await apiFetch<{ grant: BotAppGrant }>(`/v1/spaces/${spaceId}/connectors/app-grants`, {
    method: "PUT",
    body: JSON.stringify(grant),
    session,
    retries: 0,
  });
  return res.grant;
}

export interface ConnectorAlias {
  id: string;
  alias: string;
  scope: "space" | "project" | "user";
  project_id: string | null;
  user_id: string | null;
  server_id: string;
  granted_scopes_json: string;
  updated_at: string;
  agentport_status?: "pending" | "active" | "revoked" | "sync_required" | null;
  agentport_owner_link_id?: string | null;
  agentport_owner_link_status?: "active" | "revoked" | null;
  agentport_operations?: string[];
}

export async function getConnectorAliases(spaceId: string, session: SessionCredentials): Promise<ConnectorAlias[]> {
  const res = await apiFetch<{ data?: ConnectorAlias[] }>(`/v1/spaces/${spaceId}/connector-aliases`, { session });
  return res.data ?? [];
}

export async function createConnectorAlias(spaceId: string, input: { alias: string; scope: "space" | "project" | "user"; connector_name: string; project_id?: string; granted_scopes?: string[] }, session: SessionCredentials): Promise<void> {
  const scope = input.scope === "space" ? "space_shared" : input.scope === "project" ? "project_bound" : "user_personal";
  await apiFetch(`/v1/spaces/${spaceId}/connector-aliases`, { method: "POST", body: JSON.stringify({ ...input, scope }), session });
}

export async function deleteConnectorAlias(spaceId: string, aliasId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/connector-aliases/${aliasId}`, { method: "DELETE", session });
}

/** One app from the full provider directory (every Composio toolkit + Pipedream app), as opposed
 *  to the curated catalogue `ConnectorInfo` describes. `curated_as` means we already ship a
 *  purpose-built connector for it — the UI should point there instead. */
export interface DirectoryApp {
  id: string;
  provider: "composio" | "pipedream";
  slug: string;
  name: string;
  description?: string;
  logo?: string;
  categories: string[];
  auth?: string;
  curated_as?: string;
  /** Position in the provider's own popularity ordering, 0 = most reached for. Present only in
   *  the default `popular` sort, and only for a provider that actually ranks. */
  rank?: number;
  connected?: boolean;
  connected_provider?: "composio" | "pipedream" | "direct";
}

export interface DirectoryPage {
  apps: DirectoryApp[];
  next_cursor?: string;
  providers: Array<{ provider: string; available: boolean; reason?: string }>;
}

export async function getConnectorDirectory(
  spaceId: string,
  session: SessionCredentials,
  opts: {
    q?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
    /** Default `popular` — alphabetical opens the directory on "0codekit". */
    sort?: "popular" | "name" | undefined;
  } = {}
): Promise<DirectoryPage> {
  const params = new URLSearchParams();
  if (opts.q) params.set("q", opts.q);
  if (opts.cursor) params.set("cursor", opts.cursor);
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.sort) params.set("sort", opts.sort);
  const qs = params.toString();
  return apiFetch(`/v1/spaces/${spaceId}/connectors/directory${qs ? `?${qs}` : ""}`, { session });
}

export async function connectPlatform(
  spaceId: string,
  session: SessionCredentials,
  platform: string,
  apiKey: string
): Promise<{ connected: boolean; platform: string; server_id: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/connectors/connect`, {
    method: "POST",
    body: JSON.stringify({ platform, api_key: apiKey }),
    session,
  });
}

/** Provider OAuth flow for catalogued connectors with a configured OAuth spec — returns the provider authorize URL to navigate
 *  the browser to; the caller does `window.location.href = authorize_url` itself (a real page
 *  navigation, never a fetch — no Naelao credential appears in it, only an opaque single-use
 *  ticket). return_url should be the current page — the callback redirects back here with
 *  `?whop_connected=1` or `?whop_oauth_error=...` on completion. */
export async function startOAuthConnect(
  spaceId: string,
  session: SessionCredentials,
  platform: string,
  returnUrl: string
): Promise<{ authorize_url: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/connectors/oauth-start`, {
    method: "POST",
    body: JSON.stringify({ platform, return_url: returnUrl }),
    session,
  });
}

export async function startTenantCustomOAuth(
  spaceId: string,
  session: SessionCredentials,
  config: { connector_id: string; display_name: string; client_id: string; client_secret: string; authorization_url: string; token_url: string; scopes: string[]; mcp_url: string },
  returnUrl: string,
): Promise<{ authorize_url: string; redirect_uri: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/connectors/custom-oauth-start`, {
    method: "POST", body: JSON.stringify({ ...config, return_url: returnUrl }), session,
  });
}

export async function getTenantCustomOAuthRedirectUri(
  spaceId: string,
  session: SessionCredentials,
  connectorId: string,
): Promise<{ redirect_uri: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/connectors/custom-oauth-redirect?connector_id=${encodeURIComponent(connectorId)}`, { session });
}

/** Composio "click Install" hosted-connect flow (G-1/G-3 growth layer) — same real-browser-
 *  navigation contract as startOAuthConnect above (no credential in the URL, only an opaque
 *  single-use ticket); the caller does `window.location.href = connect_url` itself. */
export async function startProviderConnect(
  spaceId: string,
  session: SessionCredentials,
  platform: string,
  returnUrl: string,
  preferredProvider?: "composio" | "pipedream"
): Promise<{ connect_url: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/connectors/provider-connect-start`, {
    method: "POST",
    body: JSON.stringify({ platform, return_url: returnUrl, ...(preferredProvider ? { preferred_provider: preferredProvider } : {}) }),
    session,
  });
}

// ── Interrupted runs ─────────────────────────────────────────────────────────
// A run that failed leaves a standing offer to CONTINUE it. Read from the server rather than
// held in the page, so the offer survives a refresh — the work is already done and paid for;
// losing the only way to pick it up because someone reloaded would be the real failure.

export interface InterruptedRun {
  run_id: string;
  goal: string;
  reason: string;
  /** How much the run had already completed before it stopped — what a Continue picks up from. */
  steps_completed: number;
  created_at: number;
  /** Classified server-side (@naelao/events classifyFailure) from the reason text. */
  failure_kind?: string;
  /** True when simply waiting is likely enough — the model allowance resetting, a rate window
   *  passing. Changes the card's advice from "continue" to "try again now". */
  clears_on_its_own?: boolean;
  /** What the error means, in words, since a raw provider string tells a person nothing. */
  explanation?: string;
}

export async function getInterruptedRun(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials
): Promise<InterruptedRun | null> {
  const res = await apiFetch<{ interrupted: InterruptedRun | null }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/interrupted`,
    { session }
  );
  return res.interrupted ?? null;
}

/** Continue re-enters the loop under the original run's ledger key, so actions that already
 *  executed replay instead of running a second time. Dismiss just closes the offer. */
export async function resolveInterruptedRun(
  spaceId: string,
  sessionId: string,
  runId: string,
  action: "continue" | "dismiss",
  session: SessionCredentials
): Promise<{ continued: boolean; run_id?: string }> {
  return apiFetch<{ continued: boolean; run_id?: string }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/interrupted`,
    // The server answers with the continuation's id at once; allow a slow edge, never retry
    // (a duplicate continue is refused as "already handled" anyway).
    { method: "POST", body: JSON.stringify({ run_id: runId, action }), session, timeoutMs: 30_000, retries: 0 }
  );
}

export interface WebsiteConnection { id: string; name: string; project_id: string | null; start_url: string; origins: string[]; knowledge_path_prefixes: string[]; agent_ids: string[] }
export async function listWebsiteConnections(spaceId: string, session: SessionCredentials) {
  return (await apiFetch<{data:WebsiteConnection[]}>(`/v1/spaces/${encodeURIComponent(spaceId)}/website-connections`,{session})).data;
}
export async function createWebsiteConnection(spaceId: string, session: SessionCredentials, input: {name:string;start_url:string;project_id?:string;origins:string[];knowledge_path_prefixes:string[];agent_ids:string[]}) {
  return apiFetch<{id:string}>(`/v1/spaces/${encodeURIComponent(spaceId)}/website-connections`,{session,method:"POST",body:JSON.stringify(input)});
}
export async function disconnectWebsite(spaceId: string, session: SessionCredentials, id: string) {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/website-connections?id=${encodeURIComponent(id)}`,{session,method:"DELETE"});
}
export async function websiteBrowser(spaceId: string, session: SessionCredentials, input: {id:string;session_id:string;operation:string;action?:unknown}) {
  return apiFetch<{result?: import("@naelao/agent-sdk").BrowserObservation;image_base64?:string}>(`/v1/spaces/${encodeURIComponent(spaceId)}/website-browser`,{session,method:"POST",body:JSON.stringify(input)});
}

export interface AssistantChannelSettings {preferences: import("@naelao/agent-sdk").AssistantChannelPreferences; overrides: import("@naelao/agent-sdk").AssistantChannelPatch; templateDefaults: import("@naelao/agent-sdk").AssistantChannelTemplateDefaults; emailProvisioning?:import("@naelao/agent-sdk").AssistantEmailProvisioning; emailProvisioningOverride?:import("@naelao/agent-sdk").AssistantEmailProvisioning|null}
function assistantChannelsPath(spaceId:string,scope:{projectId?:string;projectDefaults?:boolean}={}) {const query=new URLSearchParams({...scope.projectId?{project_id:scope.projectId}:{},...scope.projectDefaults?{project_defaults:"true"}:{}});return `/v1/spaces/${encodeURIComponent(spaceId)}/assistant-channels?${query}`;}
export function getAssistantChannels(spaceId:string,session:SessionCredentials,scope:{projectId?:string;projectDefaults?:boolean}={}) {return apiFetch<AssistantChannelSettings>(assistantChannelsPath(spaceId,scope),{session});}
export function saveAssistantChannels(spaceId:string,session:SessionCredentials,body:{preferences?:import("@naelao/agent-sdk").AssistantChannelPatch;templateDefaults?:import("@naelao/agent-sdk").AssistantChannelTemplateDefaults;emailProvisioning?:import("@naelao/agent-sdk").AssistantEmailProvisioning},scope:{projectId?:string;projectDefaults?:boolean}={}) {return apiFetch<AssistantChannelSettings>(assistantChannelsPath(spaceId,scope),{session,method:"PATCH",body:JSON.stringify(body)});}

export type AssistantVoiceSettings = import("@naelao/agent-sdk").AssistantVoiceSettings;
function assistantVoicePath(spaceId:string,projectId?:string) {const query=new URLSearchParams(projectId?{project_id:projectId}:{});return `/v1/spaces/${encodeURIComponent(spaceId)}/assistant-voice${query.size?`?${query}`:""}`;}
export function getAssistantVoice(spaceId:string,session:SessionCredentials,projectId?:string) {return apiFetch<AssistantVoiceSettings>(assistantVoicePath(spaceId,projectId),{session,cache:"no-store"});}
export function saveAssistantVoice(spaceId:string,session:SessionCredentials,preferences:Partial<import("@naelao/agent-sdk").AssistantVoicePreferences>,revision:number,projectId?:string) {return apiFetch<AssistantVoiceSettings>(assistantVoicePath(spaceId,projectId),{session,method:"PATCH",body:JSON.stringify({preferences,revision})});}

export interface AssistantMailbox {identity:{id:string;email_address:string|null;email_status:string;kind:string;provider:string}|null;preferences:import("@naelao/agent-sdk").AssistantChannelPreferences;autonomy?:{mode:"approve"|"standing";recipients:string[];dailySendLimit:number}}
export interface AssistantMailMessage {id:string;direction:string;channel:string;sender:string;recipient:string;subject:string;status:string;created_at:string}
export interface AssistantMailAttachment {id:string;filename:string;mimeType:string;sizeBytes:number}
export function assistantMailApi<T>(spaceId:string,session:SessionCredentials,input:{action?:string;projectId?:string;[key:string]:unknown},write=false){const{projectId,action,...body}=input;const query=new URLSearchParams({...projectId?{project_id:projectId}:{},...!write?{action:action??"identity",...Object.fromEntries(Object.entries(body).map(([k,v])=>[k,String(v??"")]))}:{}});return apiFetch<T>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant-communications?${query}`,{session,...write?{method:"POST",body:JSON.stringify({action,...body})}:{}});}
export async function assistantMailAttachment(spaceId:string,session:SessionCredentials,input:{messageId:string;attachmentId:string;projectId?:string}):Promise<Blob>{
  const query=new URLSearchParams({action:"attachment",id:input.messageId,attachment_id:input.attachmentId,...input.projectId?{project_id:input.projectId}:{}});
  const path=`/v1/spaces/${encodeURIComponent(spaceId)}/assistant-communications?${query}`;
  const headers=new Headers();
  if(session.sessionToken!=="cookie")headers.set("Authorization",`Bearer ${session.sessionToken}`);
  headers.set("x-naelao-end-user-id",session.endUserId);
  const response=await fetch(`${session.sessionToken==="cookie"?"/api/naelao":API_URL}${path}`,{headers,...session.sessionToken==="cookie"?{credentials:"include" as const}:{}});
  if(!response.ok){const error=await response.json().catch(()=>({})) as {message?:string;error?:string;error_code?:string;request_id?:string};throw new ApiError(error.message??error.error??`Request failed (${response.status})`,response.status,error.error_code,readRequestId(response,error));}
  return response.blob();
}

export interface ManagedServiceDashboard {
  planTier: string;
  generatedAt: string;
  higgsfieldByoEnabled: boolean;
  managedModels: Array<{ provider:string;serviceId:string;operation:string;modelId:string;region:string;priceVersion:string;
    creditsPerOperation:number;maxCreditsPerOperation:number;maxOutputTokens:number;maxOperationsPerPeriod:number|null;validUntil:string }>;
  capabilities: Array<{
    provider: string; serviceId: string; category: string; version: number; state: string; validUntil: string | null;
    operations: string[]; regions: string[]; accountModes: string[]; isolationModel: string;
    metering: Record<string, unknown>; configuredRegion: string | null;
    entitlements: Array<{ operation: string; region: string; priceVersion: string; creditsPerOperation:number|null;maxCreditsPerOperation: number;
      maxOperationsPerPeriod: number | null; validUntil: string; eligibleForConfiguredRegion: boolean }>;
    providerConfiguration: { ready: boolean };
  }>;
  accounts: Array<{ id: string; projectId:string|null; provider: string; serviceId: string; connectionMode: string; ownerType: string; ownerLinkId:string|null; agentPortLinkStatus:string|null;
    providerPayerType: string; agentPortFeePayerType: string | null; creditPayerType: string | null;
    region: string | null; assistantId: string | null; wakeEnabled: boolean; status: string; createdAt: string; updatedAt: string }>;
  operations: Array<{ id: string; accountId: string | null; provider: string; serviceId: string; operation: string;
    region: string | null; modelId: string | null; status: string; priceVersion: string | null;
    reservedCredits: number | null; errorCode: string | null; createdAt: string; updatedAt: string }>;
  usage30d: Array<{ provider: string; serviceId: string; heldCredits: number; settledCredits: number; operations: number }>;
  providerCosts30d: Array<{ provider: string; serviceId: string; usageKind: string; currency: string; providerCostMicros: number;
    receiptCount: number; provenance: "operator_imported" | "provider_api_observed" }>;
  decisionModelCosts30d: Array<{ provider: "openrouter"; modelId: string; currency: "USD"; providerCostMicros: number;
    receiptCount: number; evidenceSource: "openrouter_response" | "openrouter_generation_api" }>;
  providerCostBudgets30d: Array<{ provider: string; serviceId: string; provenance: "operator_imported" | "provider_api_observed";
    currency: string; limitProviderCostMicros: number; updatedAt: string; observedProviderCostMicros: number; thresholdReached: boolean;
    emailAlertsEnabled: boolean }>;
  providerCostAlerts: Array<{ id:string;provider:string;serviceId:string;provenance:"operator_imported"|"provider_api_observed";currency:string;
    observedProviderCostMicros:number;limitProviderCostMicros:number;windowStart:string;windowEnd:string;createdAt:string;
    pushDeliveryStatus:"pending"|"running"|"delivered"|"no_subscription"|"suppressed"|"ambiguous"|null;
    emailDeliveryStatus:"pending"|"running"|"provider_accepted"|"provider_rejected"|"ambiguous"|"suppressed"|"no_recipient"|null }>;
}

// ── Reviewed learnings (team memory a collaborator taught a bot, awaiting owner/manager review) ──

export interface LearningSuggestion {
  id: string;
  entity: string;
  relation: string;
  attribute: string;
  proposed_by: string;
  thread_id: string | null;
  status: "pending" | "approved" | "rejected";
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

/** Pending (default) or already-decided learnings. Throws ApiError 403 for non-managers. */
export async function listLearnings(spaceId: string, projectId: string, session: SessionCredentials, status: "pending" | "decided" = "pending"): Promise<LearningSuggestion[]> {
  const res = await apiFetch<{ data: LearningSuggestion[] }>(`/v1/spaces/${spaceId}/projects/${projectId}/learnings?status=${status}`, { session });
  return res.data ?? [];
}

export async function decideLearning(spaceId: string, projectId: string, suggestionId: string, decision: "approve" | "reject", session: SessionCredentials): Promise<{ id: string; status: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${projectId}/learnings/${suggestionId}/${decision}`, { method: "POST", session });
}
