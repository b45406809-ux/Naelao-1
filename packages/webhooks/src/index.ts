// Outbound webhook signing (HMAC-SHA256), delivery queue publishing, retry state
import { checkSsrf } from "@naelao/security";
import { withTraceId } from "./trace.js";

export interface WebhookSubscription {
  id: string;
  tenant_id: string;
  url: string;
  events: string[];
  secret: string;
  enabled: boolean;
  created_at: string;
}

export interface WebhookDelivery {
  id: string;
  subscription_id: string;
  tenant_id: string;
  event_type: string;
  payload: string;
  status: "pending" | "delivered" | "failed";
  attempt_count: number;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface WebhookQueue {
  send(
    msg: WebhookQueueMessage,
    options?: { delaySeconds: number }
  ): Promise<void>;
}

// The queue carries identifiers and the body only. The destination URL and the
// signing secret are loaded from the subscription store at delivery time, so
// queue retention and logs never hold a signing secret.
export interface WebhookQueueMessage {
  type: "webhook_delivery";
  delivery_id: string;
  subscription_id: string;
  tenant_id: string;
  event_type: string;
  payload: string;
  attempt: number;
}

// Sign a webhook payload with HMAC-SHA256
export async function signWebhookPayload(
  payload: string,
  secret: string,
  timestamp: number
): Promise<string> {
  const signingInput = `${timestamp}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signingInput)
  );
  const hexSig = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestamp},v1=${hexSig}`;
}

// Verify an inbound webhook signature
export async function verifyWebhookSignature(
  payload: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300
): Promise<boolean> {
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) return false;
  // A header carries one v1 per valid secret: two while a rotated secret is still accepted.
  const match = /^t=(\d{1,12})((?:,v1=[0-9a-f]{64}){1,2})$/i.exec(signatureHeader);
  if (!match?.[1] || !match[2]) return false;
  const timestamp = Number(match[1]);
  if (
    !Number.isSafeInteger(timestamp) ||
    Math.abs(Date.now() / 1000 - timestamp) > toleranceSeconds
  )
    return false;
  const expectedSig = await signWebhookPayload(payload, secret, timestamp);
  const expected = expectedSig.split(",v1=")[1] ?? "";
  const expBuf = hexToBuf(expected);
  let valid = false;
  for (const received of match[2].split(",v1=").slice(1)) {
    const recBuf = hexToBuf(received);
    let diff = 0;
    for (let i = 0; i < expBuf.length; i++)
      diff |= (expBuf[i] ?? 0) ^ (recBuf[i] ?? 0);
    valid = diff === 0 || valid;
  }
  return valid;
}

export interface LoadedWebhookSubscription {
  url: string;
  secret: string;
  /** The rotated-out secret, while its overlap lasts. */
  previousSecret?: string | undefined;
  enabled: boolean;
}

// Resolves the current destination and secret for a queued delivery. Returning
// null (subscription deleted) or enabled=false makes the delivery fail closed.
export type SubscriptionLoader = (
  msg: WebhookQueueMessage
) => Promise<LoadedWebhookSubscription | null>;

// Enqueue a webhook delivery
export async function enqueueWebhook(
  queue: WebhookQueue,
  db: D1Database,
  subscription: WebhookSubscription,
  eventType: string,
  payload: unknown
): Promise<string> {
  const deliveryId = crypto.randomUUID();
  const now = new Date().toISOString();
  const payloadStr = JSON.stringify(payload);

  await db
    .prepare(
      `INSERT INTO webhook_deliveries (id, subscription_id, event_type, payload_json, status, attempt_count, next_attempt_at, created_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`
    )
    .bind(deliveryId, subscription.id, eventType, payloadStr, now, now)
    .run();

  await queue.send(withTraceId({
    type: "webhook_delivery",
    delivery_id: deliveryId,
    subscription_id: subscription.id,
    tenant_id: subscription.tenant_id,
    event_type: eventType,
    payload: payloadStr,
    attempt: 1,
  }));

  return deliveryId;
}

// Deliver a webhook with retry backoff. R-D20-2: eight attempts, 30 s growing to the queue's 12 h maximum delay.
const RETRY_DELAYS_SECONDS = [30, 120, 600, 1800, 7200, 21600, 43200];
export const MAX_WEBHOOK_ATTEMPTS = RETRY_DELAYS_SECONDS.length + 1;
/** A subscription that has not accepted a delivery for this long is switched off. */
const DISABLE_AFTER_MS = 3 * 86_400_000;
const MAX_WEBHOOK_REDIRECTS = 5;

class WebhookPolicyError extends Error {}

async function fetchWebhook(url: string, init: RequestInit): Promise<Response> {
  let target = url;
  for (let redirects = 0; redirects <= MAX_WEBHOOK_REDIRECTS; redirects++) {
    const check = await checkSsrf(target);
    if (check.blocked)
      throw new WebhookPolicyError("webhook_destination_blocked");
    const response = await fetch(target, { ...init, redirect: "manual" });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location || redirects === MAX_WEBHOOK_REDIRECTS) {
      throw new WebhookPolicyError("webhook_redirect_limit_exceeded");
    }
    try {
      target = new URL(location, target).toString();
    } catch {
      throw new WebhookPolicyError("webhook_redirect_invalid");
    }
  }
  throw new WebhookPolicyError("webhook_redirect_limit_exceeded");
}

