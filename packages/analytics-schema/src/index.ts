// Versioned Analytics Engine event schemas and slot assignment registry
// CF Analytics Engine: blobs[1..20], doubles[1..20], indexes[1] per data point

export type EventType =
  | "session.started"
  | "session.ended"
  | "message.sent"
  | "message.received"
  | "agent.run.started"
  | "agent.run.completed"
  | "agent.run.failed"
  | "tool.call"
  | "kb.query"
  | "kb.document.ingested"
  | "space.created"
  | "space.deleted"
  | "billing.usage"
  | "auth.login"
  | "auth.token.refresh"
  | "error";

// Slot assignments for Analytics Engine data points (fixed schema, DO NOT CHANGE ORDER)
export interface AeSlots {
  blobs: [
    string, // b1: event_type
    string, // b2: tenant_id
    string, // b3: space_id
    string, // b4: session_id
    string, // b5: user_id
    string, // b6: environment
    string, // b7: service
    string, // b8: trace_id
    string, // b9: error_code (or "")
    string, // b10: metadata_json
    string, // b11-b20: reserved
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  doubles: [
    number, // d1: duration_ms
    number, // d2: token_count
    number, // d3: cost_usd_micro (cost * 1,000,000)
    number, // d4: value (generic numeric value for billing/usage)
    number, // d5-d20: reserved
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  indexes: [string]; // tenant_id for fast tenant-scoped queries
}

export interface BaseEvent {
  event_type: EventType;
  tenant_id: string;
  space_id?: string;
  session_id?: string;
  user_id?: string;
  environment: string;
  service: string;
  trace_id?: string;
  error_code?: string;
  duration_ms?: number;
  token_count?: number;
  cost_usd_micro?: number;
  value?: number;
  metadata?: Record<string, unknown>;
}

export function buildAeDataPoint(event: BaseEvent): AeSlots {
  return {
    blobs: [
      event.event_type,
      event.tenant_id,
      event.space_id ?? "",
      event.session_id ?? "",
      event.user_id ?? "",
      event.environment,
      event.service,
      event.trace_id ?? "",
      event.error_code ?? "",
      event.metadata ? JSON.stringify(event.metadata) : "",
      "", "", "", "", "", "", "", "", "", "",
    ],
    doubles: [
      event.duration_ms ?? 0,
      event.token_count ?? 0,
      event.cost_usd_micro ?? 0,
      event.value ?? 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ],
    indexes: [event.tenant_id],
  };
}

export function writeEvent(dataset: AnalyticsEngineDataset, event: BaseEvent): void {
  const slots = buildAeDataPoint(event);
  dataset.writeDataPoint({
    blobs: slots.blobs,
    doubles: slots.doubles,
    indexes: slots.indexes,
  });
}

// Typed event constructors
export function sessionStartedEvent(params: {
  tenant_id: string;
  space_id: string;
  session_id: string;
  user_id?: string;
  environment: string;
  service: string;
  trace_id?: string;
}): BaseEvent {
  return { event_type: "session.started", ...params };
}

export function messageEvent(params: {
  tenant_id: string;
  space_id: string;
  session_id: string;
  direction: "sent" | "received";
  token_count?: number;
  cost_usd_micro?: number;
  environment: string;
  service: string;
  trace_id?: string;
}): BaseEvent {
  const event: BaseEvent = {
    event_type: params.direction === "sent" ? "message.sent" : "message.received",
    tenant_id: params.tenant_id,
    space_id: params.space_id,
    session_id: params.session_id,
    environment: params.environment,
    service: params.service,
  };
  if (params.trace_id !== undefined) event.trace_id = params.trace_id;
  if (params.token_count !== undefined) event.token_count = params.token_count;
  if (params.cost_usd_micro !== undefined) event.cost_usd_micro = params.cost_usd_micro;
  return event;
}

export function agentRunEvent(params: {
  tenant_id: string;
  space_id: string;
  session_id: string;
  run_id: string;
  status: "started" | "completed" | "failed";
  duration_ms?: number;
  token_count?: number;
  cost_usd_micro?: number;
  error_code?: string;
  environment: string;
  service: string;
}): BaseEvent {
  const event_type: EventType =
    params.status === "started" ? "agent.run.started"
    : params.status === "completed" ? "agent.run.completed"
    : "agent.run.failed";
  const event: BaseEvent = {
    event_type,
    tenant_id: params.tenant_id,
    space_id: params.space_id,
    session_id: params.session_id,
    environment: params.environment,
    service: params.service,
    metadata: { run_id: params.run_id },
  };
  if (params.duration_ms !== undefined) event.duration_ms = params.duration_ms;
  if (params.token_count !== undefined) event.token_count = params.token_count;
  if (params.cost_usd_micro !== undefined) event.cost_usd_micro = params.cost_usd_micro;
  if (params.error_code !== undefined) event.error_code = params.error_code;
  return event;
}

// ── Ingest registry (D19.8.2) ─────────────────────────────────────────────────
// Runtime authority for what the analytics worker accepts. The worker's `EventType` union in
// workers/analytics/src/events.ts must list exactly these names (drift-tested in
// tests/unit/d19-analytics-ingest-schema.test.ts). Names are the live ones emitted by producers;
// the dotted EventType above is the legacy shape kept for existing constructors.

export const ANALYTICS_INGEST_EVENT_TYPES = [
  "session_start",
  "session_end",
  "message_sent",
  "agent_response",
  "tool_called",
  "tool_error",
  "kb_retrieved",
  "kb_doc_uploaded",
  "space_created",
  "space_deleted",
  "login",
  "register",
  "user_erased",
  "billing_checkout",
  "subscription_changed",
  "error",
  "rate_limited",
  "rating_submitted",
] as const;

export type IngestEventType = (typeof ANALYTICS_INGEST_EVENT_TYPES)[number];

export function isIngestEventType(value: unknown): value is IngestEventType {
  return typeof value === "string" && (ANALYTICS_INGEST_EVENT_TYPES as readonly string[]).includes(value);
}

export interface IngestRecord {
  eventType: IngestEventType;
  tenantId: string;
  spaceId?: string;
  sessionId?: string;
  userId?: string;
  durationMs?: number;
  tokenCount?: number;
  errorCode?: string;
  rating?: number;
  model?: string;
  toolName?: string;
  planTier?: string;
  metadata?: Record<string, string>;
}

export type IngestDecision =
  | { kind: "accept"; record: IngestRecord }
  | { kind: "unknown_event_type" }
  | { kind: "malformed" };

/** Maximum key-value pairs kept in the metadata blob (CF Analytics Engine blob budget). */
export const INGEST_METADATA_MAX_PAIRS = 5;

const PII_KEY = /^(e[-_]?mail|phone|password|passwd|secret|token|api[-_]?key|authorization)$/i;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/**
 * PII scrub for metadata (D19.8.2, T0-4): keys named like credentials or contact details are
 * dropped, and email addresses inside any remaining key or value are replaced with "[email]".
 * Values are coerced to strings; at most INGEST_METADATA_MAX_PAIRS pairs are kept.
 */
export function scrubIngestMetadata(metadata: unknown): Record<string, string> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
    if (Object.keys(out).length >= INGEST_METADATA_MAX_PAIRS) break;
    if (PII_KEY.test(key) || value === undefined) continue;
    const raw = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
    out[key.replace(EMAIL_PATTERN, "[email]")] = raw.replace(EMAIL_PATTERN, "[email]");
  }
  return out;
}

