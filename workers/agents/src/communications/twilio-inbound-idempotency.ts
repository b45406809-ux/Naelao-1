import { D1IdempotencyStore, withIdempotency } from "@naelao/idempotency";
// D20.8.4: the dedupe key for a Twilio inbound callback. The provider's idempotency token names
// the event; when it is absent the raw form body is the event. The binding and event are part of
// the key, and the result is hashed so it always fits the idempotency store's key limit.
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function twilioInboundIdempotencyKey(
  bindingId: string,
  event: string,
  providerToken: string | null,
  rawBody: string,
): Promise<string> {
  const eventId = providerToken && providerToken.length > 0 ? `token:${providerToken}` : `body:${await sha256Hex(rawBody)}`;
  return `twilio:${await sha256Hex(`${bindingId}\u0000${event}\u0000${eventId}`)}`;
}

// Ruling (D20.8.4): the TwiML reply is stored as a JSON envelope { xml, contentType } because the
// idempotency store keeps a JSON body. A non-2xx result is never cached: the key is released so the
// provider's retry runs again (the extension dispatch retry relies on this). A replay returns the
// same status, content type and XML without repeating side effects. Concurrent or reused keys are 409.
const TWILIO_INBOUND_TTL_SECONDS = 86_400;

class TwilioInboundRejected extends Error {
  constructor(readonly response: Response) {
    super("twilio_inbound_rejected");
  }
}

export async function withTwilioInboundIdempotency(
  db: D1Database,
  tenantId: string,
  key: string,
  execute: () => Promise<Response>,
): Promise<Response> {
  const store = new D1IdempotencyStore(db);
  try {
    const result = await withIdempotency(store, key, tenantId, TWILIO_INBOUND_TTL_SECONDS, async () => {
      const response = await execute();
      const xml = await response.text();
      const contentType = response.headers.get("content-type") ?? "application/xml";
      // A live-stream reply carries a one-time media ticket: it is served once, never stored.
      if (!response.ok || xml.includes("<Stream"))
        throw new TwilioInboundRejected(
          new Response(xml, { status: response.status, headers: { "content-type": contentType, "cache-control": "no-store" } }),
        );
      return { status: response.status, body: { xml, contentType } };
    });
    return new Response(result.body.xml, {
      status: result.status,
      headers: { "content-type": result.body.contentType, "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof TwilioInboundRejected) return error.response;
    const code = (error as { error_code?: unknown }).error_code;
    if (code === "conflict" || code === "key_reused")
      return new Response("", { status: 409, headers: { "cache-control": "no-store" } });
    throw error;
  }
}
