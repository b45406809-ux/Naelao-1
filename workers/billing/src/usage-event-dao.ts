import { currentTrace } from "../../../packages/tracing/src/index.js";
export interface UsageEventRowInput {
  id: string;
  orgId: string;
  spaceId?: string | null | undefined;
  eventType: string;
  quantity: number;
  recordedAt: string;
  eventHash: string;
  schemaVersion: number;
  unit: string;
  rateCardVersion: string;
  costCredits?: number | null | undefined;
  chargeMicros?: number | null | undefined;
  providerCostMicros?: number | null | undefined;
  priceStatus?: "priced" | "unpriced" | "estimated" | "missing" | null | undefined;
  projectId?: string | null | undefined;
  chatId?: string | null | undefined;
  payerId?: string | null | undefined;
  originatorUserId?: string | null | undefined;
  installationId?: string | null | undefined;
  runId?: string | null | undefined;
  provider?: string | null | undefined;
  modelId?: string | null | undefined;
  connectorProvider?: string | null | undefined;
  runtimeTier?: number | null | undefined;
  subjectHash?: string | null | undefined;
  payerKind?: string | null | undefined;
  decision?: string | null | undefined;
  serviceIdentityId?: string | null | undefined;
  serviceAuthorizationRevision?: string | null | undefined;
  metadataJson?: string | null | undefined;
  inputTokens?: number | null | undefined;
  outputTokens?: number | null | undefined;
  seedBatchId?: string | null | undefined;
}

function prepareUsageEventRow(database: D1Database, event: UsageEventRowInput): D1PreparedStatement {
  if (typeof event.rateCardVersion !== "string" || event.rateCardVersion.length < 1 || event.rateCardVersion.length > 80) {
    throw new RangeError("rateCardVersion must be a non-empty string up to 80 characters");
  }
  for (const [name, value] of [["chargeMicros", event.chargeMicros], ["providerCostMicros", event.providerCostMicros]] as const) {
    if (value !== undefined && value !== null && (!Number.isSafeInteger(value) || value < 0)) {
      throw new RangeError(`${name} must be a non-negative safe integer`);
    }
  }
  const columns = [
    "id", "org_id", "space_id", "event_type", "quantity", "recorded_at", "event_hash", "schema_version", "unit",
    "rate_card_version", "cost_credits", "project_id", "installation_id", "run_id", "provider", "model_id",
    "connector_provider", "runtime_tier", "subject_hash", "payer_kind", "decision", "service_identity_id", "service_authorization_revision",
  ];
  const values: unknown[] = [
    event.id, event.orgId, event.spaceId ?? null, event.eventType, event.quantity, event.recordedAt, event.eventHash,
    event.schemaVersion, event.unit, event.rateCardVersion, event.costCredits ?? null, event.projectId ?? null,
    event.installationId ?? null, event.runId ?? null, event.provider ?? null, event.modelId ?? null,
    event.connectorProvider ?? null, event.runtimeTier ?? null, event.subjectHash ?? null, event.payerKind ?? null,
    event.decision ?? null, event.serviceIdentityId ?? null, event.serviceAuthorizationRevision ?? null,
  ];
  if (event.metadataJson !== undefined && event.metadataJson !== null) {
    columns.push("metadata_json");
    values.push(event.metadataJson);
  }
  if (event.inputTokens !== undefined && event.inputTokens !== null) {
    columns.push("input_tokens");
    values.push(event.inputTokens);
  }
  if (event.outputTokens !== undefined && event.outputTokens !== null) {
    columns.push("output_tokens");
    values.push(event.outputTokens);
  }
  if (event.chatId !== undefined && event.chatId !== null) {
    columns.push("chat_id");
    values.push(event.chatId);
  }
  if (event.payerId !== undefined && event.payerId !== null) {
    columns.push("payer_id");
    values.push(event.payerId);
  }
  if (event.originatorUserId !== undefined && event.originatorUserId !== null) {
    columns.push("originator_user_id");
    values.push(event.originatorUserId);
  }
  if (event.seedBatchId !== undefined && event.seedBatchId !== null) {
    columns.push("seed_batch_id");
    values.push(event.seedBatchId);
  }
  if (event.chargeMicros !== undefined && event.chargeMicros !== null) {
    columns.push("charge_micros");
    values.push(event.chargeMicros);
  }
  if (event.providerCostMicros !== undefined && event.providerCostMicros !== null) {
    columns.push("provider_cost_micros");
    values.push(event.providerCostMicros);
  }
  if (event.priceStatus !== undefined && event.priceStatus !== null) {
    if (!["priced", "unpriced", "estimated", "missing"].includes(event.priceStatus)) throw new RangeError("priceStatus is invalid");
    columns.push("price_status");
    values.push(event.priceStatus);
  }
  const traceId = currentTrace()?.traceId;
  if (traceId) {
    columns.push("trace_id");
    values.push(traceId);
  }
  return database.prepare(
    `INSERT OR IGNORE INTO usage_events (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`
  ).bind(...values);
}

/** Product and QA event rows share this insert path; only the controlled QA caller supplies backdated timestamps/batch IDs. */
export async function insertUsageEventRow(database: D1Database, event: UsageEventRowInput): Promise<{ inserted: boolean }> {
  const result = await prepareUsageEventRow(database, event).run();
  return { inserted: result.meta.changes > 0 };
}

/** Submit one bounded tenant-batch atomically and preserve per-row INSERT OR IGNORE idempotency. */
export async function insertUsageEventRows(database: D1Database, events: UsageEventRowInput[]): Promise<{ inserted: number; deduplicated: number }> {
  if (!events.length || events.length > 500) throw new Error("usage_event_batch_size_invalid");
  const results = await database.batch(events.map(event => prepareUsageEventRow(database, event)));
  const inserted = results.reduce((total, result) => total + Number(result.meta.changes > 0), 0);
  return { inserted, deduplicated: results.length - inserted };
}