/**
 * Validates one inbound event. Malformed (not an object, or missing eventType/tenantId) and
 * unknown event types are distinct outcomes so callers can retry the first and drop-and-count
 * the second.
 */
export function decideIngest(raw: unknown): IngestDecision {
  if (!raw || typeof raw !== "object") return { kind: "malformed" };
  const e = raw as Record<string, unknown>;
  if (typeof e["eventType"] !== "string" || e["eventType"].length === 0) return { kind: "malformed" };
  if (typeof e["tenantId"] !== "string" || e["tenantId"].length === 0) return { kind: "malformed" };
  if (!isIngestEventType(e["eventType"])) return { kind: "unknown_event_type" };
  const record: IngestRecord = { eventType: e["eventType"], tenantId: e["tenantId"] };
  if (typeof e["spaceId"] === "string") record.spaceId = e["spaceId"];
  if (typeof e["sessionId"] === "string") record.sessionId = e["sessionId"];
  if (typeof e["userId"] === "string") record.userId = e["userId"];
  if (typeof e["durationMs"] === "number") record.durationMs = e["durationMs"];
  if (typeof e["tokenCount"] === "number") record.tokenCount = e["tokenCount"];
  if (typeof e["errorCode"] === "string") record.errorCode = e["errorCode"];
  if (typeof e["rating"] === "number") record.rating = e["rating"];
  if (typeof e["model"] === "string") record.model = e["model"];
  if (typeof e["toolName"] === "string") record.toolName = e["toolName"];
  if (typeof e["planTier"] === "string") record.planTier = e["planTier"];
  record.metadata = scrubIngestMetadata(e["metadata"]);
  return { kind: "accept", record };
}

