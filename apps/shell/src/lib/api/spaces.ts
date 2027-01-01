import { ApiError } from "../request";
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";
import type { Project } from "./projects";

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
  editable?: boolean;
  source?: string;
  /** Name of the chat this was learned in, when the reader started that chat. */
  source_chat?: string;
}

/** `limit` asks for more than the newest 50 shared facts, up to 2,000. */
export async function getAssistantMemory(spaceId: string, session: SessionCredentials, limit?: number): Promise<MemoryFact[]> {
  const res = await apiFetch<{ entries: MemoryFact[]; count: number }>(`/v1/spaces/${spaceId}/assistant/memory${limit ? `?limit=${limit}` : ""}`, { session });
  return res.entries;
}

export async function editAssistantMemory(spaceId: string, id: string, value: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/assistant/memory/shared_fact/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ value }), session });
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
  /** IANA zone the cron fields are read in. */
  tz?: string;
  /** A change that widens the schedule, waiting for the bot owner. */
  pending_change?: { revision_id: string; cron_expression?: string; tz?: string; goal: string | null; author_kind: string; can_decide: boolean };
}

export async function decideScheduledJobChange(spaceId: string, job: { id: string; project_id?: string | null }, revisionId: string,
  decision: "approve" | "reject", session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/projects/${encodeURIComponent(job.project_id ?? "")}/schedules/${encodeURIComponent(job.id)}/revisions/${encodeURIComponent(revisionId)}/${decision}`, { method: "POST", session });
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
    tz?: string;
    outbound?: ScheduledJobOutbound;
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
    tz: string;
    outbound: ScheduledJobOutbound;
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
  outcome_status: "completed" | "failed" | "skipped" | "outcome_unknown" | "reconciled_completed" | "reconciled_no_effect" | "waiting";
  attempt_receipt: string | null;
  resolved_at: number | null;
  resolved_by: string | null;
  resolution_note: string | null;
  /** Set when someone started this run by hand ("Run from here"); null for a scheduled tick. */
  requested_by_user_id?: string | null;
  /** What the run cost, when its usage is recorded. */
  cost_credits?: number | null;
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

export interface ScheduledJobRevision {
  id: string;
  revision_no: number;
  author_kind: string;
  source_message_id: string | null;
  source_chat_id: string | null;
  instruction_text: string | null;
  direction: string;
  state: string;
  cron_expression: string | null;
  tz: string | null;
  created_at: number | string;
  /** Message limits of this version; 0 means no limit. Addresses are stored as hashes, so only counted. */
  limits?: { recipients: number; max_messages_per_run: number; max_messages_per_day: number };
}

export interface ScheduledJobOutbound {
  /** Replaces the allowed list; an empty list allows any recipient. */
  recipients?: string[];
  max_messages_per_run?: number;
  max_messages_per_day?: number;
}

/** Newest first. */
export async function listScheduledJobRevisions(spaceId: string, job: { id: string; project_id?: string | null }, session: SessionCredentials): Promise<ScheduledJobRevision[]> {
  const res = await apiFetch<{ revisions: ScheduledJobRevision[] }>(
    `/v1/spaces/${spaceId}/projects/${encodeURIComponent(job.project_id ?? "")}/schedules/${encodeURIComponent(job.id)}/revisions`,
    { session },
  );
  return res.revisions;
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
  /** Website chat only (D12.M8). */
  widget_id?: string;
  allowed_origins?: string[];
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
  body: { action: "connect" | "disconnect" | "enable" | "set_model" | "bind_extension" | "unbind_extension" | "set_member_routing_mode"; channel: string; secret?: string; project_id?: string; extension_instance_id?: string; media_access_token?: string; whatsapp_phone_number_id?: string; whatsapp_access_token?: string; model_override?: string | null; member_routing_mode?: "customer_service_only" | "staff_and_customers"; allowed_origins?: string[] }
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
  /** The planner turn that started it, or the worker that did, which is what makes the list a tree. */
  parent_run_id?: string;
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
export async function stopSubAgent(
  spaceId: string,
  session: SessionCredentials,
  workerId: string,
  opts?: { sessionId?: string | null | undefined; agentId?: string | null | undefined }
): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/sub-agents/${encodeURIComponent(workerId)}/stop`, {
    session, method: "POST", body: JSON.stringify({ ...(opts?.sessionId ? { session_id: opts.sessionId } : {}), ...(opts?.agentId ? { agent_id: opts.agentId } : {}) }),
  });
}

