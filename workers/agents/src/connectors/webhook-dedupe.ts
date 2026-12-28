// D20.M1.1: a provider that re-sends a connector webhook must not wake the bot twice.
import { D1IdempotencyStore, withIdempotency, withReceipt } from "@naelao/idempotency";

const TTL_SECONDS = 86_400;

/** The run was not accepted (busy, rate limited, unavailable): the key is released so a retry runs. */
export class WebhookNotAccepted extends Error {
  constructor(readonly status: number) { super("webhook_not_accepted"); }
}

export type WebhookDelivery = "handled" | "duplicate" | "in_progress" | "retry_later";

/** Run `deliver` once per (Space, platform, signed body). Only the signed bytes name an event: an
 * unsigned delivery-id header would let a captured body be replayed under a new id.
 * With the platform's own `eventId` (read from the signed body) the receipt is permanent, which covers
 * D11.M8.1's seven days. Ruling: without one, two identical bodies within 24 hours are one event. */
export async function deliverWebhookOnce(
  db: D1Database,
  input: { tenantId: string; spaceId: string; platform: string; rawBody: string; eventId?: string | undefined },
  deliver: () => Promise<void>,
): Promise<WebhookDelivery> {
  if (input.eventId) return deliverByEventId(db, { ...input, eventId: input.eventId }, deliver);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${input.spaceId}\u0000${input.platform}\u0000${input.rawBody}`));
  const key = `connector:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  let ran = false;
  try {
    await withIdempotency(new D1IdempotencyStore(db), key, input.tenantId, TTL_SECONDS, async () => {
      ran = true;
      await deliver();
      return { status: 200, body: { delivered: true } };
    });
    return ran ? "handled" : "duplicate";
  } catch (error) {
    if ((error as { error_code?: unknown }).error_code === "conflict" && !ran) return "in_progress";
    if (ran) return "retry_later";
    throw error;
  }
}

async function deliverByEventId(
  db: D1Database,
  input: { tenantId: string; spaceId: string; platform: string; eventId: string },
  deliver: () => Promise<void>,
): Promise<WebhookDelivery> {
  const provider = `connector:${input.platform}`;
  const id = `${input.tenantId}:${input.spaceId}:${input.eventId}`;
  let ran = false;
  try {
    const run = await withReceipt({
      claim: async () => ((await db.prepare("INSERT OR IGNORE INTO processed_webhook_events (provider, event_id, event_type) VALUES (?, ?, 'connector')")
        .bind(provider, id).run()).meta?.changes ?? 0) > 0,
      failed: () => db.prepare("DELETE FROM processed_webhook_events WHERE provider = ? AND event_id = ?").bind(provider, id).run(),
    }, async () => { ran = true; await deliver(); return { value: null }; });
    return run.duplicate ? "duplicate" : "handled";
  } catch (error) {
    if (ran) return "retry_later";
    throw error;
  }
}
