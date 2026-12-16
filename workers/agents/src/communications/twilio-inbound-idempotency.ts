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