export async function steerSubAgent(
  spaceId: string,
  session: SessionCredentials,
  workerId: string,
  message: string,
  opts?: { sessionId?: string | null | undefined; agentId?: string | null | undefined }
): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/sub-agents/${encodeURIComponent(workerId)}/steer`, {
    session, method: "POST", body: JSON.stringify({ message, ...(opts?.sessionId ? { session_id: opts.sessionId } : {}), ...(opts?.agentId ? { agent_id: opts.agentId } : {}) }),
  });
}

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
      `/v1/spaces/${encodeURIComponent(spaceId)}/skills/directory`,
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

// Second declaration of the same interface (merged with the one above in the original single file).
export interface WorkspaceFile { path: string; size: number; uploaded: string }

/** D12.M9.2: a bot's own Telegram bot (owner or admin). */
export interface BotTelegram { connected: boolean; username?: string; linked_chats?: number; link_url?: string }
export async function botTelegram(spaceId: string, projectId: string, action: "status" | "connect" | "link" | "disconnect", session: SessionCredentials, botToken?: string): Promise<BotTelegram> {
  const base = `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/telegram`;
  if (action === "status") return apiFetch(base, { session });
  if (action === "disconnect") return apiFetch(base, { method: "DELETE", session });
  return apiFetch(`${base}/${action}`, { method: "POST", session, body: JSON.stringify(botToken ? { bot_token: botToken } : {}) });
}

export async function importSkill(spaceId: string, markdown: string, session: SessionCredentials): Promise<{ name: string }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/skills/import`, { method: "POST", body: JSON.stringify({ markdown }), session });
}

export interface SkillFile { name: string; markdown: string; version: number; editable: boolean; history: Array<{ version: number; updated_at: number; description: string; body: string }> }

export async function editSkill(spaceId: string, name: string, markdown: string, version: number, session: SessionCredentials): Promise<{ version: number }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/skills/${encodeURIComponent(name)}/edit`, { method: "POST", body: JSON.stringify({ markdown, version }), session });
}

/** Part 34: a bot's instructions and notes. */
export interface BotFileState { text: string; hash: string; max: number; history: Array<{ id: string; replaced_at: string; text: string }> }
export interface BotFiles { instructions: BotFileState; notes: BotFileState; log: string | null; role: string | null }
const botFilesPath = (spaceId: string, projectId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/assistant/bot-files`;

export async function getBotFiles(spaceId: string, projectId: string, session: SessionCredentials): Promise<BotFiles> {
  return apiFetch(botFilesPath(spaceId, projectId), { session });
}

export async function saveBotFile(spaceId: string, projectId: string, file: "instructions" | "notes", text: string, baseHash: string, session: SessionCredentials): Promise<{ text: string; hash: string }> {
  return apiFetch(`${botFilesPath(spaceId, projectId)}/${file}`, { method: "POST", body: JSON.stringify({ text, base_hash: baseHash }), session });
}

export async function previewBotFile(spaceId: string, projectId: string, file: "instructions" | "notes", text: string, session: SessionCredentials): Promise<{ text: string }> {
  return apiFetch(`${botFilesPath(spaceId, projectId)}/${file}`, { method: "POST", body: JSON.stringify({ text, preview: true }), session });
}

export async function exportSkill(spaceId: string, name: string, session: SessionCredentials): Promise<SkillFile> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/skills/${encodeURIComponent(name)}/export`, { session });
}
