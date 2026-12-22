import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

// ── Public, pre-login lookups ────────────────────────────────────────────────

export interface ProductBySlug {
  space_id: string;
  product_name: string;
  brand_color: string | null;
  logo_url: string | null;
  auth_provider: string;
  whatsapp_login_available: boolean;
  google_login_available?: boolean;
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
