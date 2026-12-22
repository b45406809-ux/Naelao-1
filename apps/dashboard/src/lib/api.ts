// API client for Naelao router worker
// Team authentication, Space management, and platform APIs.
import { COOKIE_HEADER, isCookieSession } from "./cookie-session";
import { getStoredToken } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

// ── Types ────────────────────────────────────────────────────────────────────

export interface Space {
  id: string;
  name: string;
  spacetype_id: string;
  status: string;
  config_json: string;
  created_at: string;
}

export interface ByokKeyMetadata {
  id: string;
  label: string;
  created_at?: string;
  active: boolean;
}

export interface ByokProviderStatus {
  provider: string;
  configured: boolean;
  active_key_id?: string | null;
  keys: ByokKeyMetadata[];
}

export interface OpenRouterWorkerModelCard {
  id: string;
  model: string;
  name: string;
  description?: string;
  contextLength?: number;
  promptPriceUsdPerToken?: number;
  completionPriceUsdPerToken?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedParameters?: string[];
}

export async function getOpenRouterWorkerModelCards(spaceId: string): Promise<OpenRouterWorkerModelCard[]> {
  const result = await apiFetch<{ models?: OpenRouterWorkerModelCard[] }>(`/v1/spaces/${pathSegment(spaceId)}/llm-byok/models`);
  return result.models ?? [];
}

export interface KbDocument {
  id: string;
  title: string;
  status: string;
  chunk_count: number;
  content_type: string;
  created_at: string;
}

export interface KbDocumentDeletionReceipt {
  state: "pending" | "complete";
  retry_after_seconds?: number;
}

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    email: string;
    role: string;
    plan_tier: string;
  };
}

// F: two separate, uncoordinated API-key UIs existed (dashboard/settings and dashboard/api-keys),
// each calling a different route (/settings/api-keys, /v1/api-keys) that neither worker ever
// implemented — both were dead client code. Consolidated onto this single typed shape (the
// richer of the two: scopes + expiry, matching the spec's scoped builder API key model) and a
// single future backend route, /builder/api-keys (Three-Tier Platform Model, Phase 3).
export interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

// ── Token helpers ────────────────────────────────────────────────────────────

export function getToken(): string | null {
  return getStoredToken();
}

function pathSegment(value: string): string {
  if (!value || value === "." || value === "..") {
    throw new Error("Invalid API path identifier");
  }
  return encodeURIComponent(value);
}

export function getApiBase(): string {
  return API_URL;
}

export function getAuthHeader(): string | null {
  const token = getToken();
  return token && !isCookieSession(token) ? `Bearer ${token}` : null;
}

export async function getMyPreferences(): Promise<{ preferred_language: string | null }> {
  return apiFetch("/me/preferences");
}

export async function updateMyPreferences(
  patch: { preferred_language: string | null }
): Promise<{ preferred_language: string | null }> {
  return apiFetch("/me/preferences", { method: "PATCH", body: JSON.stringify(patch) });
}

export interface PlatformNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

export interface PlatformNotificationPage {
  data: PlatformNotification[];
  has_more: boolean;
  next_cursor: string | null;
}

export async function listMyPlatformNotifications(options: {
  status?: "all" | "unread";
  cursor?: string | null;
} = {}): Promise<PlatformNotificationPage> {
  const query = new URLSearchParams({ status: options.status ?? "unread", limit: "50" });
  if (options.cursor) query.set("cursor", options.cursor);
  return apiFetch(`/me/notifications?${query.toString()}`);
}

export async function markMyPlatformNotificationRead(notificationId: string): Promise<void> {
  await apiFetch<void>(`/me/notifications/${pathSegment(notificationId)}/read`, { method: "POST" });
}

// ── Core fetch wrapper ───────────────────────────────────────────────────────

