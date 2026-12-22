// D01.W6: forwards the console's API calls, turning its HttpOnly session cookie into the bearer token.
import { apiBase, fromThisConsole, sessionToken } from "../../../../lib/session-cookie-server";

export const runtime = "edge";

async function proxy(request: Request, { params }: { params: { naelaoRoute: string[] } }) {
  const path = params.naelaoRoute;
  if (path[0] !== "v1" || path.some(segment => segment === ".." || segment === "." || segment.includes("/")) || path[1] === "internal") return new Response("Not found", { status: 404 });
  if (!fromThisConsole(request)) return new Response("Forbidden", { status: 403 });
  const token = sessionToken(request);
  if (!token) return Response.json({ error_code: "unauthorized", message: "Sign in again" }, { status: 401 });
  const upstream = new URL(apiBase());
  if (upstream.protocol !== "https:" && !(upstream.protocol === "http:" && ["localhost", "127.0.0.1"].includes(upstream.hostname))) return new Response("API configuration requires HTTPS", { status: 503 });
  upstream.pathname = `/${path.map(encodeURIComponent).join("/")}`;
  // The hosting adapter adds the route segments to the query under this parameter's name. The name is one
  // no API route uses (a plain "path" would replace a caller's ?path=), and it is not forwarded.
  const query = new URL(request.url).searchParams;
  query.delete("naelaoRoute");
  query.delete("nxtPnaelaoRoute");
  upstream.search = query.toString();
  const headers = new Headers(request.headers);
  for (const header of ["host", "connection", "content-length", "transfer-encoding", "x-forwarded-host", "x-forwarded-proto", "cookie", "x-naelao-cookie-session"]) headers.delete(header);
  headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(upstream, { method: request.method, headers, redirect: "manual", ...(request.method === "GET" || request.method === "HEAD" ? {} : { body: await request.arrayBuffer() }), signal: AbortSignal.timeout(120000) });
  return new Response(response.body, { status: response.status, headers: response.headers });
}
export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE, proxy as HEAD };
