// naelao.com waitlist: a plain HTML form POSTs here (no browser script is allowed by the site CSP).
// Stores one row per email in D1 (binding WAITLIST_DB). Deployed with: cd sites && wrangler pages deploy naelao-com
const EMAIL = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]{2,}$/;
const HOURLY_CAP = 300;

const go = (path) => new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } });

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });

  let form;
  try { form = await request.formData(); } catch { return go("/join-error"); }

  if (String(form.get("company") ?? "").trim() !== "") return go("/thanks"); // honeypot: pretend success

  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (email.length < 6 || email.length > 254 || !EMAIL.test(email)) return go("/join-error");

  const recent = await env.WAITLIST_DB
    .prepare("SELECT COUNT(*) AS n FROM waitlist WHERE created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 hour')")
    .first();
  if ((recent?.n ?? 0) >= HOURLY_CAP) return new Response("Too many sign-ups right now. Please try again later.", { status: 429, headers: { "Cache-Control": "no-store" } });

  await env.WAITLIST_DB.prepare("INSERT OR IGNORE INTO waitlist (email, source) VALUES (?1, 'naelao.com')").bind(email).run();
  return go("/thanks");
}

export const onRequest = () => new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