/**
 * Live CF Analytics Engine layout (append-only; query.ts reads these slots):
 *   indexes: [eventType, tenantId, spaceId, sessionId, userId]
 *   doubles: [timestampMs, durationMs, tokenCount, rating]
 *   blobs:   [errorCode, model, toolName, planTier, metadataJson]
 */
export function buildIngestDataPoint(record: IngestRecord, nowMs: number = Date.now()): {
  indexes: string[];
  doubles: number[];
  blobs: string[];
} {
  return {
    indexes: [record.eventType, record.tenantId, record.spaceId ?? "", record.sessionId ?? "", record.userId ?? ""],
    doubles: [nowMs, record.durationMs ?? 0, record.tokenCount ?? 0, record.rating ?? 0],
    blobs: [record.errorCode ?? "", record.model ?? "", record.toolName ?? "", record.planTier ?? "", JSON.stringify(record.metadata ?? {})],
  };
}

export function writeIngestRecord(dataset: AnalyticsEngineDataset, record: IngestRecord, nowMs?: number): void {
  dataset.writeDataPoint(buildIngestDataPoint(record, nowMs));
}

// ── Failure error codes (D19.8.3) ─────────────────────────────────────────────
// Producers that know why a run failed write an error_code; that code decides the kind before any
// free-text pattern runs. Text classification (packages/events classifyFailure) is the fallback
// for codes not listed here. Drift-tested against the shared FailureKind vocabulary.

/** The FailureKind vocabulary, mirrored here so the schema package needs no dependency on events. */
export const FAILURE_KIND_NAMES = [
  "plan_quota_exhausted",
  "quota_exhausted",
  "rate_limited",
  "context_overflow",
  "budget_ceiling",
  "step_exhaustion",
  "approval_pending",
  "model_unavailable",
  "tool_error",
  "user_cancelled",
  "unknown",
] as const;

export type FailureKindName = (typeof FAILURE_KIND_NAMES)[number];

/**
 * error_code → kind. Each row names the producer it was read from.
 *  - session_budget_ceiling, spend_capped, budget_stopped: Naelao-side caps (owner-controlled).
 *  - quota_exceeded, infra_quota_exceeded: "monthly usage (or infra usage) limit reached for your
 *    plan" (NaelaoAgentDO, index.ts). Ruling: a plan allowance, not a provider quota, so
 *    plan_quota_exhausted — cost if wrong: the agent waits for a reset instead of the owner being
 *    asked to change the plan. The text classifier (packages/events) agrees.
 *  - plan_token_quota_reached: the plan token window refused inference before dispatch.
 *  - rate_limited: HTTP 429 from the agents worker.
 *  - context_length_exceeded: provider context-window refusal (NaelaoAgentDO, loop-budget).
 *  - model_unavailable: configured model not reachable on this account.
 *  - run_cancelled: a person's stop request, while the task was still queued (AgentTaskWorkflow).
 */
