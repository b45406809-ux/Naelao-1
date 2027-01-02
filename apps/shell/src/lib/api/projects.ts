import { notifyBotListChanged } from "../bot-list-events";
import type { ProjectKind } from "@naelao/agent-sdk";
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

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
  /** D07.P15.d.1: other members may see that a private chat is working. Off by default. */
  allow_session_presence?: boolean | 0 | 1;
  viewer_can_change_avatar?: boolean;
  // Project kinds select interaction layout; domain capabilities come from templates/extensions.
  kind?: ProjectKind;
  external_channel_profile?: number | boolean;
  viewport_config?: { component?: string; resourceId?: string; canvasPrimary?: boolean; copilotPlacement?: string; mount?: string; tab?: string };
  execution_ceiling?: number;
  daily_spend_cap_credits?: number;
  external_daily_message_cap?: number;
  away_message?: string | null;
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
    away_message: string | null;
    max_threads: number;
    default_agent_id: string | null;
    allowed_agent_ids: string[] | null;
    allow_session_presence: boolean;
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
export async function getByokStatus(spaceId: string, session: SessionCredentials): Promise<{ providers: ByokProviderStatus[]; planAllowed: boolean }> {
  const res = await apiFetch<{ providers: ByokProviderStatus[]; plan_allowed?: boolean }>(`/v1/spaces/${spaceId}/llm-byok`, { session });
  return { providers: res.providers, planAllowed: res.plan_allowed !== false };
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

// D03.M2.5: delete with 30 days to restore.
export function deleteBot(spaceId: string, botId: string, confirmName: string, session: SessionCredentials): Promise<{ restorable_until: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${botId}`, { method: "DELETE", body: JSON.stringify({ confirm_name: confirmName }), session });
}

export interface DeletedBot { id: string; name: string; deleted_at: string; restorable_until: string }

export async function listDeletedBots(spaceId: string, session: SessionCredentials): Promise<DeletedBot[]> {
  return (await apiFetch<{ data: DeletedBot[] }>(`/v1/spaces/${spaceId}/deleted-bots`, { session })).data;
}

export function restoreDeletedBot(spaceId: string, botId: string, session: SessionCredentials): Promise<{ restored: true }> {
  return apiFetch(`/v1/spaces/${spaceId}/deleted-bots/${botId}/restore`, { method: "POST", body: "{}", session });
}

/** Part 35: a bot's instructions and notes. */
export interface BotFileState { text: string; hash: string; max: number; versions: number }
export interface BotFileVersion { id: string; replaced_at: string; text: string }
export const INSTRUCTION_ROLES = ["owner", "admin", "member", "viewer", "guest"] as const;
export type InstructionRole = (typeof INSTRUCTION_ROLES)[number];
export type BotFile = "instructions" | `instructions-${InstructionRole}` | "notes";
export interface BotFiles { instructions: BotFileState; roles: Record<InstructionRole, BotFileState>; notes: BotFileState; log: string | null; role: string | null }
const botFilesPath = (spaceId: string, projectId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/assistant/bot-files`;

export async function getBotFiles(spaceId: string, projectId: string, session: SessionCredentials): Promise<BotFiles> {
  return apiFetch(botFilesPath(spaceId, projectId), { session });
}

export async function saveBotFile(spaceId: string, projectId: string, file: BotFile, text: string, baseHash: string, session: SessionCredentials): Promise<{ text: string; hash: string }> {
  return apiFetch(`${botFilesPath(spaceId, projectId)}/${file}`, { method: "POST", body: JSON.stringify({ text, base_hash: baseHash }), session });
}

export interface OutsideGroup { id: string; channel: string; name: string; on: boolean }
export async function getOutsideGroups(spaceId: string, projectId: string, session: SessionCredentials): Promise<{ groups: OutsideGroup[] }> {
  return apiFetch(`${botFilesPath(spaceId, projectId)}/groups`, { session });
}
export async function setOutsideGroup(spaceId: string, projectId: string, id: string, on: boolean, session: SessionCredentials): Promise<{ groups: OutsideGroup[] }> {
  return apiFetch(`${botFilesPath(spaceId, projectId)}/groups`, { method: "POST", body: JSON.stringify({ id, on }), session });
}

export async function getBotFileHistory(spaceId: string, projectId: string, file: BotFile, session: SessionCredentials): Promise<{ history: BotFileVersion[] }> {
  return apiFetch(`${botFilesPath(spaceId, projectId)}/${file}`, { session });
}

export interface SkillFile { name: string; markdown: string; version: number; editable: boolean; history: Array<{ version: number; updated_at: number; description: string; body: string }> }

export async function editSkill(spaceId: string, name: string, markdown: string, version: number, session: SessionCredentials): Promise<{ version: number }> {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant/skills/${encodeURIComponent(name)}/edit`, { method: "POST", body: JSON.stringify({ markdown, version }), session });
}
