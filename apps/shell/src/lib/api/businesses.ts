import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";
import type { Project } from "./projects";
import type { WorkspaceFile, WorkspaceFileContent } from "./spaces";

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
  /** Ships with Naelao: installed without a marketplace license. */
  builtin?: boolean;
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
    const query = new URLSearchParams({ per_page: String(pageSize), page: String(page), sort: "newest", built_in: "1" });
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
/** Revisions where one workspace file changed (D15-10 timeline). Newest revisions are at the end of `versions`. */
export async function listWorkspaceFileHistory(spaceId: string, projectId: string, path: string, session: SessionCredentials, opts: { afterRevision?: number; limit?: number } = {}): Promise<import("../workspace-timeline").WorkspaceHistoryPage> {
  const query = new URLSearchParams({ path });
  if (opts.afterRevision !== undefined) query.set("afterRevision", String(opts.afterRevision));
  if (opts.limit !== undefined) query.set("limit", String(opts.limit));
  return apiFetch<import("../workspace-timeline").WorkspaceHistoryPage>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/workspace/history?${query.toString()}`, { session, cache: "no-store" });
}
export async function restoreWorkspaceFile(spaceId: string, projectId: string, session: SessionCredentials, input: { path: string; revision: number; expectedHash: string | null }): Promise<void> {
  await apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/workspace/history/restore`, {
    method: "POST", session, body: JSON.stringify({ ...input, confirm: true, restoreId: crypto.randomUUID() }),
  });
}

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
  commands: string[]; inference: boolean; shellAccess?: "sandboxed"; screen?: "view" | "control";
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

export interface ActionLimits {
  maxAmountMinor?: number;
  currency?: string;
  maxMessagesPerDay?: number;
  recipientAllowlist?: string[];
  domainsAllowlist?: string[];
  quietHours?: { start: string; end: string; timeZone?: string };
}
export async function getActionLimits(spaceId: string, session: SessionCredentials): Promise<ActionLimits> {
  const result = await apiFetch<{ limits: ActionLimits }>(`/v1/spaces/${encodeURIComponent(spaceId)}/action-limits`, { session, cache: "no-store" });
  return result.limits;
}
export async function saveActionLimits(spaceId: string, session: SessionCredentials, limits: ActionLimits, confirmLoosening: boolean): Promise<ActionLimits> {
  const result = await apiFetch<{ limits: ActionLimits }>(`/v1/spaces/${encodeURIComponent(spaceId)}/action-limits`, {
    method: "PUT", session, body: JSON.stringify({ limits, confirm_loosening: confirmLoosening }),
  });
  return result.limits;
}

export interface ScreenPicture { image: string; mime: string; width: number; height: number }
export interface ScreenReply { ok: boolean; error?: string; result?: Partial<ScreenPicture> & { done?: string } }

export interface DesktopReply extends ScreenReply { on?: boolean; held_by?: string | null; credits_per_hour?: number }
/** The Project's cloud desktop: its state, one picture or input, on and off, and who holds the controls. */
export async function cloudDesktop(spaceId: string, projectId: string, session: SessionCredentials,
  action: "status" | "screen" | "start" | "stop" | "take" | "give", input?: Record<string, unknown>): Promise<DesktopReply> {
  const reply = await apiFetch<DesktopReply & { result?: { data?: string } }>(`/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/desktop`,
    { method: "POST", body: JSON.stringify({ action, ...(input ? { input } : {}) }), session, retries: 0 });
  return reply.result?.data ? { ...reply, result: { ...reply.result, image: reply.result.data } } : reply;
}

/** D16.M12: a picture of a connected computer's screen, or one input when `input` is given. */
export function computerScreen(spaceId: string, machineId: string, session: SessionCredentials,
  body: { projectId: string; input?: Record<string, unknown> }): Promise<ScreenReply> {
  return apiFetch<ScreenReply>(`/v1/spaces/${encodeURIComponent(spaceId)}/tunnels/${encodeURIComponent(machineId)}/screen`,
    { method: "POST", body: JSON.stringify(body), session, retries: 0 });
}
