// Founding Member checkout start. A plain link (GET /api/founding-checkout) because the site CSP allows no script.
// Enforces the real cap (counts paid members in D1), records the start, then 303s to the Whop checkout.
// Env: WAITLIST_DB (D1), WHOP_FOUNDING_CHECKOUT_URL (https://whop.com/... set by the owner), FOUNDING_CAP (default 100).
const DEFAULT_CAP = 100;
const go = (path) => new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } });

export function safeCheckoutUrl(raw) {
  try {
    const u = new URL(String(raw ?? ""));
    if (u.protocol !== "https:") return null;
    if (u.hostname !== "whop.com" && !u.hostname.endsWith(".whop.com")) return null;
    return u.toString();
  } catch { return null; }
}

export async function onRequestGet({ env }) {
  const cap = Number.parseInt(env.FOUNDING_CAP ?? "", 10) || DEFAULT_CAP;
  const row = await env.WAITLIST_DB.prepare("SELECT COUNT(*) AS n FROM founding_members WHERE status = 'paid'").first();
  if ((row?.n ?? 0) >= cap) {
    await env.WAITLIST_DB.prepare("INSERT INTO founding_events (kind) VALUES ('checkout_closed')").run();
    return go("/founding-full");
  }
  const url = safeCheckoutUrl(env.WHOP_FOUNDING_CHECKOUT_URL);
  if (!url) return go("/founding-soon"); // checkout not configured yet: never send anyone to a broken page
  await env.WAITLIST_DB.prepare("INSERT INTO founding_events (kind) VALUES ('checkout_start')").run();
  return new Response(null, { status: 303, headers: { Location: url, "Cache-Control": "no-store" } });
}

export const onRequest = () => new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