export async function deliverWebhook(
  msg: WebhookQueueMessage,
  queue: WebhookQueue,
  db: D1Database,
  loadSubscription: SubscriptionLoader
): Promise<"delivered" | "retrying" | "failed" | "disabled"> {
  if (
    !Number.isSafeInteger(msg.attempt) ||
    msg.attempt < 1 ||
    msg.attempt > MAX_WEBHOOK_ATTEMPTS
  ) {
    throw new Error("invalid_webhook_attempt");
  }
  const subscription = await loadSubscription(msg);
  if (!subscription || !subscription.enabled) {
    await db
      .prepare(
        "UPDATE webhook_deliveries SET status = 'failed', attempt_count = ?, next_attempt_at = NULL, last_response_status = NULL WHERE id = ?"
      )
      .bind(msg.attempt, msg.delivery_id)
      .run();
    return "failed";
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signWebhookPayload(
    msg.payload,
    subscription.secret,
    timestamp
  );
  const signatures = subscription.previousSecret
    ? `${signature},v1=${(await signWebhookPayload(msg.payload, subscription.previousSecret, timestamp)).split(",v1=")[1]}`
    : signature;
  let response: Response;
  try {
    response = await fetchWebhook(subscription.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Naelao-Signature": signatures,
        "X-Naelao-Event": msg.event_type,
        "X-Naelao-Delivery": msg.delivery_id,
      },
      body: msg.payload,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (error instanceof WebhookPolicyError) {
      await db
        .prepare(
          "UPDATE webhook_deliveries SET status = 'failed', attempt_count = ?, next_attempt_at = NULL, last_response_status = NULL WHERE id = ?"
        )
        .bind(msg.attempt, msg.delivery_id)
        .run();
      return "failed";
    }
    return afterFailure(msg, queue, db, null);
  }
  if (response.ok) {
    await response.body?.cancel().catch(() => undefined);
    await db
      .prepare(
        "UPDATE webhook_deliveries SET status = 'delivered', attempt_count = ?, next_attempt_at = NULL, last_response_status = ?, delivered_at = ? WHERE id = ?"
      )
      .bind(
        msg.attempt,
        response.status,
        new Date().toISOString(),
        msg.delivery_id
      )
      .run();
    await db
      .prepare("UPDATE webhook_subscriptions SET failing_since = NULL, failure_count = 0, last_delivered_at = ? WHERE id = ? AND tenant_id = ?")
      .bind(new Date().toISOString(), msg.subscription_id, msg.tenant_id)
      .run();
    return "delivered";
  }
  await response.body?.cancel().catch(() => undefined);
  return afterFailure(msg, queue, db, response.status);
}

/** Schedules the retry, counts the failure against the subscription and switches it off after three days of them. */
async function afterFailure(
  msg: WebhookQueueMessage,
  queue: WebhookQueue,
  db: D1Database,
  responseStatus: number | null
): Promise<"retrying" | "failed" | "disabled"> {
  // A queued retry of a subscription switched off below finds it disabled and marks the delivery failed.
  const outcome = await scheduleRetry(msg, queue, db, responseStatus);
  const now = Date.now();
  await db
    .prepare("UPDATE webhook_subscriptions SET failure_count = failure_count + 1, failing_since = COALESCE(failing_since, ?) WHERE id = ? AND tenant_id = ?")
    .bind(new Date(now).toISOString(), msg.subscription_id, msg.tenant_id)
    .run();
  const disabled = await db
    .prepare("UPDATE webhook_subscriptions SET enabled = 0, disabled_reason = 'failing_for_3_days', updated_at = ? WHERE id = ? AND tenant_id = ? AND enabled = 1 AND failing_since <= ?")
    .bind(new Date(now).toISOString(), msg.subscription_id, msg.tenant_id, new Date(now - DISABLE_AFTER_MS).toISOString())
    .run();
  return disabled.meta?.changes ? "disabled" : outcome;
}

async function scheduleRetry(
  msg: WebhookQueueMessage,
  queue: WebhookQueue,
  db: D1Database,
  responseStatus: number | null
): Promise<"retrying" | "failed"> {
  const nextAttempt = msg.attempt + 1;
  const delaySeconds = RETRY_DELAYS_SECONDS[msg.attempt - 1];
  if (delaySeconds !== undefined) {
    const nextAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
    await db
      .prepare(
        "UPDATE webhook_deliveries SET attempt_count = ?, next_attempt_at = ?, last_response_status = ? WHERE id = ?"
      )
      .bind(nextAttempt, nextAt, responseStatus, msg.delivery_id)
      .run();
    await queue.send({ ...msg, attempt: nextAttempt }, { delaySeconds });
    return "retrying";
  }
  await db
    .prepare(
      "UPDATE webhook_deliveries SET status = 'failed', attempt_count = ?, next_attempt_at = NULL, last_response_status = ? WHERE id = ?"
    )
    .bind(msg.attempt, responseStatus, msg.delivery_id)
    .run();
  return "failed";
}

function hexToBuf(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

export * from "./ingress.js";
export * from "./replay-lake.js";
export * from "./lenient-zod.js";
export * from "./schema-repair.js";
export * from "./delivery-consumer.js";
export * from "./events.js";
export * from "./unsubscribe.js";