export const FAILURE_ERROR_CODE_KINDS = {
  session_budget_ceiling: "budget_ceiling",
  spend_capped: "budget_ceiling",
  budget_stopped: "budget_ceiling",
  quota_exceeded: "plan_quota_exhausted",
  infra_quota_exceeded: "plan_quota_exhausted",
  plan_token_quota_reached: "plan_quota_exhausted",
  rate_limited: "rate_limited",
  context_length_exceeded: "context_overflow",
  model_unavailable: "model_unavailable",
  run_cancelled: "user_cancelled",
  session_budget_pending_approval: "approval_pending",
  // Ruling: a per-user daily Naelao cap, so budget_ceiling (owner-controlled). It may clear at the
  // daily reset; cost if wrong: the agent does not retry at reset and the owner must raise the cap.
  daily_user_budget_exhausted: "budget_ceiling",
  // Explicit unknowns: the budget status could not be read. The code is mapped, but the cause is
  // not claimed; these rows are counted in the unknown rate.
  session_budget_status_unavailable: "unknown",
  daily_user_budget_unavailable: "unknown",
  stt_quota_exceeded: "plan_quota_exhausted",
  // Naelao-side caps the owner or a member set, or a daily platform cap.
  budget_ceiling: "budget_ceiling",
  budget_exceeded: "budget_ceiling",
  user_window_budget_exhausted: "budget_ceiling",
  email_daily_limit: "budget_ceiling",
  widget_daily_limit: "budget_ceiling",
  public_api_key_daily_limit: "budget_ceiling",
  attachment_ocr_daily_limit_reached: "budget_ceiling",
  attachment_visual_analysis_daily_limit_reached: "budget_ceiling",
  payer_mandate_period_limit_exceeded: "budget_ceiling",
  managed_service_entitlement_period_limit: "budget_ceiling",
  step_exhaustion: "step_exhaustion",
  tool_failed: "tool_error",
  // Met on staging (2026-12-31): a helper's own turn cap, a connected computer without its sandbox, a
  // refused email.
  worker_session_budget_exhausted: "budget_ceiling",
  bridge_bubblewrap_unavailable: "tool_error",
  E_VALIDATION_ERROR: "tool_error",
  too_many_attempts: "rate_limited",
  model_not_in_plan: "model_unavailable",
  model_not_eligible: "model_unavailable",
  model_price_unavailable: "model_unavailable",
  account_model_not_supported: "model_unavailable",
  stt_model_not_in_plan: "model_unavailable",
  unsupported_base_model: "model_unavailable",
  voice_transcription_not_available_for_selected_model: "model_unavailable",
  user_cancelled: "user_cancelled",
  // Refused edits of a bot's files (Part 34).
  text_trimmed: "tool_error",
  skill_renamed: "tool_error",
} as const satisfies Record<string, FailureKindName>;

export type FailureErrorCode = keyof typeof FAILURE_ERROR_CODE_KINDS;

export interface CodeFirstFailureInput {
  errorCode?: string | null;
  text?: string | null;
  /** Text classification, used only when the code is absent or unmapped. */
  fallback: (text: string) => string;
}

export interface CodeFirstFailureResult {
  kind: string;
  /** "error_code" when the producer's code decided; "fallback" when text classification did. */
  source: "error_code" | "fallback";
}

/**
 * Codes that are not run causes of their own, grouped by shape. Ordered; the first match wins.
 * These say what was refused, so they decide before any text.
 */
const ERROR_CODE_FAMILIES: ReadonlyArray<readonly [RegExp, FailureKindName]> = [
  [/^invalid_|_invalid$/, "tool_error"],
  [/_approval_required$|_approval_pending$|pending_approval/, "approval_pending"],
  [/_rate_limit(ed)?$|^too_many_(requests|subscriptions)$/, "rate_limited"],
  // A refused request: bad input, missing access, a changed or absent record, or a size or count cap.
  [/(^|_)(invalid|required|conflict|mismatch|found|denied|forbidden|revoked|unsupported|supported|large|missing|disabled|stale|changed|request|declared|untrusted|scope|inactive|active|granted|allowed|expired|exists|retired|rejected|erased|incompatible|unverified|blocked|configured|unconfigured|enabled|authorized|limit|exceeded|reached|full|suspended|consumed|unresolved|cancellable)$/, "tool_error"],
  [/_(required|invalid|mismatch|conflict|denied)_|^unsupported_|^unknown_|^too_many_/, "tool_error"],
  [/(^|_)(not|no|already|cannot|must|requires|needs|only|too|exceeds|before|during)(_|$)|_(paused|manual|pinned|corrupt|violation|race|soon|unsafe|empty|full|limited|taken|duplicate|used|closed|gone|removed|locked|archived|deleted)$|^(unauthorized|unsafe|unexpected|bad|private|stale)(_|$)/, "tool_error"],
];

