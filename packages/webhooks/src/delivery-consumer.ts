// D20.8.5 queue consumer. The queue carries identifiers and the body only (see WebhookQueueMessage). This module
// resolves the destination and the signing secret by subscription id at delivery time and fails closed: a missing,
// tenant-mismatched, disabled or unopenable subscription marks the delivery failed without any network call.
import { deliverWebhook, type SubscriptionLoader, type WebhookQueue, type WebhookQueueMessage } from "./index.js";

/** Opens the sealed signing secret stored on webhook_subscriptions. Throws when the secret cannot be opened. */
export type OpenSubscriptionSecret = (sealed: string, tenantId: string) => Promise<string>;

export interface WebhookDeliveryConsumerEnv {
  PLATFORM_DB: D1Database;
  WEBHOOKS_QUEUE: WebhookQueue;
}

interface SubscriptionRow {
  url: string;
  secret: string;
  enabled: number;
}

/** Loads the current destination and opened secret for a queued delivery; null means fail closed. */
export function webhookSubscriptionLoader(db: D1Database, openSecret: OpenSubscriptionSecret): SubscriptionLoader {
  return async (msg: WebhookQueueMessage) => {
    const row = await db
      .prepare("SELECT url, secret, enabled FROM webhook_subscriptions WHERE id = ?1 AND tenant_id = ?2")
      .bind(msg.subscription_id, msg.tenant_id)
      .first<SubscriptionRow>();
    if (!row) return null;
    if (row.enabled !== 1) return { url: row.url, secret: "", enabled: false };
    let secret: string;
    try {
      secret = await openSecret(row.secret, msg.tenant_id);
    } catch {
      return null;
    }
    return { url: row.url, secret, enabled: true };
  };
}

function isValidAttempt(attempt: unknown): boolean {
  return Number.isSafeInteger(attempt) && (attempt as number) >= 1 && (attempt as number) <= 5;
}

/**
 * Queue handler body. A delivery that throws is retried by the queue while its attempt is in range; a message
 * with an out-of-range attempt can never succeed, so it is acknowledged instead of looping.
 */
export async function webhookDeliveryQueue(
  batch: { messages: Array<{ body: WebhookQueueMessage; ack(): void; retry(): void }> },
  env: WebhookDeliveryConsumerEnv,
  openSecret: OpenSubscriptionSecret,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await deliverWebhook(message.body, env.WEBHOOKS_QUEUE, env.PLATFORM_DB, webhookSubscriptionLoader(env.PLATFORM_DB, openSecret));
      message.ack();
    } catch {
      if (isValidAttempt(message.body?.attempt)) message.retry();
      else message.ack();
    }
  }
}
