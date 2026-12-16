// G-H01: Analytics event schema and CF Analytics Engine write helper
// Fulfills the append-only, 25M rows/day CF Analytics Engine write path.
// The runtime registry, PII scrub and slot layout live in @naelao/analytics-schema (D19.8.2);
// the EventType union below must match ANALYTICS_INGEST_EVENT_TYPES (drift-tested).

import { decideIngest, writeIngestRecord } from "@naelao/analytics-schema";

// ── Event types ───────────────────────────────────────────────────────────────

export type EventType =
  | "session_start"
  | "session_end"
  | "message_sent"
  | "agent_response"
  | "tool_called"
  | "tool_error"
  | "kb_retrieved"
  | "kb_doc_uploaded"
  | "space_created"
  | "space_deleted"
  | "login"
  | "register"
  | "user_erased"
  | "billing_checkout"
  | "subscription_changed"
  | "error"
  | "rate_limited"
  | "rating_submitted";

export interface AnalyticsEvent {
  eventType: EventType;
  tenantId: string;
  spaceId?: string;
  sessionId?: string;
  userId?: string;
  durationMs?: number;
  tokenCount?: number;
  errorCode?: string;
  rating?: number; // 1-5
  model?: string;
  toolName?: string;
  planTier?: string;
  metadata?: Record<string, string>; // max 5 key-value pairs
}

// ── CF Analytics Engine write ─────────────────────────────────────────────────
//
// CF Analytics Engine field layout (must stay stable — append-only schema):
//
//  indexes (string, max 20):
//    index1 = eventType
//    index2 = tenantId
//    index3 = spaceId       (empty string when absent)
//    index4 = sessionId     (empty string when absent)
//    index5 = userId        (empty string when absent)
//
//  doubles (number, max 20):
//    double1 = timestamp unix ms
//    double2 = durationMs   (0 when absent)
//    double3 = tokenCount   (0 when absent)
//    double4 = rating       (0 when absent)
//
//  blobs (string, max 20):
//    blob1 = errorCode      (empty string when absent)
//    blob2 = model          (empty string when absent)
//    blob3 = toolName       (empty string when absent)
//    blob4 = planTier       (empty string when absent)
//    blob5 = JSON.stringify(metadata ?? {})

/**
 * Validates and writes one event (D19.8.2). Returns the ingest decision kind so callers can
 * count unknown types and retry malformed ones. Validation and the PII scrub come from
 * @naelao/analytics-schema; the slot layout is unchanged.
 */
export function writeEvent(
  dataset: AnalyticsEngineDataset,
  event: AnalyticsEvent
): "accept" | "unknown_event_type" | "malformed" {
  const decision = decideIngest(event);
  if (decision.kind === "accept") writeIngestRecord(dataset, decision.record);
  return decision.kind;
}