/** Codes that only say something did not work. The text speaks; with no clue the kind is unknown. */
const INDETERMINATE_CODE = /(^|_)(unavailable|failed|failure|error|busy|timeout|timed_out|uncertain|incomplete|unknown|progress|pending|lost|cancelled|required_retry|unhandled|exception|not_ready|unreachable|interrupted|aborted|exhausted)$/;

/** Refusals whose names fit none of the shapes above, listed one by one (all tool_error). */
const REFUSED_CODES: ReadonlySet<string> = new Set(`partner_extension_id_in_use partner_publisher_revoked_here
agent37_image_digest_unconfirmed business_action_quantity_overflow price_below_wholesale_floor paused
channel_extension_event_in_flight extension_resource_grant_operation_in_flight managed_service_model_entitlement_outlives_capability
SLOT_ALREADY_BOOKED action_receipt_contention app_tool_call_resolved archive_contains_foreign_space_row
archive_contains_foreign_tenant_row archive_schema_from_future archive_write_failed_retry_same_request_id artifact_output_changed_since_transfer
bot_deletion_unscheduled browser_capacity_queued business_role_blueprint_stale_or_unsigned channel_artifact_version_is_immutable
coordination_singleton_active_duplicates customer_test_authority_changed_after_delivery deleted department_outside_project_space
destination_unverifiable duplicate_singleton_project egress_sensitive_payload email_delivery_indeterminate
expired_or_used_challenge export_request_id_reused_with_different_input extension_object_result_exceeded_schema extension_package_publisher_key_revoked_at_destination
extension_package_release_revoked_at_destination extension_release_artifact_immutable extension_release_publisher_source_immutable extension_update_review_stale_pin
frozen_for_rfc gadget_schema_update_unsafe_migration group_board_bot_grant_insufficient group_board_preset_insufficient
group_extension_preset_insufficient idempotency_key_reuse incomplete_activity_correlation key_reused
legacy_sharing_candidates_remain license_product_provisioning micro_app_data_export_duplicate_snapshot newer_refresh_requested
owned_bots_block_leave phone_simulation_speech_unsupported_for_provider product_user_erasure_started product_user_micro_app_erasure_started
product_user_micro_app_uninstalled product_user_micro_app_user_erasure_in_progress_or_complete project_extension_unmanaged provisioning_dependency_cycle
qa_seed_batch_contains_enabled_job qa_seed_product_write_refused qa_unseed_product_delete_refused replay_detected
request_id_reused_for_different_archive required_extension_version_unpinned restore_transaction_rolled_back scheduled_job_run_reconciliation_raced
shared_chat_history_kept space_bot_protected template_setup_update_schema_unchanged use_leave_route
userport_connector_cleanup_requested verified_archive_integrity_failed_use_new_request_id verified_archive_object_missing_use_new_request_id verify_owner_email_first
website_crawl_key_reused website_crawl_superseded website_crawl_total_bytes website_refresh_backoff
website_upstream_status workflow_knowledge_resource_result_exceeded_schema workflow_object_resource_result_exceeded_schema workflow_structured_data_result_exceeded_schema
connected_by_another_person connection_private
sole_space_owner workspace_manual_resolution_stale_input workspace_manual_resolution_stale_target`.split(/\s+/));

/** The kind a code alone implies, or null when the code has no mapping (a test fails on that). */
export function errorCodeKind(code: string): FailureKindName | null {
  if (Object.prototype.hasOwnProperty.call(FAILURE_ERROR_CODE_KINDS, code)) return FAILURE_ERROR_CODE_KINDS[code as FailureErrorCode];
  const family = ERROR_CODE_FAMILIES.find(([pattern]) => pattern.test(code));
  if (family) return family[1];
  if (REFUSED_CODES.has(code)) return "tool_error";
  return INDETERMINATE_CODE.test(code) ? "unknown" : null;
}

export function classifyFailureCodeFirst(input: CodeFirstFailureInput): CodeFirstFailureResult {
  const code = input.errorCode ?? "";
  const kind = code ? errorCodeKind(code) : null;
  // A mapped code that is explicitly unknown still wins; an outage-shaped family code does not.
  if (kind !== null && (kind !== "unknown" || Object.prototype.hasOwnProperty.call(FAILURE_ERROR_CODE_KINDS, code))) {
    return { kind, source: "error_code" };
  }
  return { kind: input.fallback(input.text ?? ""), source: "fallback" };
}

export * from "./run-timeline.js";
