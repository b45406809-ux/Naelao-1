import { safePath } from "./log-safe.js";
import { takeNonce } from "./nonce-store.js";
import { AuthError, verifyJwt } from "@naelao/auth";
import { signHmac, verifyHmac } from "@naelao/crypto";
import type { NaelaoJwtClaims } from "@naelao/types";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { forbidden, unauthorized } from "./errors.js";
import { hasUnsignedBody, isInternalTokenV2, mintInternalTokenV2, verifyInternalTokenV2 } from "./internal-token-v2.js";

// Keep Context import used for module augmentation below
type _CtxRef = Context;

// Attach request ID to every request. Client ids are accepted only when they match the D21.M1.1
// contract (≤ 64 characters of [A-Za-z0-9-]); anything else is replaced with a generated UUID.
export const requestId = createMiddleware(async (c, next) => {
  const candidate = c.req.header("x-request-id") ?? "";
  const id = /^[A-Za-z0-9-]{1,64}$/.test(candidate)
    ? candidate
    : crypto.randomUUID();
  c.set("requestId", id);
  await next();
  // A WebSocket upgrade cannot be rebuilt: the copy would lose the socket, and 101 is refused.
  if (c.res.status === 101) return;
  // Routes that return a service-binding fetch() response directly through (proxyTo and
  // everything built on it, across every worker using this shared middleware) hand back a
  // Response whose headers the Workers runtime treats as immutable once the body starts
  // streaming. Mutating c.res.headers in place then throws "Can't modify immutable headers",
  // turning every proxied route's own successful response into a generic 500 — a genuine,
  // previously-undetected bug that only surfaces once a real end-to-end call hits a deployed
  // worker (nothing in this monorepo's test suite exercises workerd's actual immutable-headers
  // semantics). `new Response(body, otherResponse)` does NOT reliably yield a fresh, mutable
  // Headers instance either — it can still link back to the same immutable object — so build a
  // genuinely new `Headers()` and copy entries into it explicitly.
  const freshHeaders = new Headers();
  for (const [k, v] of c.res.headers.entries()) freshHeaders.append(k, v);
  freshHeaders.set("x-request-id", id);
  const status = c.res.status;
  let body: BodyInit | null = c.res.body;
  if (status >= 500 && /^application\/(?:[a-z0-9.+-]*\+)?json/i.test(freshHeaders.get("content-type") ?? "")) {
    // NQA07: a JSON 5xx body names its correlation id so the UI can show "Ref: <id>"; responses built
    // inline (not via errorResponse) used to omit it. 4xx bodies keep their exact shape (the id stays
    // available in the x-request-id header). Additive field only.
    try {
      const text = await c.res.clone().text();
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !("request_id" in parsed)
        && ("error_code" in parsed || "error" in parsed || "message" in parsed)) {
        body = JSON.stringify({ ...(parsed as Record<string, unknown>), request_id: id });
        freshHeaders.delete("content-length");
      } else body = text;
    } catch { /* leave the original body untouched */ }
  }
  if (status >= 500) {
    console.error({ event: "http_5xx", request_id: id, status, method: c.req.method, path: safePath(new URL(c.req.url).pathname) });
  }
  c.res = new Response(body, {
    status,
    statusText: c.res.statusText,
    headers: freshHeaders,
  });
});

// Hono context variable types
declare module "hono" {
  interface ContextVariableMap {
    requestId: string;
    claims: NaelaoJwtClaims;
    jwtSecret: string;
  }
}

// G-I01: Verify inter-worker HMAC token from x-naelao-internal-token header
// Format: t=<timestamp>,v1=<hmac-hex>
// Rejects tokens older than 60 seconds.
export async function verifyInternalToken(
  header: string | undefined,
  tenantId: string,
  secret: string
): Promise<boolean> {
  const token = parseMacToken(header);
  if (!token || Math.abs(Date.now() - token.timestamp) > 60_000) return false;
  const { ts, sig } = token;
  return verifyHmac(`internal:${tenantId}:${ts}`, sig, secret);
}

function parseMacToken(header: string | undefined): {
  ts: string;
  sig: string;
  timestamp: number;
} | null {
  if (!header || header.length > 128) return null;
  const fields = header.split(",");
  if (fields.length !== 2) return null;
  const timestampField = fields.find((field) => field.startsWith("t="));
  const signatureField = fields.find((field) => field.startsWith("v1="));
  if (!timestampField || !signatureField) return null;
  const ts = timestampField.slice(2);
  const sig = signatureField.slice(3);
  if (!/^\d{1,16}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(sig)) return null;
  const timestamp = Number(ts);
  if (!Number.isSafeInteger(timestamp)) return null;
  return { ts, sig, timestamp };
}

