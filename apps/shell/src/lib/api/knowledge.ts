import { ApiError, readRequestId } from "../request";
import { assertKnowledgeContentWithinScope } from "../knowledge-upload-limits";
import { API_URL, apiFetch } from "./core";
import type { SessionCredentials } from "./core";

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
  /** The provider no longer accepts the saved sign-in; its owner has to sign in again. */
  needs_reconnect?: boolean;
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

/** The organisation's own OAuth apps whose provider no longer accepts the sign-in (their connector ids). */
export async function getCustomAppsNeedingReconnect(spaceId: string, session: SessionCredentials): Promise<string[]> {
  const res = await apiFetch<{ custom_needs_reconnect?: string[] }>(`/v1/spaces/${spaceId}/connectors/status`, { session });
  return res.custom_needs_reconnect ?? [];
}

export async function getConnectorStatus(spaceId: string, session: SessionCredentials): Promise<ConnectorInfo[]> {
  const res = await apiFetch<{ connectors: ConnectorInfo[] }>(`/v1/spaces/${spaceId}/connectors/status`, { session });
  return res.connectors ?? [];
}

/** A signed-in app account and whose it is. Listed only when more than one person is in the Space. */
export interface ConnectedAccount { connector: string; app: string; label: string | null; shared: boolean; mine: boolean; unclaimed: boolean;
  can_share: boolean; can_manage: boolean }

export async function getConnectedAccounts(spaceId: string, session: SessionCredentials): Promise<ConnectedAccount[]> {
  const res = await apiFetch<{ accounts?: ConnectedAccount[] }>(`/v1/spaces/${spaceId}/connectors/status`, { session });
  return res.accounts ?? [];
}

export async function setConnectionShared(spaceId: string, connector: string, shared: boolean, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/connectors/share`, { method: "POST", body: JSON.stringify({ connector, shared }), session, retries: 0 });
}

export async function renameAccount(spaceId: string, connector: string, label: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/connectors/accounts/rename`, { method: "POST", body: JSON.stringify({ connector, label }), session, retries: 0 });
}

export async function disconnectAccount(spaceId: string, connector: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/connectors/accounts/disconnect`, { method: "POST", body: JSON.stringify({ connector }), session, retries: 0 });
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
  config: { approve_hosts?: boolean; connector_id: string; display_name: string; client_id: string; client_secret: string; authorization_url: string; token_url: string; scopes: string[]; mcp_url: string },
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
  preferredProvider?: "composio" | "pipedream",
  addAccount?: boolean
): Promise<{ connect_url: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/connectors/provider-connect-start`, {
    method: "POST",
    body: JSON.stringify({ platform, return_url: returnUrl, ...(preferredProvider ? { preferred_provider: preferredProvider } : {}), ...(addAccount ? { add_account: true } : {}) }),
    session,
  });
}
