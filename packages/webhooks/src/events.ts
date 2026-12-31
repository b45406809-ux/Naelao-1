// D20.M2: the outbound event catalogue, subscription secrets and publishing.
import type { WebhookQueue } from "./index.js";
import { withTraceId } from "./trace.js";

export const EVENT_SCHEMA = "naelao.event.v1";

/** Events a subscription can ask for. */
export const EVENT_TYPES = ["run.completed", "run.failed", "approval.requested"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);
}

/** Thin by design: ids only, never chat text. */
export interface EventPayload {
  schema: typeof EVENT_SCHEMA;
  id: string;
  type: EventType;
  created_at: string;
  space_id: string;
  project_id: string | null;
  agent_id: string | null;
  session_id: string | null;
  run_id: string | null;
}

export interface PublishEventInput {
  tenantId: string;
  spaceId: string;
  type: EventType;
  projectId?: string | null | undefined;
  agentId?: string | null | undefined;
  sessionId?: string | null | undefined;
  runId?: string | null | undefined;
}

/** Records one delivery per matching subscription and queues it. Returns how many were queued. */
export async function publishEvent(db: D1Database, queue: WebhookQueue, input: PublishEventInput): Promise<number> {
  const { results } = await db.prepare(
    `SELECT id, events_json FROM webhook_subscriptions
      WHERE space_id = ?1 AND tenant_id = ?2 AND enabled = 1 AND (project_id IS NULL OR project_id = ?3) LIMIT 100`,
  ).bind(input.spaceId, input.tenantId, input.projectId ?? null).all<{ id: string; events_json: string }>();
  let queued = 0;
  for (const subscription of results) {
    let wanted: unknown;
    try { wanted = JSON.parse(subscription.events_json); } catch { continue; }
    if (!Array.isArray(wanted) || !wanted.includes(input.type)) continue;
    const now = new Date().toISOString();
    const deliveryId = crypto.randomUUID();
    const payload: EventPayload = { schema: EVENT_SCHEMA, id: deliveryId, type: input.type, created_at: now, space_id: input.spaceId,
      project_id: input.projectId ?? null, agent_id: input.agentId ?? null, session_id: input.sessionId ?? null, run_id: input.runId ?? null };
    const body = JSON.stringify(payload);
    await db.prepare(
      `INSERT INTO webhook_deliveries (id, subscription_id, event_type, payload_json, status, attempt_count, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
    ).bind(deliveryId, subscription.id, input.type, body, now, now).run();
    await queue.send(withTraceId({ type: "webhook_delivery", delivery_id: deliveryId, subscription_id: subscription.id,
      tenant_id: input.tenantId, event_type: input.type, payload: body, attempt: 1 }));
    queued++;
  }
  return queued;
}

async function subscriptionKey(platformSecret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(platformSecret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("naelao"), info: new TextEncoder().encode("event-subscription-secret-v1") },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

/** Seals a signing secret to its tenant; only a holder of the platform secret can open it. */
export async function sealSubscriptionSecret(platformSecret: string, tenantId: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(tenantId) },
    await subscriptionKey(platformSecret), new TextEncoder().encode(secret));
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

export async function openSubscriptionSecret(platformSecret: string, tenantId: string, sealed: string): Promise<string> {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data) throw new Error("invalid_sealed_secret");
  const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv), additionalData: new TextEncoder().encode(tenantId) },
    await subscriptionKey(platformSecret), fromBase64(data));
  return new TextDecoder().decode(opened);
}

export function newSubscriptionSecret(): string {
  return `whsec_${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
