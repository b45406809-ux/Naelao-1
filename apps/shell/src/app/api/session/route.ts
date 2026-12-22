// D01.W6: puts a product session token into an HttpOnly cookie on the shell's own origin, so page
// scripts can no longer read it. Sign-in itself still goes straight to the API (its per-address rate
// limits would be shared by everyone behind a proxy); the shell hands the token here right after.
// The router already accepts this cookie, and API calls then go through /api/naelao.
export const runtime = "edge";

const COOKIE = "__Host-naelao-desk";
const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

/** Only this shell's own pages may set or end the cookie session. */
function sameOrigin(request: Request): boolean {
  return request.headers.get("origin") === new URL(request.url).origin && request.headers.get("x-naelao-cookie-session") === "1";
}

function readCookie(request: Request): { token: string; userId: string; spaceId: string } | null {
  const raw = request.headers.get("cookie")?.split(";").map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!raw || raw.length > 4096) return null;
  try { return JSON.parse(atob(raw)) as { token: string; userId: string; spaceId: string }; } catch { return null; }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return new Response("Forbidden", { status: 403 });
  const body = await request.json().catch(() => null) as { space_id?: unknown; end_user_id?: unknown; session_token?: unknown; expires_at?: unknown } | null;
  const plain = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
  if (!body || !plain(body.space_id) || !plain(body.end_user_id) || !plain(body.session_token) || !body.session_token.startsWith("nps_")) return new Response("Invalid session", { status: 400 });
  const expires = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
  if (!Number.isFinite(expires) || expires <= Date.now()) return new Response("Invalid session", { status: 400 });
  const value = btoa(JSON.stringify({ token: body.session_token, userId: body.end_user_id, productId: body.space_id, spaceId: body.space_id, expiresAt: body.expires_at }));
  return new Response(null, { status: 204, headers: { "set-cookie": `${COOKIE}=${value}; ${ATTRIBUTES}; Expires=${new Date(expires).toUTCString()}`, "cache-control": "no-store" } });
}

/** Signs out: revokes the session at the API, then removes the cookie. */
export async function DELETE(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return new Response("Forbidden", { status: 403 });
  const session = readCookie(request);
  if (session) {
    const base = process.env.NAELAO_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";
    const response = await fetch(`${base}/v1/spaces/${encodeURIComponent(session.spaceId)}/end-users/logout`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ end_user_id: session.userId, session_token: session.token }), signal: AbortSignal.timeout(15000),
    });
    // Keep the cookie when revocation failed, so the person can try again.
    if (!response.ok && response.status !== 401) return new Response("Could not revoke this session", { status: 502 });
  }
  return new Response(null, { status: 204, headers: { "set-cookie": `${COOKIE}=; ${ATTRIBUTES}; Max-Age=0`, "cache-control": "no-store" } });
}
