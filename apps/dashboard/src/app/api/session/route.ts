import { apiBase, ATTRIBUTES, COOKIE, fromThisConsole, sessionToken } from "../../../lib/session-cookie-server";

export const runtime = "edge";
const forbidden = () => new Response("Forbidden", { status: 403 });

export async function POST(request: Request): Promise<Response> {
  if (!fromThisConsole(request)) return forbidden();
  const body = await request.json().catch(() => null) as { token?: unknown } | null;
  const token = body?.token;
  if (typeof token !== "string" || token.length > 3500 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return new Response("Invalid session", { status: 400 });
  let exp = 0;
  try { exp = Number((JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown }).exp); } catch { /* rejected below */ }
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) return new Response("Invalid session", { status: 400 });
  return new Response(null, { status: 204, headers: { "set-cookie": `${COOKIE}=${token}; ${ATTRIBUTES}; Expires=${new Date(exp * 1000).toUTCString()}`, "cache-control": "no-store" } });
}

/** Signs out: revokes at the API, then removes the cookie. */
export async function DELETE(request: Request): Promise<Response> {
  if (!fromThisConsole(request)) return forbidden();
  const token = sessionToken(request);
  if (token) {
    const response = await fetch(`${apiBase()}/v1/auth/revoke`, { method: "POST", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    // Keep the cookie when revocation failed, so the person can try again.
    if (!response.ok && response.status !== 401) return new Response("Could not revoke this session", { status: 502 });
  }
  return new Response(null, { status: 204, headers: { "set-cookie": `${COOKIE}=; ${ATTRIBUTES}; Max-Age=0`, "cache-control": "no-store" } });
}
