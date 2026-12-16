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
 *    asked to change the plan. The text classifier maps infra_quota_exceeded to budget_ceiling;
 *    the two paths disagree until the packages/events owner decides.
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

export function classifyFailureCodeFirst(input: CodeFirstFailureInput): CodeFirstFailureResult {
  const code = input.errorCode ?? "";
  if (Object.prototype.hasOwnProperty.call(FAILURE_ERROR_CODE_KINDS, code)) {
    return { kind: FAILURE_ERROR_CODE_KINDS[code as FailureErrorCode], source: "error_code" };
  }
  return { kind: input.fallback(input.text ?? ""), source: "fallback" };
}