// Mint an x-naelao-internal-token the same way naelao-router's proxyTo does — for any
// worker-to-worker caller that talks to another worker's service binding DIRECTLY (bypassing
// the router, so proxyTo never runs). Payload format matches verifyInternalToken exactly:
// "internal:<tenantId>:<ts>". Callers set both this header AND x-naelao-tenant-id — the
// middleware verifies the token against whatever tenantId the request claims.
export async function mintInternalToken(
  secret: string,
  tenantId: string
): Promise<string> {
  const ts = Date.now().toString();
  const sig = await signHmac(`internal:${tenantId}:${ts}`, secret);
  return `t=${ts},v1=${sig}`;
}

/** D14-07: verifies a request's internal token. A v2 token must match this exact method, path, identity
 *  and body, so call this before the body is read; a v1 token (tenant and time only) is still accepted
 *  until every sender mints v2. */
export async function verifyInternalRequest(
  request: Request,
  tenantId: string,
  secret: string,
  headerName = "x-naelao-internal-token"
): Promise<boolean> {
  const token = request.headers.get(headerName) ?? undefined;
  if (!tenantId) return false;
  if (!isInternalTokenV2(token)) {
    const accepted = await verifyInternalToken(token, tenantId, secret);
    // An environment that has finished moving to v2 refuses v1 (INTERNAL_TOKEN_V1="reject"; a wrangler var,
    // read from process.env through the nodejs_compat_populate_process_env flag).
    const rejectV1 = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.INTERNAL_TOKEN_V1 === "reject";
    // D14-07: which senders still use v1. Path only, no query, ids replaced, never the token.
    if (accepted) {
      const path = new URL(request.url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|[^/]{24,}/gi, ":id");
      console.log(JSON.stringify({ event: rejectV1 ? "internal_token_v1_rejected" : "internal_token_v1_accepted", method: request.method, path: safePath(path) }));
    }
    return accepted && !rejectV1;
  }
  // A body that was already read cannot be checked, so the request is refused. An unsigned-body token
  // has nothing to check, and its upload is not buffered here.
  const unsigned = hasUnsignedBody(token);
  if (request.bodyUsed && !unsigned) return false;
  const url = new URL(request.url);
  const signed = await verifyInternalTokenV2(
    token,
    {
      tenantId,
      userId: request.headers.get("x-naelao-user-id") ?? "",
      role: request.headers.get("x-naelao-role") ?? "",
      method: request.method,
      path: url.pathname + url.search,
      body: unsigned ? null : await request.clone().arrayBuffer(),
    },
    secret
  );
  return signed && await takeNonce(request, token!);
}

/** D14-07: returns the request carrying a v2 token bound to its own method, path, identity headers and body.
 *  The request needs x-naelao-tenant-id, and must not be changed or forwarded elsewhere after signing. */
/** AgentPort carries its own token and tenant headers; both are signed the same way. */
const TENANT_HEADER_FOR: Record<string, string> = {
  "x-naelao-internal-token": "x-naelao-tenant-id",
  "x-agentport-internal-token": "x-agentport-tenant-id",
};

export async function signInternalRequest(request: Request, secret: string, headerName = "x-naelao-internal-token",
  options: { unsignedBody?: boolean } = {}): Promise<Request> {
  const tenantId = request.headers.get(TENANT_HEADER_FOR[headerName] ?? "x-naelao-tenant-id") ?? "";
  if (!tenantId) throw new Error("internal_request_tenant_required");
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set(headerName, await mintInternalTokenV2(secret, {
    tenantId,
    userId: request.headers.get("x-naelao-user-id") ?? "",
    role: request.headers.get("x-naelao-role") ?? "",
    method: request.method,
    path: url.pathname + url.search,
    body: options.unsignedBody ? null : await request.clone().arrayBuffer(),
  }));
  return new Request(request, { headers });
}

/** D14-07: for a route that passes its caller's headers on. A v2 token is bound to the incoming method
 *  and path, so the outgoing request is signed again. Call only after the incoming token was verified. */
export async function resignForwardedRequest(request: Request, secret: string): Promise<Request> {
  const token = request.headers.get("x-naelao-internal-token") ?? undefined;
  if (!isInternalTokenV2(token)) return request;
  return signInternalRequest(request, secret, "x-naelao-internal-token", { unsignedBody: hasUnsignedBody(token) });
}

/** D14-07: for a sender that builds its headers away from the call. Signs v2 only when the request carries a
 *  v1 token that is valid for its own tenant header; anything else is returned unchanged. */