/** Error thrown for a non-2xx API response; `requestId` is the router's correlation id (NQA07). */
export class ApiRequestError extends Error {
  constructor(message: string, public status: number, public requestId?: string, public errorCode?: string, public body?: unknown) {
    super(message);
    this.name = "ApiRequestError";
  }
}

/** Append "(Ref: <id>)" to a displayed error message when the failure carried a correlation id. */
export function withErrorRef(error: unknown, fallback = "Something went wrong"): string {
  const message = error instanceof Error && error.message ? error.message : fallback;
  const id = (error as { requestId?: unknown } | null)?.requestId;
  return typeof id === "string" && id && !message.includes(id) ? `${message} (Ref: ${id})` : message;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers);
// Avoid adding an unnecessary JSON Content-Type to bodyless calls. Authenticated requests still
// preflight because of Authorization; this can keep unauthenticated public reads simple.
  if (typeof options.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const viaCookie = isCookieSession(token);
  if (viaCookie) {
    headers.set(COOKIE_HEADER, "1");
  } else if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  // The router serves every public route under /v1. Older call sites pass bare paths
  // ("/auth/login", "/spaces/..."), which 404 with "Route not found" — normalise here.
  const versioned = path.startsWith("/v1/") || path === "/v1" ? path : `/v1${path}`;
  const res = await fetch(`${viaCookie ? "/api/naelao" : API_URL}${versioned}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let message = `API error ${res.status}`;
    let requestId: string | undefined;
    let errorCode: string | undefined;
    let parsedBody: unknown;
    try {
      const body = await res.json() as { message?: string; error?: string; error_code?: string; request_id?: unknown };
      parsedBody = body;
      message = body.message ?? body.error ?? message;
      errorCode = body.error_code;
      if (typeof body.request_id === "string") requestId = body.request_id;
    } catch {
      // use default message
    }
    const headerId = res.headers.get("x-request-id");
    requestId = [requestId, headerId].find((v): v is string => typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v));
    throw new ApiRequestError(message, res.status, requestId, errorCode, parsedBody);
  }

  // Handle 204 No Content
  if (res.status === 204) {
    return undefined as unknown as T;
  }

  return res.json() as Promise<T>;
}

// ── Auth ─────────────────────────────────────────────────────────────────────

// The auth worker wraps success payloads as `{ data: { token, user } }` (see workers/auth).
// apiFetch returns the raw JSON, so unwrap `data` here — callers expect a bare AuthResponse.
function unwrapAuth(res: { data: AuthResponse } | AuthResponse): AuthResponse {
  return (res as { data?: AuthResponse }).data ?? (res as AuthResponse);
}

export type TwoFactorChallenge = { two_factor_required: true; challenge: string };
export type SecondFactor = { code: string } | { backup_code: string };

export async function login(
  email: string,
  password: string
): Promise<AuthResponse | TwoFactorChallenge> {
  const res = await apiFetch<{ data: AuthResponse } | AuthResponse | TwoFactorChallenge>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return "two_factor_required" in res ? res : unwrapAuth(res);
}

export async function loginSecondFactor(challenge: string, factor: SecondFactor): Promise<AuthResponse> {
  return unwrapAuth(await apiFetch<{ data: AuthResponse }>("/auth/login/2fa", { method: "POST", body: JSON.stringify({ challenge, ...factor }) }));
}

/** An authenticator code is 6 digits; anything else is read as a backup code. */
export function secondFactor(input: string): SecondFactor {
  const value = input.trim();
  return /^\d{6}$/.test(value.replace(/\s/g, "")) ? { code: value.replace(/\s/g, "") } : { backup_code: value };
}

export async function getTwoFactorStatus(): Promise<{ enabled: boolean }> {
  return apiFetch("/auth/2fa/status");
}
export async function startTwoFactor(): Promise<{ secret: string; otpauth_uri: string }> {
  return apiFetch("/auth/2fa/enroll", { method: "POST", body: "{}" });
}
export async function confirmTwoFactor(code: string): Promise<{ backup_codes: string[] }> {
  return apiFetch("/auth/2fa/confirm", { method: "POST", body: JSON.stringify({ code }) });
}
export async function disableTwoFactor(factor: SecondFactor): Promise<{ enabled: false }> {
  return apiFetch("/auth/2fa/disable", { method: "POST", body: JSON.stringify(factor) });
}

export async function register(
  email: string,
  password: string,
  orgName?: string
): Promise<{ ok: true; message: string }> {
  return apiFetch<{ ok: true; message: string }>("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password, org_name: orgName }),
  });
}

// Launch-readiness audit follow-up: builders had no account-recovery path at all — a forgotten
// password permanently locked a builder out of their own business. Same shape as the product
// end-user reset flow (apps/shell's productAccount.ts).
export async function requestPasswordReset(email: string): Promise<{ ok: boolean; message: string }> {
  return apiFetch("/v1/auth/request-password-reset", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<{ ok: boolean; message: string }> {
  return apiFetch("/v1/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, new_password: newPassword }),
  });
}

// ── Spaces ───────────────────────────────────────────────────────────────────

export async function listSpaces(): Promise<Space[]> {
  const res = await apiFetch<{ data: Space[] } | Space[]>("/spaces");
  if (Array.isArray(res)) return res;
  return (res as { data: Space[] }).data ?? [];
}

export async function getSpace(id: string): Promise<Space> {
  return apiFetch<Space>(`/spaces/${pathSegment(id)}`);
}

// ── Space model provider keys ───────────────────────────────────────────────

export async function getByokStatus(spaceId: string): Promise<ByokProviderStatus[]> {
  const res = await apiFetch<{ providers: ByokProviderStatus[] }>(`/v1/spaces/${pathSegment(spaceId)}/llm-byok`);
  return res.providers;
}

export async function addByokKey(spaceId: string, provider: string, key: string, label?: string): Promise<ByokKeyMetadata> {
  return apiFetch<ByokKeyMetadata>(`/v1/spaces/${pathSegment(spaceId)}/llm-byok`, {
    method: "PUT",
    body: JSON.stringify({ provider, key, ...(label?.trim() ? { label: label.trim() } : {}) }),
  });
}

export async function selectByokKey(spaceId: string, provider: string, keyId: string): Promise<void> {
  await apiFetch(`/v1/spaces/${pathSegment(spaceId)}/llm-byok/select`, {
    method: "POST",
    body: JSON.stringify({ provider, key_id: keyId }),
  });
}

export async function removeByokKey(spaceId: string, provider: string, keyId: string): Promise<void> {
  await apiFetch(`/v1/spaces/${pathSegment(spaceId)}/llm-byok/remove`, {
    method: "POST",
    body: JSON.stringify({ provider, key_id: keyId }),
  });
}

export async function updateSpace(
  id: string,
  data: Partial<{ name: string; status: string; configOverrides: Record<string, unknown> }>
): Promise<Space> {
  return apiFetch<Space>(`/spaces/${pathSegment(id)}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

// ── KB Documents ─────────────────────────────────────────────────────────────

export async function listKbDocs(spaceId: string): Promise<KbDocument[]> {
  const res = await apiFetch<{ data: KbDocument[] } | KbDocument[]>(
    `/spaces/${pathSegment(spaceId)}/kb/documents`
  );
  if (Array.isArray(res)) return res;
  return (res as { data: KbDocument[] }).data ?? [];
}

export async function uploadKbDoc(
  spaceId: string,
  data: { title: string; content: string; content_type: string; idempotency_key: string; source_file_name?: string;
    preview_content?: string; preview_token?: string; preview_extraction_sha256?: string }
): Promise<KbDocument> {
  return apiFetch<KbDocument>(`/spaces/${pathSegment(spaceId)}/kb/documents`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export interface KbPdfPreview {
  content: string;
  source_sha256: string;
  extraction_sha256: string;
  parser_version: string;
  preview_token: string;
  source_file_name: string | null;
  source_bytes: number;
  extracted_bytes: number;
  extraction_warnings: string[];
}

export async function previewKbDocPdf(
  spaceId: string,
  data: { content: string; source_file_name: string },
): Promise<KbPdfPreview> {
  const result = await apiFetch<{ preview: KbPdfPreview }>(`/spaces/${pathSegment(spaceId)}/kb/documents/preview`, {
    method: "POST",
    body: JSON.stringify(data),
  });
  return result.preview;
}

export async function deleteKbDoc(
  spaceId: string,
  docId: string
): Promise<KbDocumentDeletionReceipt> {
  const result = await apiFetch<{ deletion?: KbDocumentDeletionReceipt } | undefined>(
    `/spaces/${pathSegment(spaceId)}/kb/documents/${pathSegment(docId)}`, {
    method: "DELETE",
  });
  return result?.deletion ?? { state: "complete" };
}

// ── Naelao team API keys ─────────────────────────────────────────────────────

export async function listApiKeys(): Promise<ApiKey[]> {
  const res = await apiFetch<{ data: ApiKey[] } | ApiKey[]>("/builder/api-keys");
  if (Array.isArray(res)) return res;
  return (res as { data: ApiKey[] }).data ?? [];
}

export async function createApiKey(
  name: string,
  scopes: string[],
  expiresInDays?: number
): Promise<{ key: string } & ApiKey> {
  const body: Record<string, unknown> = { name, scopes };
  if (expiresInDays) body["expires_in_days"] = expiresInDays;
  return apiFetch<{ key: string } & ApiKey>("/builder/api-keys", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function revokeApiKey(id: string): Promise<void> {
  return apiFetch<void>(`/builder/api-keys/${pathSegment(id)}`, { method: "DELETE" });
}

export interface TeamPrivateSpaceTemplate {
  visibility: "team_private";
  template: {
    id: string;
    metadata: { name?: string; description?: string };
    projects: unknown[];
    requiredExtensions: string[];
    [key: string]: unknown;
  };
}
export async function listTeamPrivateTemplates(): Promise<TeamPrivateSpaceTemplate[]> {
  const res = await apiFetch<{ data: TeamPrivateSpaceTemplate[] }>("/builder/templates");
  return res.data;
}

// ── Child Spaces and cross-Space grants ──────────────────────────────────────

export interface SubSpace {
  id: string;
  parent_id: string | null;
  name: string;
  space_type: string;
  tenancy_mode: string;
  agency_shell: boolean;
  depth: number;
  scenario_type: string | null;
  status: string;
  created_at: string;
}

export async function listSubSpaces(spaceId: string): Promise<SubSpace[]> {
  const res = await apiFetch<{ data: SubSpace[] }>(`/spaces/${pathSegment(spaceId)}/sub-spaces`);
  return res.data ?? [];
}

export async function createSubSpace(
  spaceId: string,
  data: { name: string; parent_id?: string }
): Promise<SubSpace> {
  return apiFetch<SubSpace>(`/spaces/${pathSegment(spaceId)}/sub-spaces`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// ── Billing ──────────────────────────────────────────────────────────────────

export async function createBillingCheckout(planTier: string): Promise<{ url: string }> {
  return apiFetch<{ url: string }>("/billing/checkout", {
    method: "POST",
    body: JSON.stringify({ plan_tier: planTier }),
  });
}

export async function getBillingSubscription(): Promise<{
  plan_tier: string;
  status: string;
  current_period_end: string | null;
  cancel_at_period_end?: boolean;
}> {
  return apiFetch<{ plan_tier: string; status: string; current_period_end: string | null; cancel_at_period_end?: boolean }>(
    "/billing/subscription"
  );
}

export interface BillingDunningNotificationAttempt {
  notification_id: string;
  provider_outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous";
  attempt_count: number;
  last_http_status: number | null;
  provider_receipt_id: string | null;
  first_attempt_at: string;
  last_attempt_at: string;
  accepted_at: string | null;
}

export async function getBillingDunningNotificationAttempts(): Promise<BillingDunningNotificationAttempt[]> {
  const result = await apiFetch<{ data: BillingDunningNotificationAttempt[] }>("/billing/dunning-notifications");
  return result.data ?? [];
}

export interface BillingNotificationDelivery {
  notification_id: string;
  channel: string;
  provider: string;
  outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous" | "not_sent" | "dead_lettered" | "persisted";
  attempt_count: number;
  queue_attempts: number;
  last_http_status: number | null;
  provider_receipt_id: string | null;
  failure_code: string | null;
  last_attempt_at: string;
  accepted_at: string | null;
}

export async function getBillingNotificationDeliveries(): Promise<BillingNotificationDelivery[]> {
  const result = await apiFetch<{ data: BillingNotificationDelivery[] }>("/billing/notification-deliveries");
  return result.data ?? [];
}

export async function createBillingPortal(): Promise<{ portal_url: string; provider?: "lemon_squeezy" | "whop" }> {
  const result = await apiFetch<{ portal_url: string; provider?: "lemon_squeezy" | "whop" }>("/billing/portal", { method: "POST" });
  let target: URL;
  try { target = new URL(result.portal_url); } catch { throw new Error("Billing portal returned an invalid URL."); }
  const host = target.hostname.toLowerCase();
  const supportedHost = host === "whop.com" || host.endsWith(".whop.com") || host === "lemonsqueezy.com" || host.endsWith(".lemonsqueezy.com");
  if (target.protocol !== "https:" || target.username || target.password || !supportedHost) throw new Error("Billing portal returned an unsupported URL.");
  return result;
}

// ── Connectors (external-platform MCP connector layer) ──

export interface ConnectorOperation {
  name: string;
  description: string;
  kind: "read" | "write";
}

export interface Connector {
  id: string;
  name: string;
  category: string;
  status: "available" | "coming_soon";
  summary: string;
  docs_url?: string;
  auth: { type: "bearer" | "api_key" | "none"; credential_name: string };
  mcp_endpoint?: string;
  operations?: ConnectorOperation[];
  /** Present on the status endpoint: whether this space has already connected it. */
  connected?: boolean;
}

/** The configured connector catalogue, including hosted Composio integrations. */
export async function listConnectors(): Promise<Connector[]> {
  const res = await apiFetch<{ connectors: Connector[] }>("/connectors");
  return res.connectors ?? [];
}

/** The catalogue annotated with which connectors this space has already connected. */
export async function getConnectorStatus(spaceId: string): Promise<Connector[]> {
  const res = await apiFetch<{ connectors: Connector[] }>(
    `/connectors/status?space_id=${encodeURIComponent(spaceId)}`
  );
  return res.connectors ?? [];
}

/** Store the builder's API key in the vault and register the platform as an MCP server. */
export async function connectPlatform(
  platform: string,
  spaceId: string,
  apiKey: string
): Promise<{ connected: boolean; platform: string; server_id: string }> {
  return apiFetch(`/connectors/${pathSegment(platform)}/connect`, {
    method: "POST",
    body: JSON.stringify({ space_id: spaceId, api_key: apiKey }),
  });
}

// ── Space, assistant, and execution controls ───────────────────────────────────────────────

// §A1.17 Phase G: the Space Assistant's approval policy — `spaceId` here is the product root
// space itself (a builder-owned product IS a space), not a `/builder/*` route. Reuses the
// already-built `GET/PATCH /spaces/:spaceId/assistant-policy` (SpaceDO migration v14) rather
// than adding a parallel builder-scoped endpoint.
export interface AssistantPolicy {
  approval_mode: "always_ask" | "yolo";
  auto_approved_actions: string[];
}

export async function getAssistantPolicy(spaceId: string): Promise<AssistantPolicy> {
  return apiFetch<AssistantPolicy>(`/spaces/${pathSegment(spaceId)}/assistant-policy`);
}

export async function updateAssistantPolicy(spaceId: string, input: Partial<AssistantPolicy>): Promise<AssistantPolicy> {
  return apiFetch<AssistantPolicy>(`/spaces/${pathSegment(spaceId)}/assistant-policy`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

// Tier 2/3 follow-up: agent_activity_log (SpaceDO migration v27) has been built and populated by
// NaelaoAgentDO since the security-audit pass that added it, but had zero consuming UI — a
// builder had no way to see what their agent has actually been doing, why it escalated, or what
// it cost. GET /spaces/:spaceId/agent-activity is the existing builder-only read (same
// requireInternalHmac-via-router pattern as assistant-policy above).
export interface AgentActivityEntry {
  id: string;
  space_id: string;
  project_id: string | null;
  thread_id: string | null;
  agent_id: string;
  event_type: "run_completed" | "run_failed" | "approval_requested" | "approval_resolved" | "moderation_blocked";
  summary: string;
  assistant_scope: "space_assistant" | "project_assistant" | "worker" | null;
  root_run_id: string | null;
  parent_run_id: string | null;
  worker_id: string | null;
  tokens_used: number | null;
  cost_credits: number | null;
  created_at: string;
}

export async function getAgentActivity(spaceId: string, opts: { projectId?: string; rootRunId?: string; limit?: number } = {}): Promise<{ data: AgentActivityEntry[]; count: number }> {
  const params = new URLSearchParams();
  if (opts.projectId) params.set("project_id", opts.projectId);
  if (opts.rootRunId) params.set("root_run_id", opts.rootRunId);
  if (opts.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  return apiFetch(`/spaces/${pathSegment(spaceId)}/agent-activity${qs ? `?${qs}` : ""}`);
}

// §A1.17 Phase S: local-machine-as-container grants + the connect-token flow. These routes
// (workers/spaces/src/index.ts) are gated by requireInternalHmac, the SAME mechanism every other
// builder-only route in this dashboard already goes through (naelao-router's proxyTo mints that
// token for any authenticated request it proxies) — no new backend auth path was needed, only
// this UI, which never previously existed for either surface (Phase M shipped the mechanism with
// no frontend at all).
export interface LocalGrant {
  id: string;
  space_id: string;
  project_id: string | null;
  user_id: string;
  grant_type: "read" | "write" | "readwrite" | "exec";
  directory?: string | null;
  commands_json?: string;
  created_at: string;
}

export async function listLocalGrants(spaceId: string): Promise<LocalGrant[]> {
  const res = await apiFetch<{ data: LocalGrant[] }>(`/spaces/${pathSegment(spaceId)}/local-grants`);
  return res.data ?? [];
}

export async function createLocalGrant(
  spaceId: string,
  input: { grant_type: "read" | "write" | "readwrite" | "exec"; directory?: string; commands?: string[]; project_id?: string }
): Promise<LocalGrant> {
  return apiFetch<LocalGrant>(`/spaces/${pathSegment(spaceId)}/local-grants`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function deleteLocalGrant(spaceId: string, grantId: string): Promise<void> {
  await apiFetch<void>(`/spaces/${pathSegment(spaceId)}/local-grants/${pathSegment(grantId)}`, {
    method: "DELETE",
  });
}

export interface LocalTunnelConnectInfo {
  token: string;
  space_id: string;
  user_id: string;
  connect_path: string;
  expires_in_seconds: number;
}

export async function mintLocalTunnelConnectToken(spaceId: string): Promise<LocalTunnelConnectInfo> {
  return apiFetch<LocalTunnelConnectInfo>(`/spaces/${pathSegment(spaceId)}/local-tunnel/connect-token`, {
    method: "POST",
  });
}
