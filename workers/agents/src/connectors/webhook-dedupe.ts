// D20.M1.1: a provider that re-sends a connector webhook must not wake the bot twice.
import { D1IdempotencyStore, withIdempotency } from "@naelao/idempotency";

const TTL_SECONDS = 86_400;

/** The run was not accepted (busy, rate limited, unavailable): the key is released so a retry runs. */
export class WebhookNotAccepted extends Error {
  constructor(readonly status: number) { super("webhook_not_accepted"); }
}

export type WebhookDelivery = "handled" | "duplicate" | "in_progress" | "retry_later";

/** Run `deliver` once per (Space, platform, signed body). Only the signed bytes name an event: an
 * unsigned delivery-id header would let a captured body be replayed under a new id.
 * Ruling: two identical bodies within 24 hours are one event. */
export async function deliverWebhookOnce(
  db: D1Database,
  input: { tenantId: string; spaceId: string; platform: string; rawBody: string },
  deliver: () => Promise<void>,
): Promise<WebhookDelivery> {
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