export async function upgradeInternalRequest(request: Request, secret: string | undefined): Promise<Request> {
  if (!secret) return request;
  let signed = request;
  for (const [headerName, tenantHeader] of Object.entries(TENANT_HEADER_FOR)) {
    const tenantId = signed.headers.get(tenantHeader) ?? "";
    const token = signed.headers.get(headerName) ?? undefined;
    if (!tenantId || !token || isInternalTokenV2(token) || !(await verifyInternalToken(token, tenantId, secret))) continue;
    signed = await signInternalRequest(signed, secret, headerName);
  }
  return signed;
}

/** A binding that signs whatever is sent through it, for callers that hand their headers to another module. */
export function signingFetcher(binding: { fetch(request: any): Promise<any> }, secret: string): { fetch(request: Request): Promise<Response> } {
  return { fetch: async (request: Request) => binding.fetch(await upgradeInternalRequest(request, secret)) };
}

/** The same for a `fetch(url, init)` call: returns init with the signed headers. Stream bodies are left as is. */
export async function upgradeInternalInit<T extends RequestInit>(url: string | URL, init: T, secret: string | undefined): Promise<T> {
  if (init.body instanceof ReadableStream) return init;
  const probe = new Request(url, { method: init.method ?? "GET", ...(init.headers ? { headers: init.headers } : {}), ...(init.body ? { body: init.body } : {}) });
  const signed = await upgradeInternalRequest(probe, secret);
  if (signed === probe) return init;
  // A plain header object keeps its shape and key spelling; only the token values change.
  if (init.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)) {
    const headers = { ...(init.headers as Record<string, string>) };
    for (const key of Object.keys(headers)) if (key.toLowerCase() in TENANT_HEADER_FOR) headers[key] = signed.headers.get(key)!;
    return { ...init, headers };
  }
  return { ...init, headers: signed.headers };
}

// Rejects any request whose x-naelao-internal-token does not verify against its own
// x-naelao-tenant-id header — the defense-in-depth backstop for B1 (workers must not be
// directly reachable with forged identity headers even if a workers_dev misconfiguration or a
// missing route slips through). getSecret reads PLATFORM_SECRET from the worker's own env,
// mirroring jwtAuth's pattern. Skip mounting this on routes with their own independent
// signature scheme (e.g. the credential-plaintext resolution token, external webhooks).
export function requireInternalHmac(
  getSecret: (c: { env: Record<string, string> }) => string
) {
  return createMiddleware(async (c, next) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const secret = getSecret(c as unknown as { env: Record<string, string> });
    const ok = await verifyInternalRequest(c.req.raw, tenantId, secret);
    if (!ok) {
      throw forbidden(
        "Missing or invalid internal token — this endpoint is not directly reachable"
      );
    }
    await next();
  });
}

// §A1.17 Phase M: a Local Tunnel connect token authorizes the Naelao Local Agent (a small
// client running on a builder's own machine) to open the WebSocket tunnel for exactly one
// (spaceId, userId) pair. Deliberately a SEPARATE payload namespace from mintInternalToken
// ("local-tunnel:" vs "internal:") so a stolen inter-worker HMAC token can never be replayed as
// a tunnel-connect token or vice versa, and a much longer freshness window (5 minutes, not 60s)
// since a human has to copy the token into a CLI command rather than it being minted and used
// in the same request like the worker-to-worker token is.
const LOCAL_TUNNEL_TOKEN_TTL_MS = 5 * 60_000;

export async function mintLocalTunnelToken(
  secret: string,
  spaceId: string,
  userId: string
): Promise<string> {
  const ts = Date.now().toString();
  const sig = await signHmac(`local-tunnel:${spaceId}:${userId}:${ts}`, secret);
  return `t=${ts},v1=${sig}`;
}

export async function verifyLocalTunnelToken(
  token: string | undefined,
  spaceId: string,
  userId: string,
  secret: string
): Promise<boolean> {
  const parsed = parseMacToken(token);
  if (
    !parsed ||
    Math.abs(Date.now() - parsed.timestamp) > LOCAL_TUNNEL_TOKEN_TTL_MS
  )
    return false;
  const { ts, sig } = parsed;
  return verifyHmac(`local-tunnel:${spaceId}:${userId}:${ts}`, sig, secret);
}

// JWT verification middleware — expects Authorization: Bearer <token>
export function jwtAuth(
  getSecret: (c: { env: Record<string, string> }) => string
) {
  return createMiddleware(async (c, next) => {
    const authHeader = c.req.header("authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) {
      throw unauthorized("Missing or invalid Authorization header");
    }
    const token = authHeader.slice(7);
    try {
      const secret = getSecret(c as unknown as { env: Record<string, string> });
      const claims = await verifyJwt(token, secret);
      c.set("claims", claims);
      await next();
    } catch (err) {
      if (err instanceof AuthError) {
        throw unauthorized(err.message);
      }
      throw err;
    }
  });
}
