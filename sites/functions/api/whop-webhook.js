// Whop webhook receiver for Founding Member payments. Signature scheme per https://docs.whop.com/developer/guides/webhooks:
// headers webhook-id, webhook-timestamp, webhook-signature ("v1,<base64>"); signed "{id}.{timestamp}.{raw body}" with
// HMAC-SHA256 keyed by the UTF-8 bytes of the whole ws_... secret (env WHOP_WEBHOOK_SECRET); reject if older than 5 minutes.
// UNVERIFIED against a real delivery: refund payload field names (docs list refund.created/updated without a shape)
// and which payment field carries the buyer email. Confirm with a Whop sandbox event before relying on either.
const TOLERANCE_S = 300;
const text = (body, status) => new Response(body, { status, headers: { "Cache-Control": "no-store" } });

const toBase64 = (buf) => { let s = ""; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function verify(secret, id, timestamp, header, raw, nowS = Math.floor(Date.now() / 1000)) {
  if (!secret || !id || !timestamp || !header) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowS - ts) > TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = toBase64(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${raw}`)));
  // The header may carry several space-separated "v1,<sig>" entries.
  return header.split(" ").some((part) => part.startsWith("v1,") && safeEqual(part.slice(3), expected));
}

export async function onRequestPost({ request, env }) {
  const raw = await request.text();
  if (raw.length > 262144) return text("Too large", 413);
  const ok = await verify(env.WHOP_WEBHOOK_SECRET, request.headers.get("webhook-id"), request.headers.get("webhook-timestamp"), request.headers.get("webhook-signature"), raw);
  if (!ok) return text("Invalid signature", 401);

  let evt;
  try { evt = JSON.parse(raw); } catch { return text("Bad JSON", 400); }
  const data = evt?.data ?? {};

  if (evt?.type === "payment.succeeded") {
    const paymentId = typeof data.id === "string" && data.id.startsWith("pay_") ? data.id : null;
    if (!paymentId) return text("No payment id", 400);
    const email = String(data.user?.email ?? data.email ?? "").trim().toLowerCase().slice(0, 254) || null;
    await env.WAITLIST_DB.prepare("INSERT OR IGNORE INTO founding_members (payment_id, email) VALUES (?1, ?2)").bind(paymentId, email).run();
  } else if (evt?.type === "refund.created" || evt?.type === "refund.updated") {
    const paymentId = data.payment?.id ?? data.payment_id ?? null;
    if (typeof paymentId === "string") {
      await env.WAITLIST_DB.prepare("UPDATE founding_members SET status = 'refunded', refunded_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE payment_id = ?1").bind(paymentId).run();
    }
  }
  return text("ok", 200); // unknown event types are acknowledged so Whop does not retry them
}

export const onRequest = () => new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
