import { currentTraceId, parseTraceparent, traced, traceHandlers } from "@naelao/tracing";
import { Hono, type Context } from "hono";
import { requestId, jwtAuth, errorResponse, unauthorized, mintInternalToken, readDeskSession, readBoundedResponseJson, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { isInactiveBillingRouteAllowed } from "./inactive-billing-access.js";
import { signHmac } from "@naelao/crypto";
import type { NaelaoJwtClaims } from "@naelao/types";
import { loadSavedLanguagePreference } from "./preferred-language";
import { readBoundedRequestBytes } from "./routes/bounded-request-body";
import { listPlatformNotifications, markPlatformNotificationRead } from "./platform-notifications";
import { isErasureLifecycleAccess, isTenantActive } from "./tenant-status";
import { evictProductSessionToken, productSessionCacheKey, resolveProductSessionCached } from "./product-session-cache";
import { stripNaelaoRequestHeaders } from "./naelao-header-strip.js";
import { signWsTicket, WS_TICKET_TTL_SECONDS } from "./ws-ticket";
import { publicApi } from "./routes/public-api";
import { publicStatus } from "./public-status";
import { operatorIncidents } from "./operator-incidents";
import { notifyIncidentSubscribers } from "./incident-notices";
export { RateLimitDO } from "./RateLimitDO";

export interface Env {
  WS_GATEWAY?: Fetcher;
  ENVIRONMENT: string;
  JWT_SECRET: string;
  PLATFORM_SECRET: string;
  /** Spaces (comma separated) where members have bots of their own; see the gate on requests naming a bot. */
  MEMBER_BOT_SPACES?: string;
  CORS_ALLOWLIST?: string;
  /** Apex domain product subdomains hang off, e.g. "naelao.com" → {slug}.naelao.com. Used only
   *  by the dynamic CORS origin resolver (isDynamicOriginAllowed); defaults to "naelao.com". */
  PRODUCT_SUBDOMAIN_APEX?: string;
  /** Platform apex (default "naelao.com"); PRODUCT_SUBDOMAIN_APEX wins when both are set. */
  PLATFORM_APEX?: string;
  SESSION_REVOCATION: KVNamespace;
  CONFIG: KVNamespace;
  NONCE_STORE: KVNamespace;
  QUOTA_CACHE: KVNamespace;
  PLATFORM_DB: D1Database;
  RATE_LIMIT_DO: DurableObjectNamespace;
  SPACES_WORKER: Fetcher;
  KNOWLEDGE_WORKER: Fetcher;
  EVAL_WORKER: Fetcher;
  AGENTS_WORKER: Fetcher;
  AUTH_WORKER: Fetcher;
  CREDENTIALS_WORKER: Fetcher;
  ANALYTICS_WORKER?: Fetcher;
  /** F-2: billing worker — the public Lemon Squeezy webhook ingress proxies here. */
  BILLING_WORKER?: Fetcher;
  /** Project computer and sandbox configuration API. */
  SANDBOXES_WORKER?: Fetcher;
  MARKETPLACE_WORKER?: Fetcher;
  /** Owner/admin portal domain mapping API; public requests still pass through JWT auth. */
  PORTAL_ROUTER?: Fetcher;
}

// G-AX27: Replay attack prevention — max clock skew in seconds
const MAX_TIMESTAMP_SKEW_S = 300;

// ── G-AX27: validate timestamp and track nonce to prevent replay attacks ──────
async function checkReplayPrevention(
  request: Request,
  nonceStore: KVNamespace
): Promise<{ ok: boolean; reason?: string }> {
  const tsHeader = request.headers.get("x-naelao-timestamp");
  if (!tsHeader) return { ok: true }; // header optional for unauthenticated routes

  const ts = Number.parseInt(tsHeader, 10);
  if (Number.isNaN(ts)) return { ok: false, reason: "x-naelao-timestamp must be a unix epoch integer" };

  const nowS = Math.floor(Date.now() / 1000);
  if (Math.abs(nowS - ts) > MAX_TIMESTAMP_SKEW_S) {
    return { ok: false, reason: `Request timestamp is outside ±${MAX_TIMESTAMP_SKEW_S}s window` };
  }

  // Nonce check (best-effort — KV eventual consistency ~60s, but catches most replays)
  const nonceHeader = request.headers.get("x-naelao-nonce");
  if (nonceHeader) {
    const nonceKey = `nonce:${nonceHeader}`;
    const existing = await nonceStore.get(nonceKey);
    if (existing !== null) {
      return { ok: false, reason: "Request nonce has already been used (replay detected)" };
    }
    // Store nonce with TTL slightly longer than the allowed skew window
    await nonceStore.put(nonceKey, "1", { expirationTtl: MAX_TIMESTAMP_SKEW_S + 60 });
  }

  return { ok: true };
}

// G-AD02: In-memory per-user token version cache (5s TTL, 2000-entry LRU cap).
// Map key: userId, value: { version, expiresAt }
// The cap prevents unbounded growth in long-lived isolates with many distinct users — evicts
// the oldest entry (insertion order, Map iteration guarantees) when the limit is reached.
const tokenVersionCache = new Map<string, { version: number; expiresAt: number }>();
const TOKEN_VERSION_CACHE_TTL_MS = 5_000;
const TOKEN_VERSION_CACHE_MAX = 2000;

async function checkTokenVersion(
  db: D1Database,
  userId: string,
  claimedVersion: number
): Promise<boolean> {
  const cached = tokenVersionCache.get(userId);
  let currentVersion: number;

  if (cached && Date.now() < cached.expiresAt) {
    currentVersion = cached.version;
  } else {
    const row = await db
      .prepare("SELECT token_version FROM users WHERE id = ?1")
      .bind(userId)
      .first<{ token_version: number }>();
    currentVersion = row?.token_version ?? 0;
    if (tokenVersionCache.size >= TOKEN_VERSION_CACHE_MAX) {
      // Evict the oldest entry (Map iterates in insertion order).
      const oldest = tokenVersionCache.keys().next().value;
      if (oldest !== undefined) tokenVersionCache.delete(oldest);
    }
    tokenVersionCache.set(userId, { version: currentVersion, expiresAt: Date.now() + TOKEN_VERSION_CACHE_TTL_MS });
  }

  return claimedVersion === currentVersion;
}

// Extend Hono context variables for this worker
declare module "hono" {
  interface ContextVariableMap {
    requestId: string;
    claims: NaelaoJwtClaims;
    // §A1.17 Phase O: an agent (role:"agent") caller's effective approval policy, resolved in
    // the SAME round trip as its nak_... key so the approval-gate middleware below never needs
    // a second call just to find out whether this request needs to be gated.
    agentApproval?: { mode: "always_ask" | "yolo"; autoApproved: string[] };
  }
}

// G-A11: Validate required secrets at startup
function validateEnv(env: Env): void {
  const required = ["JWT_SECRET", "PLATFORM_SECRET"] as const;
  for (const key of required) {
    if (!env[key]) throw new Error(`Missing required secret: ${key}`);
  }
}

const app = new Hono<{ Bindings: Env }>();

// D04.W10: the browser's live channel. Registered before every middleware because none of them may rewrite a
// 101 response. ws-gateway checks the signed ticket and the origin; a socket opened here only receives.
app.get("/v1/realtime", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.json({ error_code: "upgrade_required" }, 426);
  if (!c.env.WS_GATEWAY) return c.json({ error_code: "realtime_unavailable" }, 503);
  const headers = new Headers(c.req.raw.headers);
  for (const name of [...headers.keys()]) if (name.startsWith("x-naelao-")) headers.delete(name);
  headers.set("x-naelao-ws-receive-only", "1");
  return traced(c.env.WS_GATEWAY).fetch(new Request(`http://ws-gateway/ws${new URL(c.req.url).search}`, { headers }));
});

// D13: the browser's voice call socket. The app dials the router; without this route every call got 404. The
// Agents worker admits it only with the short-lived ticket in the query, so no other header is trusted. Registered
// here because no middleware may rewrite a 101 response.
const forwardVoiceSocket = async (c: Context<{ Bindings: Env }>) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.json({ error_code: "upgrade_required" }, 426);
  const headers = new Headers(c.req.raw.headers);
  stripNaelaoRequestHeaders(headers);
  return traced(c.env.AGENTS_WORKER).fetch(new Request(c.req.url, { headers }));
};
app.get("/agents/owner-voice-agent/:name", forwardVoiceSocket);
// Spec Part 31: the speech-to-speech call socket. The Agents worker answers 404 unless VOICE_REALTIME is on.
app.get("/voice-realtime/:name", forwardVoiceSocket);

// D16: the three routes a connected computer calls (@naelao/bridge). It has no user sign-in: a one-use enrollment
// ticket, then proofs signed with the computer's own key, are checked by the Agents and Spaces workers. Registered up
// here because the last one is a WebSocket.
const forwardConnectedComputer = async (c: Context<{ Bindings: Env }>) => {
  const headers = new Headers(c.req.raw.headers);
  stripNaelaoRequestHeaders(headers);
  return traced(c.env.AGENTS_WORKER).fetch(new Request(c.req.url, { method: c.req.method, headers, body: c.req.raw.body, duplex: "half" } as RequestInit));
};
app.post("/tunnel/enroll", forwardConnectedComputer);
app.post("/tunnel/authenticate", forwardConnectedComputer);
app.get("/tunnel/:tenantId/:spaceId/:machineId/connect", forwardConnectedComputer);

// Security audit follow-up: CORS_ALLOWLIST was one static platform-wide env var — fine for the
// two fixed platform frontends (dashboard, portal) but can't scale to arbitrary Space
// custom domains or even the platform's own {slug}.naelao.com subdomains (which were
// never added to it at all — apps/shell, the Product Shell every end user uses, would have been
// CORS-blocked in a real deployment). Resolves dynamically against products.product_slug and
// space_domains.domain, cached in KV (60s TTL — this platform's own stated KV
// eventual-consistency window) so this doesn't cost a D1 round trip on every single request once
// warm. Degrades to the static allowlist only when PLATFORM_DB/CONFIG aren't wired (tests, or a
// deploy that hasn't set them) rather than erroring — CORS denial is already the safe default.
const CORS_CACHE_TTL_S = 60;

function productSubdomainSlug(hostname: string, apex: string): string | null {
  if (!hostname.endsWith(`.${apex}`)) return null;
  const label = hostname.slice(0, -(apex.length + 1));
  // A leaf label only — "acme.shell.naelao.com" must not match as slug "acme.shell".
  if (!label || label.includes(".")) return null;
  return label;
}

async function isDynamicOriginAllowed(env: Env, origin: string): Promise<boolean> {
  if (!env.PLATFORM_DB) return false;
  let hostname: string;
  try {
    hostname = new URL(origin).hostname;
  } catch {
    return false;
  }

  const cacheKey = `cors:origin:${hostname}`;
  if (env.CONFIG) {
    const cached = await env.CONFIG.get(cacheKey).catch(() => null);
    if (cached === "1") return true;
    if (cached === "0") return false;
  }

  let allowed = false;
  const apex = env.PRODUCT_SUBDOMAIN_APEX ?? env.PLATFORM_APEX ?? "naelao.com";
  const slug = productSubdomainSlug(hostname, apex);
  if (slug) {
    const row = await env.PLATFORM_DB.prepare(
      "SELECT id FROM products WHERE product_slug = ? AND status = 'active'"
    ).bind(slug).first<{ id: string }>().catch(() => null);
    allowed = !!row;
  }
  if (!allowed) {
    const row = await env.PLATFORM_DB.prepare(
      "SELECT id FROM space_domains WHERE domain = ? AND status = 'active'"
    ).bind(hostname).first<{ id: string }>().catch(() => null);
    allowed = !!row;
  }

  if (env.CONFIG) {
    await env.CONFIG.put(cacheKey, allowed ? "1" : "0", { expirationTtl: CORS_CACHE_TTL_S }).catch(() => {});
  }
  return allowed;
}

// D12.M8: the website chat is called from customers' own sites, so it must answer before the dashboard's
// CORS allowlist below. The agents worker checks the site against that widget's own list and sets the header.
app.all("/v1/widget/:publicId/*", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body, duplex: "half" } as RequestInit));
});

// F11: cors(["*"]) allowed any origin to drive cross-origin requests carrying a Bearer JWT.
// The static allowlist is env-driven (CORS_ALLOWLIST, comma-separated) because it must be read
// per request from c.env — a static cors(...) factory bakes its list in at module-load time,
// before env is available. Never echo "*" — only an exact allowlisted (or dynamically resolved)
// origin, or nothing.
app.use("*", async (c, next) => {
  const origin = c.req.header("origin") ?? "";
  const allowlist = (c.env.CORS_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = origin && (allowlist.includes(origin) || await isDynamicOriginAllowed(c.env, origin)) ? origin : "";

  if (c.req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": allowed,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Request-Id, X-Naelao-End-User-Id",
        "Access-Control-Max-Age": "86400",
        // F-6: the allowed origin is computed per-request (dynamic allowlist), so a shared cache
        // MUST vary on Origin or it could serve one origin's ACAO header to a different origin.
        "Vary": "Origin",
      },
    });
  }
  await next();
  // Routes that proxy a service-binding fetch() response directly through (proxyTo,
  // proxyBillingWebhook, and every route built on them — i.e. most of this router) return a
  // Response whose headers the Workers runtime treats as immutable once the body has started
  // streaming back to the client. Mutating c.res.headers in place then throws "Can't modify
  // immutable headers", turning every proxied route's own successful response into a generic 500
  // from app.onError — a genuine, previously-undetected bug affecting nearly every route in this
  // file, only surfaced once a real end-to-end call hit the deployed router.
  // `new Response(body, otherResponse)` does NOT reliably give a fresh, mutable Headers instance
  // in workerd (it links back to the same immutable object) — build a genuinely new `Headers()`
  // and copy entries into it explicitly instead of trusting the Response constructor to clone.
  const freshHeaders = new Headers();
  for (const [k, v] of c.res.headers.entries()) freshHeaders.append(k, v);
  // F-6: same reason — the response's ACAO reflects the request Origin, so mark it Vary: Origin.
  freshHeaders.append("Vary", "Origin");
  if (allowed) freshHeaders.set("Access-Control-Allow-Origin", allowed);
  if (allowed) freshHeaders.set("Access-Control-Allow-Credentials", "true");
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers: freshHeaders });
  return;
});
app.use("*", requestId);
// D19.M1.1: one log line per request, carrying the trace id that every downstream call carries. It logs
// the matched route pattern, never the URL: paths and queries can hold tokens.
app.use("*", async (c, next) => {
  const trace_id = currentTraceId();
  const startedAt = Date.now();
  await next();
  console.log(JSON.stringify({
    event: "router_request", trace_id, request_id: c.get("requestId"),
    method: c.req.method, route: c.req.routePath, status: c.res.status, duration_ms: Date.now() - startedAt,
  }));
});
// D21.M1.5 path hygiene: a path that carries a bidi override/isolate control (U+202A–U+202E,
// U+2066–U+2069, U+200E/U+200F, U+061C) or a C0/C1 control character is rejected before auth and
// routing, so it can never be displayed or matched as if it were a different route.
const BIDI_OR_CONTROL_IN_PATH = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
app.use("*", async (c, next) => {
  let decodedPath: string;
  try { decodedPath = decodeURIComponent(new URL(c.req.url).pathname); } catch {
    return c.json({ error_code: "bad_request", message: "Malformed path" }, 400);
  }
  if (BIDI_OR_CONTROL_IN_PATH.test(decodedPath)) {
    return c.json({ error_code: "bad_request", message: "Path contains disallowed control characters" }, 400);
  }
  return next();
});
app.use("*", async (c, next) => { validateEnv(c.env); await next(); });

// ── Health check (unauthenticated) ───────────────────────────────────────────
app.get("/health", (c) =>
  c.json({ status: "ok", env: c.env.ENVIRONMENT, ts: Date.now() })
);

// Every service-binding call made while handling a request carries the router's x-request-id so
// downstream workers log and return the same correlation id (NQA07, spec 6.5). The wrapper is applied
// per request to the Env the handlers see; it only intercepts `fetch` on bindings that expose one.
export function withRequestId<T extends object>(env: T, id: string): T {
  const wrapped = new Map<PropertyKey, unknown>();
  return new Proxy(env, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (!value || typeof value !== "object" || typeof (value as { fetch?: unknown }).fetch !== "function") return value;
      if (wrapped.has(key)) return wrapped.get(key);
      const binding = value as { fetch: (request: Request) => Promise<Response> };
      const proxy = new Proxy(binding, {
        get(inner, innerKey) {
          if (innerKey === "fetch") {
            return (input: RequestInfo | URL, init?: RequestInit) => {
              const request = new Request(input as RequestInfo, init);
              request.headers.set("x-request-id", id);
              // An unparseable client traceparent would give each downstream worker its own trace id.
              if (!parseTraceparent(request.headers.get("traceparent"))) request.headers.delete("traceparent");
              return traced(inner).fetch(request);
            };
          }
          const member = Reflect.get(inner, innerKey, inner) as unknown;
          return typeof member === "function" ? (member as (...a: unknown[]) => unknown).bind(inner) : member;
        },
      });
      wrapped.set(key, proxy);
      return proxy;
    },
  });
}
app.use("*", async (c, next) => { c.env = withRequestId(c.env, c.get("requestId")); await next(); });

// A service-level canary complements the router's own health check. The anonymous summary is bounded
// to aggregate counts, never service names or bodies; the authenticated operator view below names them.
type DependencyReason = "missing_binding" | "http_error" | "wrong_service_or_environment" | "unreachable";
type DependencyResult = { service: string; status: number; latency_ms: number; ok: boolean; reason?: DependencyReason };
async function checkDependencies(env: Env): Promise<DependencyResult[]> {
  const checks = [
    ["auth", env.AUTH_WORKER],
    ["spaces", env.SPACES_WORKER],
    ["knowledge", env.KNOWLEDGE_WORKER],
    ["eval", env.EVAL_WORKER],
    ["agents", env.AGENTS_WORKER],
    ["credentials", env.CREDENTIALS_WORKER],
    ["analytics", env.ANALYTICS_WORKER],
    ["billing", env.BILLING_WORKER],
    ["marketplace", env.MARKETPLACE_WORKER],
    ["portal-router", env.PORTAL_ROUTER],
    ["sandboxes", env.SANDBOXES_WORKER],
  ] as const;
  return Promise.all(checks.map(async ([service, worker]): Promise<DependencyResult> => {
    if (!worker) return { service, status: 0, latency_ms: 0, ok: false, reason: "missing_binding" };
    const startedAt = Date.now();
    try {
      const response = await traced(worker).fetch(new Request("http://internal/health", {
        method: "GET",
        signal: AbortSignal.timeout(2_500),
      }));
      if (!response.ok) return { service, status: response.status, latency_ms: Date.now() - startedAt, ok: false, reason: "http_error" };
      const health = await readBoundedResponseJson<{ status?: unknown; service?: unknown; env?: unknown }>(response, 4_096);
      const ok = health.status === "ok" && health.service === service && health.env === env.ENVIRONMENT;
      return { service, status: response.status, latency_ms: Date.now() - startedAt, ok, ...(ok ? {} : { reason: "wrong_service_or_environment" as const }) };
    } catch {
      return { service, status: 0, latency_ms: Date.now() - startedAt, ok: false, reason: "unreachable" };
    }
  }));
}
app.get("/health/dependencies", async (c) => {
  // Detail is operator-only. A request that presents credentials is delegated to the authenticated
  // team route (which enforces the Naelao team tenant); anonymous callers keep the aggregate summary.
  if (c.req.query("detail") === "1" && (c.req.header("authorization") || c.req.header("cookie"))) {
    return app.fetch(new Request(new URL("/v1/builder/operator/health", c.req.url), { headers: c.req.raw.headers }), c.env);
  }
  const results = await checkDependencies(c.env);
  const ok = results.every((result) => result.ok);
  return c.json({ ok, checked: results.length, failed: results.filter(result => !result.ok).length }, ok ? 200 : 503);
});
// 11.G5: the status page and incident banner read this without signing in.
app.get("/v1/status", async (c) => {
  const status = await publicStatus(c.env.PLATFORM_DB);
  if (!status) return c.json({ error_code: "status_unavailable" }, 503);
  c.header("Cache-Control", "public, max-age=30");
  return c.json(status);
});
for (const path of ["/v1/marketplace", "/v1/marketplace/:id", "/v1/marketplace/:id/reviews"]) app.get(path, async c => {
  if (!c.env.MARKETPLACE_WORKER) return c.json({ error_code: "marketplace_unavailable" }, 503);
  return traced(c.env.MARKETPLACE_WORKER).fetch(new Request(c.req.url, { method: "GET" }));
});
// Public ticket redemption authenticates itself; internal issuance is never proxied here.
app.all("/v1/desk-drop/:action", async c => {
  if (!["redeem", "session", "logout", "challenge", "status"].includes(c.req.param("action"))) return c.json({ error_code: "not_found" }, 404);
  // D15.M5.1: starting a sign-in creates a row, so it gets the tighter limit.
  const limited = c.req.param("action") === "challenge" ? await checkPreAuthRateLimit(c, "desk-challenge", 10) : await checkPreAuthRateLimit(c, "desk-drop", 20);
  if (!limited.allowed) return c.json({ error_code: "rate_limited" }, 429);
  if (c.req.method !== "GET") {
    const origin = c.req.header("origin");
    const ownOrigin = new URL(c.req.url).origin;
    const allowed = origin === ownOrigin || !!origin && ((c.env.CORS_ALLOWLIST ?? "").split(",").map(v => v.trim()).includes(origin) || await isDynamicOriginAllowed(c.env, origin));
    if (!allowed) return c.json({ error_code: "origin_required" }, 403);
  }
  const url = new URL(c.req.url); url.pathname = url.pathname.replace(/^\/v1/, "");
  if (c.req.param("action") === "logout") {
    const deskToken = readDeskSession(c.req.header("cookie"))?.token;
    if (deskToken) await evictProductSessionToken(deskToken);
  }
  let body: Uint8Array | undefined;
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    try { body = await readBoundedRequestBytes(c.req.raw, 64 * 1024); }
    catch { return c.json({ error_code: "payload_too_large" }, 413); }
  }
  return traced(c.env.SPACES_WORKER).fetch(new Request(url, { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, ...(body ? { body } : {}) }));
});

// Launch-readiness audit follow-up: /v1/auth/* had ZERO pre-auth rate limiting at all — login
// (brute-force) and register (account-farming) were both completely unthrottled, and the new
// password-reset routes below are an equally real brute-force/spam target. Same per-route-suffix
// budget pattern as END_USER_ROUTE_LIMITS further down.
const AUTH_ROUTE_LIMITS: Record<string, [routeKey: string, limit: number]> = {
  login: ["builder-login", 10],
  register: ["builder-register", 5],
  "request-password-reset": ["builder-reset-request", 5],
  "reset-password": ["builder-reset-confirm", 10],
  verify: ["builder-token-verify", 30],
  revoke: ["builder-token-revoke", 10],
  // D01.W7: the second sign-in step (/login/2fa); the auth worker also locks the account after 5 wrong codes.
  "2fa": ["builder-2fa", 10],
};

/** A login body is read once here, so the account named in it is always known to the limiter: an
 *  oversized body is refused (null) rather than forwarded unthrottled. No clone: cancelling one side of a
 *  teed stream never settles. */
async function readLoginRequest(request: Request): Promise<{ body: Uint8Array | null; email: string | null } | null> {
  let bytes: Uint8Array;
  try { bytes = await readBoundedRequestBytes(request, 16 * 1024); } catch { return null; }
  let email: string | null = null;
  try {
    const value = (JSON.parse(new TextDecoder().decode(bytes)) as { email?: unknown }).email;
    if (typeof value === "string" && value.trim()) email = value.trim().normalize("NFC").toLowerCase();
  } catch { /* the downstream worker answers a malformed body */ }
  return { body: request.body ? bytes : null, email };
}

async function accountLoginThrottle(env: Env, scope: string, email: string) {
  const key = `account-login:${await signHmac(`${scope}:${email}`, env.PLATFORM_SECRET)}`;
  return env.RATE_LIMIT_DO.get(env.RATE_LIMIT_DO.idFromName(key));
}

async function accountLoginThrottleStatus(stub: DurableObjectStub): Promise<{ blocked: boolean } | null> {
  try {
    const response = await traced(stub).fetch(new Request("https://rate-limit/login/status", { method: "POST" }));
    if (!response.ok) return null;
    const body = await response.json() as { blocked?: unknown };
    return typeof body.blocked === "boolean" ? { blocked: body.blocked } : null;
  } catch { return null; }
}

async function updateAccountLoginThrottle(stub: DurableObjectStub, operation: "failure" | "success"): Promise<boolean> {
  try {
    const response = await traced(stub).fetch(new Request(`https://rate-limit/login/${operation}`, { method: "POST" }));
    return response.ok;
  } catch { return false; }
}

function genericLoginFailure(c: Context, population: "builder" | "product" = "builder"): Response {
  return population === "product"
    ? c.json({ error_code: "bad_request", message: "Incorrect email or password" }, 401)
    : c.json({ error_code: "unauthorized", message: "Invalid email or password" }, 401);
}

// ── Auth routes (forwarded to auth worker) ───────────────────────────────────
app.all("/v1/auth/*", async (c) => {
  const url = new URL(c.req.url);
  // Match on the decoded path the auth worker will route: "/%6Cogin" is its "/login" too.
  const suffix = Object.keys(AUTH_ROUTE_LIMITS).find((s) => c.req.path.endsWith(`/${s}`));
  const authLimits = suffix ? AUTH_ROUTE_LIMITS[suffix] : undefined;
  if (authLimits) {
    const [routeKey, limit] = authLimits;
    const rl = await checkPreAuthRateLimit(c, routeKey, limit);
    if (!rl.allowed) {
      return c.json({ error_code: "rate_limited", message: "Too many requests", retry_after_ms: rl.retryAfterMs }, 429);
    }
  }
  const login = suffix === "login" ? await readLoginRequest(c.req.raw) : undefined;
  if (login === null) return c.json({ error_code: "payload_too_large" }, 413);
  const loginThrottle = login?.email ? await accountLoginThrottle(c.env, "builder", login.email) : null;
  if (loginThrottle) {
    const status = await accountLoginThrottleStatus(loginThrottle);
    if (!status) return c.json({ error_code: "auth_rate_limit_unavailable" }, 503);
    if (status.blocked) return genericLoginFailure(c);
  }
  const downstream = new URL(url.pathname.replace("/v1/auth", ""), "http://auth");
  downstream.search = url.search;
  const response = await traced(c.env.AUTH_WORKER).fetch(
    new Request(downstream.toString(), {
      method: c.req.method,
      // duplex: "half" is required by spec-compliant fetch implementations (Node's undici, used
      // by this repo's own tests) whenever a streaming body is attached — same fix already
      // applied to the session proxy and the end-users proxy.
      headers: c.req.raw.headers,
      body: login ? login.body : c.req.raw.body,
      duplex: "half",
    } as RequestInit)
  );
  if (loginThrottle && response.status === 401) {
    if (!await updateAccountLoginThrottle(loginThrottle, "failure")) return c.json({ error_code: "auth_rate_limit_unavailable" }, 503);
  } else if (loginThrottle && response.ok) {
    if (!await updateAccountLoginThrottle(loginThrottle, "success")) return c.json({ error_code: "auth_rate_limit_unavailable" }, 503);
  }
  return response;
});

// D01.W10: the staging persona seed for Playwright. Absent outside staging; the auth worker checks the seed token.
app.post("/v1/__staging/:action{seed|cleanup}", async (c) => {
  if (c.env.ENVIRONMENT !== "staging") return c.notFound();
  const rl = await checkPreAuthRateLimit(c, "staging-seed", 10);
  if (!rl.allowed) return c.json({ error_code: "rate_limited", message: "Too many requests", retry_after_ms: rl.retryAfterMs }, 429);
  // Builder personas come from the auth worker; a product_id (or a cleanup) also runs the product personas in
  // the spaces worker. Both check the seed token themselves.
  const action = c.req.param("action");
  const text = await c.req.raw.text();
  if (text.length > 4096) return c.json({ error_code: "payload_too_large" }, 413);
  const run = (worker: Fetcher, host: string) => traced(worker).fetch(new Request(`http://${host}/internal/staging/${action}`, {
    method: "POST", headers: c.req.raw.headers, body: text,
  }));
  const builders = await run(c.env.AUTH_WORKER, "auth");
  let body: { product_id?: unknown } = {};
  try { body = JSON.parse(text) as { product_id?: unknown }; } catch { /* the auth worker answers a bad body */ }
  if (!builders.ok || (action === "seed" && typeof body.product_id !== "string")) return builders;
  const product = await run(c.env.SPACES_WORKER, "spaces");
  if (!product.ok) return product;
  const [a, b] = await Promise.all([builders.json(), product.json()]) as Array<{ personas?: unknown[]; removed_personas?: number }>;
  return c.json(action === "seed" ? { ...a, personas: [...(a!.personas ?? []), ...(b!.personas ?? [])] }
    : { ...a, removed_personas: (a!.removed_personas ?? 0) + (b!.removed_personas ?? 0) });
});

// ── Public connector webhook ingress (unauthenticated; HMAC signature is the auth) ──
// External platforms (Whop, Gumroad, …) POST events here — they can't carry a JWT, so this is
// registered BEFORE the authenticated api group. The agents worker verifies the signature.
app.all("/v1/connectors/:platform/webhook/:spaceId", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body })
  );
});

// ── Public "Connect with X" OAuth callback (unauthenticated; the single-use ticket in `state`
// is the auth) ── Whop (and any future oauth-capable connector) redirects the raw BROWSER here
// with no Naelao credential attached at all — same posture as the webhook ingress above, and
// registered the same way (before the authenticated api group).
// A business's own sign-in app returns to an address with the app's id in it, under the same rule.
app.on("ALL", ["/v1/connectors/:platform/oauth/callback", "/v1/connectors/custom-oauth/:connectorId/oauth/callback"], async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body })
  );
});

// Project extension provider callbacks use a short-lived single-use state ticket as their auth.
app.all("/v1/extensions/oauth/slack/callback", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body, duplex: "half" } as RequestInit));
});

// ── Public Composio "click Install" connect callback (unauthenticated; the single-use `ticket`
// query param is the auth) ── same posture/registration as the OAuth callback above — Composio
// redirects the raw browser here with no Naelao credential attached.
app.all("/v1/connectors/:platform/provider-connect/callback", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body })
  );
});

// ── Public multi-channel ingress (unauthenticated; the channel's own signature is the auth) ──
// Slack/Discord/inbound-email providers can't carry a JWT either — same pattern as connectors
// above, registered before the authenticated api group. The agents worker verifies the
// channel-specific signature (HMAC for Slack/email, Ed25519 for Discord) before acting on it.
app.all("/v1/channels/:channel/inbound/:spaceId", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body })
  );
});

// Telegram bots installed for project extensions have their own secret-verified, installation-
// scoped webhook path. It must stay outside the JWT-gated API group like the shared ingress.
// A Naelao bot's own Telegram bot (`/bots/`) is verified the same way, by its secret header.
app.on("ALL", ["/v1/channels/telegram/extensions/:spaceId/:installationId/:connectionId", "/v1/channels/telegram/bots/:spaceId/:botId"], async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body, duplex: "half" } as RequestInit));
});

// Meta sends WhatsApp Cloud API webhooks to one app-level callback, which is authenticated by
// Meta's signature and then routed by the verified phone-number ID to one active installation.
app.all("/v1/channels/whatsapp/extensions", async c => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body, duplex: "half" } as RequestInit));
});

// Scan-to-connect (launchpad/channel-pairing.ts): the same public posture, for Naelao's OWN app on
// each channel. There is no :spaceId here on purpose — a message arriving at the platform bot
// carries only the channel's id for the conversation, and the agents worker resolves the business
// from its pairing table. `pair-callback` is where Slack and Discord send the browser back after
// an install; its single-use `state` token is the auth, exactly like the connector callback.
app.all("/v1/channels/platform-inbound/:channel", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body })
  );
});
// D18.M2.4: the unsubscribe link in an email. No sign-in: the signed token in the link is the authority, checked by spaces.
app.on(["GET", "POST"], "/v1/unsubscribe", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = "/public/unsubscribe";
  return traced(c.env.SPACES_WORKER).fetch(new Request(u.toString(), { redirect: "manual", method: c.req.method }));
});
app.all("/v1/channels/pair-callback/:channel", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.AGENTS_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body })
  );
});

// ── F-2: Public Lemon Squeezy webhook ingress (unauthenticated; the LS HMAC signature is the auth) ──
// Platform subscriptions and FDE marketplace settlement depend
// on this: a buyer pays at Lemon Squeezy → LS POSTs the event here → the billing worker verifies
// the LEMON_SQUEEZY_WEBHOOK_SECRET signature and settles. Without this route the webhook 404'd and
// every purchase silently never fulfilled. Registered BEFORE the JWT-gated api group, same pattern
// as the connector/channel webhooks above. The `/v1` mount prefix is stripped so the billing worker
// sees its own `/webhooks/lemon-squeezy` path.
app.all("/v1/webhooks/lemon-squeezy", async (c) => {
  if (!c.env.BILLING_WORKER) return c.json({ error_code: "billing_unavailable", message: "Billing worker not configured" }, 503);
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.BILLING_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body, duplex: "half" } as RequestInit)
  );
});

// ── Whop platform-plan webhook ingress (unauthenticated; Whop-Signature HMAC is the auth) ──
// Naelao's OWN normal Whop seller company's webhook (builder Growth/Business plans) — a
// Webhook ingress for Naelao's subscription provider. It is separate from generic Whop MCP
// connections users configure inside their Spaces.
app.all("/v1/webhooks/whop-platform-plan", async (c) => {
  if (!c.env.BILLING_WORKER) return c.json({ error_code: "billing_unavailable", message: "Billing worker not configured" }, 503);
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  return traced(c.env.BILLING_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers: c.req.raw.headers, body: c.req.raw.body, duplex: "half" } as RequestInit)
  );
});

// Security audit follow-up: the authenticated `api` group's rate limiter (G-AX12, below) only
// covers routes registered AFTER it — every route in this unauthenticated block runs before
// that middleware exists in the chain, so none of it was ever rate limited. That's the exact
// surface an attacker reaches with no credential at all: unlimited password-guessing against
// end-users/login, and unlimited free-credit-grant signups against end-users/signup (each new
// email mints a fresh ProductUserDO with its own signup allowance — see
// product-end-user-routes.ts). Shards the same way the authenticated limiter does
// (idFromName(bucketKey), keyed on the edge-set cf-connecting-ip since there's no claims.sub
// yet) but fails CLOSED here — an attacker able to make the rate limiter itself unavailable
// must not get an unthrottled credential-guessing or free-credit oracle out of it.
export async function checkPreAuthRateLimit(
  c: { env: Env; req: { header: (name: string) => string | undefined } },
  routeKey: string,
  limit: number
): Promise<{ allowed: boolean; retryAfterMs: number }> {
  if (!c.env.RATE_LIMIT_DO) return { allowed: false, retryAfterMs: 30_000 };
  const ip = c.req.header("cf-connecting-ip");
  // If the edge-set IP header is absent (e.g. misconfigured routing), fall back to a random
  // per-request UUID so the request always passes through without creating a shared "unknown"
  // bucket that would lock out ALL anonymous traffic on limiter error. The IP is not trusted
  // anyway when absent — the caller still has to pass subsequent credential checks.
  const bucketKey = `preauth:${routeKey}:${ip ?? crypto.randomUUID()}`;
  const doId = c.env.RATE_LIMIT_DO.idFromName(bucketKey);
  const stub = c.env.RATE_LIMIT_DO.get(doId);
  try {
    const rl = await traced(stub).fetch("http://do/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: bucketKey, limit }),
    });
    const result = await rl.json<{ allowed: boolean; retry_after_ms: number }>();
    return { allowed: result.allowed, retryAfterMs: result.retry_after_ms };
  } catch {
    // Fail CLOSED for pre-auth surfaces (unlike the authenticated limiter below, which fails
    // open) — this is exactly the credential-guessing / signup-farming oracle a rate limiter
    // outage must not hand an attacker.
    return { allowed: false, retryAfterMs: 30_000 };
  }
}

// ── Three-Tier Platform Model, Phase 6: product end-user signup/login (unauthenticated — a
// visitor has no token at all before this) ── Journey 1B: "End user signs up... via the
// builder's configured auth provider." Registered before the JWT-gated api group, same
// reasoning as /v1/auth/* above.
// Per-route pre-auth rate limit budgets (requests/min per cf-connecting-ip), keyed by URL suffix
// → [bucket name, limit]. Login/signup/reset-request/verification-resend are all farming or
// brute-force targets — deliberately tighter than a generic pre-auth read like by-slug (see
// checkPreAuthRateLimit below for by-slug/manifest).
const END_USER_ROUTE_LIMITS: Record<string, [routeKey: string, limit: number]> = {
  "end-users/login": ["end-user-login", 10],
  "end-users/google/start": ["end-user-google-start", 10],
  "end-users/google/complete": ["end-user-google-complete", 10],
  "end-users/signup": ["end-user-signup", 5],
  "end-users/request-password-reset": ["end-user-reset-request", 5],
  "end-users/reset-password": ["end-user-reset-confirm", 10],
  "end-users/verify-email": ["end-user-verify-email", 10],
  "end-users/resend-verification": ["end-user-resend-verification", 5],
  "end-users/request-whatsapp-login": ["end-user-whatsapp-request", 3],
  "end-users/verify-whatsapp-login": ["end-user-whatsapp-verify", 10],
};

app.all("/v1/spaces/:spaceId/end-users/*", async (c) => {
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  const suffix = Object.keys(END_USER_ROUTE_LIMITS).find((s) => c.req.path.endsWith(`/${s}`));
  const endUserLimits = suffix ? END_USER_ROUTE_LIMITS[suffix] : undefined;
  // A logout through this isolate stops its short-lived session cache from honoring the token at once.
  if (c.req.path.endsWith("/end-users/logout")) {
    const bearer = /^Bearer\s+(nps_\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (bearer) await evictProductSessionToken(bearer);
  }
  if (endUserLimits) {
    const [routeKey, limit] = endUserLimits;
    const rl = await checkPreAuthRateLimit(c, routeKey, limit);
    if (!rl.allowed) {
      return c.json({ error_code: "rate_limited", message: "Too many requests", retry_after_ms: rl.retryAfterMs }, 429);
    }
  }
  const login = suffix === "end-users/login" ? await readLoginRequest(c.req.raw) : undefined;
  if (login === null) return c.json({ error_code: "payload_too_large" }, 413);
  const loginThrottle = login?.email ? await accountLoginThrottle(c.env, `product:${c.req.param("spaceId")}`, login.email) : null;
  if (loginThrottle) {
    const status = await accountLoginThrottleStatus(loginThrottle);
    if (!status) return c.json({ error_code: "auth_rate_limit_unavailable" }, 503);
    if (status.blocked) return genericLoginFailure(c, "product");
  }
  // duplex: "half" is required by spec-compliant fetch implementations (Node's undici, used by
  // this repo's own tests) whenever a streaming body is attached — same fix already applied to
  // the session proxy and forwardToSpaceDO for the same reason (§A1.17 Phase 6).
  const headers = new Headers(c.req.raw.headers);
  const response = await traced(c.env.SPACES_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual", method: c.req.method, headers, body: login ? login.body : c.req.raw.body, duplex: "half" } as RequestInit)
  );
  if (loginThrottle && response.status === 401) {
    if (!await updateAccountLoginThrottle(loginThrottle, "failure")) return c.json({ error_code: "auth_rate_limit_unavailable" }, 503);
  } else if (loginThrottle && response.ok) {
    if (!await updateAccountLoginThrottle(loginThrottle, "success")) return c.json({ error_code: "auth_rate_limit_unavailable" }, 503);
  }
  return response;
});

// Three-Tier Platform Model, Phase A (apps/shell): the shell resolves a product by its
// subdomain-style slug (/p/[slug]) before a visitor has any credential — same reasoning and same
// "strip client-supplied identity headers" precaution as shell/manifest below (the spaces
// worker's handler already returns a fully public-safe projection regardless of caller identity).
app.get("/v1/products/by-slug/:slug", async (c) => {
  const rl = await checkPreAuthRateLimit(c, "by-slug", 60);
  if (!rl.allowed) {
    return c.json({ error_code: "rate_limited", message: "Too many requests", retry_after_ms: rl.retryAfterMs }, 429);
  }
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  const headers = new Headers(c.req.raw.headers);
  stripNaelaoRequestHeaders(headers);
  return traced(c.env.SPACES_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual",
      method: c.req.method,
      headers,
      body: c.req.raw.body,
      duplex: "half",
    } as RequestInit)
  );
});

// Three-Tier Platform Model, Phase 6: the shell's login page needs branding (logo/color/name)
// and auth_provider BEFORE a visitor has any credential at all — registered unauthenticated,
// same reasoning as end-users/* above. The spaces worker's handler already returns a fully
// public-safe projection (no internal manifest fields) regardless of caller identity, so there
// is nothing extra to leak by allowing a bare, tokenless GET here. Since this path is reached
// with NO claims verification at all, strip any client-supplied identity headers first (same B2
// precedent as proxyTo below) — otherwise a caller could set x-naelao-tenant-id themselves and
// have the spaces worker's getCallerIdentity trust it as if it had been verified.
app.get("/v1/spaces/:spaceId/shell/manifest", async (c) => {
  const rl = await checkPreAuthRateLimit(c, "shell-manifest", 60);
  if (!rl.allowed) {
    return c.json({ error_code: "rate_limited", message: "Too many requests", retry_after_ms: rl.retryAfterMs }, 429);
  }
  const u = new URL(c.req.url);
  u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  const headers = new Headers(c.req.raw.headers);
  stripNaelaoRequestHeaders(headers);
  // A product's own manifest is public (its sign-in page needs it). A business Space's is for its members.
  const spaceId = c.req.param("spaceId");
  let access = await businessSpaceAccess(c.env, spaceId, "", "");
  // The credential is the bearer header, or the HttpOnly session cookie when there is no header.
  const desk = c.req.header("authorization") ? null : readDeskSession(c.req.header("cookie"));
  const token = desk?.token ?? /^Bearer\s+(nps_\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
  const endUserId = desk?.userId ?? c.req.header("x-naelao-end-user-id");
  if (access === "denied" && token && endUserId) {
    const admitted = await admitProductEndUserSession(c.env, spaceId, endUserId, token);
    if (admitted.status === "unavailable") return c.json({ error_code: "product_user_status_unavailable" }, 503);
    if (admitted.status === "ok" && !admitted.erasureStarted) access = await businessSpaceAccess(c.env, spaceId, endUserId, admitted.tenantId);
  }
  if (access === "unavailable") return c.json({ error_code: "space_membership_unavailable" }, 503);
  if (access === "denied") return c.json({ error_code: "not_found", message: "Space not found" }, 404);
  return traced(c.env.SPACES_WORKER).fetch(
    new Request(u.toString(), { redirect: "manual",
      method: c.req.method,
      headers,
      body: c.req.raw.body,
      duplex: "half",
    } as RequestInit)
  );
});

// Three-Tier Platform Model, Phase 6: routes a product end user (authenticated against
// ProductUserDO, Phase 2 — no platform tenant, no JWT) is allowed to reach directly, carrying a
// Bearer nps_... session token + x-naelao-end-user-id instead of a platform JWT. Deliberately a
// narrow allowlist, not "any Bearer nps_ token works everywhere" — kb ingestion, credentials,
// member-billing etc. stay JWT-only.
//
// Phase 6's own note here previously rejected /projects, /threads, and /agent-definitions
// outright because each carried a blanket "builder-only, confirmed never end-user-facing"
// comment with no per-caller floor. Phase B (§A1.17) revisits that: the Product Shell's
// Projects/Threads views need list/create/read access to exactly those three, so
// `workers/spaces/src/index.ts` grew a `requireSpaceMembership` gate (business-auth.ts) that
// is additive-only for `product_end_user` — every other role's access is completely unchanged —
// and per-route/per-method: agent-definitions only allows GET for a product_end_user (never a
// write); projects/threads allow GET+POST but NOT the admin-only sub-paths (rules, spend,
// per-project PATCH config) — those stay off this allowlist entirely, so no product_end_user
// request can reach them regardless of what the spaces worker's gate would otherwise allow.
// `/scheduled-jobs` (and its Phase 3 sibling `/scheduled-job-runs`) WAS deliberately excluded
// here for the reason this paragraph used to give — `loadOwnedSpace` alone is tenant-match-only,
// exactly the footgun warned about above (claims.tid is the space's OWNING tenant, so that gate
// would silently accept end-user traffic the moment it's allowlisted). It was given the same
// treatment projects/threads got before being added (see WS-2/the GET route's own comment):
// resolveEndUserSpaceRole on the spaces worker now does the real per-caller authorization.
//
// Authenticated Product-user Space invitations and reviews are identity-routed here; owner/admin
// authority, verified email and all durable invitation rules are enforced by the Spaces Worker.
export const PRODUCT_END_USER_PATH_PATTERNS: RegExp[] = [
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/model$/,
  /^\/spaces\/([^/]+)\/customer-portal$/,
  /^\/spaces\/([^/]+)\/default-language$/,
  /^\/spaces\/([^/]+)\/usage-windows$/,
  // D21.7: owner/admin-only at the Spaces Worker.
  /^\/spaces\/([^/]+)\/incident-alerts$/,
  /^\/spaces\/([^/]+)\/api-keys(?:\/[^/]+(?:\/(?:rotate|usage))?)?$/,
  /^\/spaces\/([^/]+)\/product-users\/me\/(?:deletion|data-exports(?:\/[^/]+\/download)?)$/,
  /^\/spaces\/([^/]+)\/audit-log$/,
  /^\/spaces\/([^/]+)\/imports\/(?:chats|memories)$/,
  /^\/spaces\/([^/]+)\/imports\/memories\/[^/]+\/(?:approve|reject)$/,
  /^\/spaces\/([^/]+)\/first-success$/,
  // The plan's curated model list (and its owning organization's plan) is read-only, key-free
  // data the Space model picker needs for product end users; Agents reads it by the verified tenant.
  /^\/spaces\/([^/]+)\/models\/catalog$/,
  /^\/spaces\/([^/]+)\/runtime-catalog$/,
  // D-027: dictation (mic button) sends the shell's product end-user session. Agents resolves the
  // verified tenant and plan; the STT model is never caller-selected and audio is size-capped.
  /^\/spaces\/([^/]+)\/voice\/(?:stt-models|transcribe)$/,
  // MS-13: Agents enforces Project access on durable task list/detail and on Stop.
  /^\/spaces\/([^/]+)\/durable-tasks(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/task-stop$/,
  // Rehearse (dry run): Agents checks Project owner or Space owner/admin before any model call.
  /^\/spaces\/([^/]+)\/rehearsals$/,
  /^\/spaces\/([^/]+)\/runtime-installations$/,
  // Project detail panels use opaque Product sessions too. Each target Worker rechecks current
  // Project membership or Space admin authority; keep these paths explicit rather than allowing
  // arbitrary project subroutes through product-session authentication.
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/usage$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/main-runtime-profile$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/space-shared-channel-knowledge$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/space-shared-channel-knowledge\/[^/]+\/knowledge-grants$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/learnings$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/learnings\/[^/]+\/(?:approve|reject)$/,
  // These runtime administration reads/writes independently require current Space owner/admin
  // authority in Agents or Spaces; these exact paths must not become a general Project wildcard.
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/(?:main-runtime-private-state|main-runtime-restart-recipes|modal-operations|runtime-budget-reservations|workspace-retention)$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/runtime\/compute-admissions$/,
  /^\/spaces\/([^/]+)\/kb\/projects\/[^/]+\/external-publications$/,
  /^\/spaces\/([^/]+)\/kb\/projects\/[^/]+\/external-publications\/[^/]+\/sources$/,
  // Publish, unpublish and archive (the Knowledge screen's buttons). Knowledge requires Project manage authority.
  /^\/spaces\/([^/]+)\/kb\/projects\/[^/]+\/external-publications\/[^/]+(?:\/archive)?$/,
  // Capability is a read-only Project-admin query; crawl preview/start operations remain outside
  // this allowlist until their explicit outbound-fetch authorization flow is reviewed.
  /^\/spaces\/([^/]+)\/kb\/projects\/[^/]+\/sources\/website\/crawl\/capability$/,
  // The Shell lists the caller's container installations; disabled inventory still requires the
  // Spaces worker's owner/admin or manageable-Project check.
  /^\/spaces\/([^/]+)\/container-installations$/,
  /^\/spaces\/([^/]+)\/sessions(\/|$)/,
  /^\/spaces\/([^/]+)\/shell\/manifest$/,
  /^\/spaces\/([^/]+)\/my-spaces$/,
  /^\/spaces\/([^/]+)\/product-users\/me\/active-space$/,
  /^\/spaces\/([^/]+)\/customer-checkout$/,
  /^\/spaces\/([^/]+)\/customer-extra-usage$/,
  /^\/spaces\/([^/]+)\/customer-billing-status$/,
  // The template cleanup receipt view uses a Product session; Spaces still requires the
  // authenticated user to be a current Space owner/admin before returning any receipts.
  /^\/spaces\/([^/]+)\/workspace-cleanup-status$/,
  // B3: read-only Space usage summary; admin/owner only, enforced by requireSpaceMembership on Spaces.
  /^\/spaces\/([^/]+)\/usage$/,
  /^\/spaces\/([^/]+)\/provisioning\/retry$/,
  /^\/spaces\/([^/]+)\/spaces$/,
  // GET lists members; PATCH /memberships/:endUserId changes one member's role. The Spaces Worker
  // requires a current owner/admin, owner-only owner changes, no self-promotion and a last owner.
  /^\/spaces\/([^/]+)\/memberships(?:\/[^/]+)?$/,
  // D02.W3: suspend one member; owner/admin and last-owner guards run at the Spaces Worker.
  /^\/spaces\/([^/]+)\/memberships\/[^/]+\/suspend$/,
  // D02.W2: a member leaves a Space; the Spaces Worker keeps the last owner and owned bots.
  /^\/spaces\/([^/]+)\/leave$/,
  // D02.W8: offer, accept and cancel a Space ownership transfer; the Spaces Worker requires the
  // current owner to offer and only the named offeree to accept.
  /^\/spaces\/([^/]+)\/ownership-transfers(?:\/[^/]+\/(?:accept|cancel))?$/,
  // D15-03: owner/admin-only list of a public page's submissions (JSON or CSV) at the Spaces Worker.
  /^\/spaces\/([^/]+)\/apps\/[^/]+\/public-submissions$/,
  // Per-Space chat-history retention; owner/admin only at the Spaces Worker.
  /^\/spaces\/([^/]+)\/chat-retention$/,
  // Authenticated Product users may redeem a copy-only owner invitation. The Spaces Worker
  // binds it to the matching verified Product email and rechecks the inviter's live role.
  /^\/spaces\/([^/]+)\/member-invitations(?:\/[^/]+(?:\/redeem)?)?$/,
  // Product-member role review is owner/admin-only at the Spaces Worker and records a
  // proposal-only assignment against the installed signed template; no resource grant follows.
  /^\/spaces\/([^/]+)\/member-role-reviews(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/business-role-options$/,
  // Product members can read only their own signed, non-granting onboarding role summary.
  /^\/spaces\/([^/]+)\/my-business-roles$/,
  /^\/spaces\/([^/]+)\/sub-spaces(?:\/[^/]+(?:\/(?:projects|members)(?:\/[^/]+)?|\/blackboard(?:\/broadcast)?)?)?$/,
  // The Spaces Worker applies current subspace manager/member checks to route configuration,
  // board reads and writes. Product-session identity alone never activates a sibling route.
  /^\/spaces\/([^/]+)\/subspace-blackboard\/routes(?:\/[^/]+\/revoke)?$/,
  /^\/spaces\/([^/]+)\/subspace-blackboard\/resource$/,
  /^\/spaces\/([^/]+)\/subspace-route-proposals(?:\/decide)?$/,
  /^\/spaces\/([^/]+)\/preferences$/,
  // D10 worker preferences. Product session identity only; the Spaces worker authorizes: any member
  // for the caller's own user preferences, Space owner/admin (or a Project owner for one Project
  // override) for limits, Space owner/admin for the audit trail.
  /^\/spaces\/([^/]+)\/worker-preference-limits$/,
  /^\/spaces\/([^/]+)\/worker-user-preferences$/,
  /^\/spaces\/([^/]+)\/worker-preference-audit$/,
  // The Spaces worker resolves current membership for registry reads and owner/admin for writes;
  // each published fact is disclosed to every active member and remains advisory only.
  /^\/spaces\/([^/]+)\/coordination-registry(?:\/(?:preview|[^/]+)|\/v2(?:\/(?:preview|[^/]+))?)?$/,
  // Product identity resolution is required for coordination proposal requests; Spaces rechecks
  // the actual owner/admin or project-member permission on each operation.
  /^\/spaces\/([^/]+)\/coordination-proposals(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/coordination-proposals(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/template-listings\/([^/]+)\/fork$/,
  /^\/spaces\/([^/]+)\/kb\/(documents|search)(\/|$)/,
  // The profile and export both resolve only the ProductUserDO identity verified from this
  // product session. Keep the suffix exact so unrelated account operations do not inherit the
  // self-service identity path.
  /^\/spaces\/([^/]+)\/product-users\/me(?:\/(?:export|inbox))?$/,
  // User MicroApp archive recovery accepts only these explicit preview/apply actions; the
  // Spaces Worker binds both to the exact product-user claim and active signed installation.
  /^\/spaces\/([^/]+)\/product-users\/me\/micro-app-archives\/(?:preview|restore)$/,
  // Product users can discover, explicitly activate, and run only their own signed user-scoped
  // MicroApps. The Spaces worker rechecks Space membership, the owner-approved Space install,
  // exact user installation, current release, and publisher key on every operation.
  /^\/spaces\/([^/]+)\/product-users\/me\/micro-apps$/,
  /^\/spaces\/([^/]+)\/product-users\/me\/micro-apps\/(?:[A-Za-z0-9._:-]|%[0-9A-Fa-f]{2}){1,768}\/[a-z][a-z0-9_-]{1,63}\/(?:activate|uninstall|app|api\/(?:data|storage)|mcp)$/,
  /^\/spaces\/([^/]+)\/me\/export$/,
  /^\/spaces\/([^/]+)\/me\/data$/,
  // Canonical public bot collection and detail aliases; the Spaces handlers retain the same
  // owner/Space authorization as their deprecated project routes. Keep the match exact so a
  // Product session cannot reach arbitrary bot subresources through this alias.
  /^\/spaces\/([^/]+)\/bots(?:\/[^/]+)?$/,
  // Product sessions may set a bot avatar; the Spaces route requires active Space membership
  // and SpaceDO rechecks the current bot owner or Space owner/admin on every write.
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/avatar$/,
  // Product sessions may read only a bot's workspace file listing and individual files. The
  // Spaces handlers retain membership and workspace-policy checks; migration/repair/write paths
  // are intentionally not part of this alias.
  /^\/spaces\/([^/]+)\/bots\/[^/]+\/workspace\/files$/,
  /^\/spaces\/([^/]+)\/bots\/[^/]+\/workspace\/files\/[^/]+(?:\/[^/]+)*$/,
  /^\/spaces\/([^/]+)\/bots\/[^/]+\/chats$/,
  /^\/spaces\/([^/]+)\/bots\/[^/]+\/chats\/[^/]+$/,
  /^\/spaces\/([^/]+)\/projects(\/[^/]+)?$/,
  // The Shell ensures the Space bot project on load; Spaces requires current Space membership.
  /^\/spaces\/([^/]+)\/space-bot$/,
  // D03.M2.5: deleted bots a person can restore; Spaces limits it to the bot's owner and Space owners/admins.
  /^\/spaces\/([^/]+)\/deleted-bots(?:\/[^/]+\/restore)?$/,
  // D04.W10: a ticket for the receive-only live channel; the route checks Space membership itself.
  /^\/spaces\/([^/]+)\/ws-ticket$/,
  // Part 24: shared Projects. Spaces requires current Space membership and takes the owner from the caller.
  /^\/spaces\/([^/]+)\/group-conversion-preview$/,
  /^\/spaces\/([^/]+)\/group-conversion$/,
  // P24.07: a bot's reply. Agents asks Spaces whether this member may, before anything is read or charged.
  /^\/spaces\/([^/]+)\/shared-projects\/[^/]+\/reply(?:\/stop)?$/,
  /^\/spaces\/([^/]+)\/shared-projects(?:\/[^/]+\/(?:members|invitations|lead|funding|archive|restore|deletion|apps(?:\/[^/]+\/(?:connect|remove))?|tasks(?:\/[^/]+\/(?:done|reopen))?|files(?:\/.+)?|schedules(?:\/[^/]+\/(?:pause|resume|delete))?|memberships\/[^/]+\/(?:accept|decline|remove|preset|offer-ownership|accept-ownership)))?$/,
  // The Project Bot review card panel is member-visible; Spaces rechecks current Space membership
  // before reading the SpaceDO cards, and the card list is scoped to the requested project.
  /^\/spaces\/([^/]+)\/pull-request-cards$/,
  // Phase T (§A1.17): project collaboration — real per-project membership + the exclusive-mode
// thread lock. Additionally gated by the Spaces worker's project membership check; the pattern
// deliberately excludes admin-only routes and does not match project spend/config operations.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/members(\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/mention-policy$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/sub-spaces(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/activate-thread$/,
  // F-39: read-only workspace file viewer — a project member browses/views the artifacts their
  // agent wrote to R2. Identity here, real per-project ACL (requireSpaceMembership) on the
  // spaces worker. Read-only GET only; the write side is the agent's, never end-user-reachable.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/workspace\/files(\/.*)?$/,
  // D15-10 file history (member), restoring one file and moving a project to the unified workspace
  // (admin), all enforced on the spaces worker.
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/workspace\/(?:history(?:\/restore)?|migrate|cutover)$/,
  // Visual workflow plan drafts are owner/admin writes; Spaces validates and compiles them.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/workflows\/plan$/,
  // Signed project-extension install/rollback/release management. These patterns only establish
  // the product session identity; the Spaces/Agents handlers still enforce project membership,
  // owner/admin policy, publisher trust, and exact installation scope.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions$/,
  // A bot's extension draft (owner/admin) and an extension screen's own table calls (member); Spaces checks both.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extension-drafts(\/[a-f0-9]{32}(\/install)?|\/built-in\/[a-z][a-z0-9-]*)?$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions\/[^/]+\/canvases\/[^/]+\/gadgets\/[^/]+\/records$/,
  // What an extension may send or change, and its daily allowance; Spaces requires an owner or admin.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions\/[^/]+\/changes$/,
  // Publishing and taking down an extension's public forms; Spaces requires an owner or admin.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions\/[^/]+\/forms(\/[a-z][a-z0-9_-]*\/[a-z][a-z0-9_-]*)?$/,
  // A members' site and the switch between two add-ons; Spaces requires an owner or admin.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions\/[^/]+\/(?:site(?:\/(?:preview|payments|members\/(?:add|remove)))?|sharing)$/,
  // Canvas leases use the active Product session for identity; Spaces enforces Space membership
  // and then verifies access to the exact project before forwarding the lease.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/document-nodes\/([^/]+)\/lease$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extension-installations\/([^/]+)\/lifecycle$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extension-installations\/((?:[A-Za-z0-9._:-]|%[0-9A-Fa-f]{2})+)\/settings$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extension-installations\/([^/]+)\/agent-maintenance-grants$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extension-installations\/((?:[A-Za-z0-9._:-]|%[0-9A-Fa-f]{2})+)\/resource-grants$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions\/([^/]+)\/releases$/,
  /^\/spaces\/([^/]+)\/extension-releases\/rollback$/,
  /^\/spaces\/([^/]+)\/extension-publishers(\/[^/]+)?$/,
  // Composed provider connections are installation scoped and re-authorized by Agents.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extensions\/([^/]+)\/connections\/([^/]+)(?:\/(?:oauth\/slack\/start|telegram\/connect|whatsapp\/connect|routes(?:\/available)?))?$/,
  // A project bot's own Telegram bot; Agents checks owner/admin and project access.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/telegram(\/(?:connect|link))?$/,
  // Extension channel installation and operations queue; the downstream worker owns role checks.
  /^\/spaces\/([^/]+)\/channel-extensions$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/channel-extensions$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/channel-extensions\/([^/]+)(?:\/(?:session-state|inbox(?:\/(?:sla|notes|assign|takeover|delete-conversation|reply|export))?))?$/,
  // Owners/admins can review and retry exact provider cleanup receipts after channel removal;
  // the Spaces worker enforces both Space-admin and project-management authorization.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/extension-provider-revocations$/,
  /^\/spaces\/([^/]+)\/assistant\/channel-extensions$/,
  /^\/spaces\/([^/]+)\/threads(\/[^/]+)?$/,
  // Group membership and invitation operations are Space-member routes; Spaces derives the
  // acting owner identity from verified claims and separately enforces bot ownership.
  /^\/spaces\/([^/]+)\/group-bots$/,
  /^\/spaces\/([^/]+)\/groups$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/members$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/extensions$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/extensions\/([^/]+)\/install$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/leaderboard$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/invites$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/board(?:\/([^/]+)\/(?:claim|submit|review|vote))?$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/files\/publish$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/files\/publish-candidates$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/members\/([^/]+)$/,
  /^\/spaces\/([^/]+)\/group-memberships$/,
  /^\/spaces\/([^/]+)\/bot-sharing-migration\/preview$/,
  /^\/spaces\/([^/]+)\/bot-sharing-migration\/convert$/,
  /^\/spaces\/([^/]+)\/bot-sharing-migration\/retire$/,
  /^\/spaces\/([^/]+)\/groups\/([^/]+)\/leave$/,
  /^\/spaces\/([^/]+)\/group-invitations$/,
  /^\/spaces\/([^/]+)\/group-invitations\/([^/]+)\/(?:accept|decline)$/,
  /^\/spaces\/([^/]+)\/bot-ownership-transfers$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/ownership-transfers$/,
  /^\/spaces\/([^/]+)\/bot-ownership-transfers\/([^/]+)\/(?:accept|decline|cancel)$/,
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/bot-pause$/,
  /^\/spaces\/([^/]+)\/agent-definitions(\/|$)/,
  /^\/spaces\/([^/]+)\/presence$/,
  /^\/spaces\/([^/]+)\/assistant-communications$/,
  /^\/spaces\/([^/]+)\/assistant-channels$/,
  /^\/spaces\/([^/]+)\/assistant-voice$/,
  // Only this exact member-readable template setup path is available to product sessions;
  // owner/admin writes and installation/capability checks remain in the Spaces host.
  /^\/spaces\/([^/]+)\/apps\/([^/]+)\/api\/template-setup$/,
  // Shared extension data, storage, settings, assistant voice and read-only MCP calls are
  // Product Shell flows. Spaces checks active Space membership and installation/runtime state;
  // settings/voice PATCH and MCP writes retain their stricter owner/admin checks there.
  /^\/spaces\/([^/]+)\/apps\/([^/]+)\/api\/data$/,
  /^\/spaces\/([^/]+)\/apps\/([^/]+)\/api\/storage$/,
  /^\/spaces\/([^/]+)\/apps\/([^/]+)\/api\/settings$/,
  /^\/spaces\/([^/]+)\/apps\/([^/]+)\/api\/assistant-voice$/,
  /^\/spaces\/([^/]+)\/apps\/([^/]+)\/mcp$/,
  /^\/spaces\/([^/]+)\/website-connections$/,
  /^\/spaces\/([^/]+)\/website-browser$/,
  /^\/spaces\/([^/]+)\/blueprints\/([^/]+)\/activate$/,
  /^\/spaces\/([^/]+)\/blueprints\/([^/]+)\/activation-preview$/,
  /^\/spaces\/([^/]+)\/blueprints\/([^/]+)\/setup-draft$/,
  // MS-47: template resource proposals (list and approve/skip). The Spaces worker answers 404 for anyone who is not an owner or
  // admin and while TEMPLATE_RESOURCE_REQUIREMENTS_ENABLED is off, so the exact path is the only thing opened here.
  /^\/spaces\/([^/]+)\/template-resource-proposals$/,
  /^\/spaces\/([^/]+)\/blueprints\/([^/]+)\/setup-update-(?:preview|apply)$/,
  /^\/spaces\/([^/]+)\/blueprints\/installations$/,
  /^\/spaces\/([^/]+)\/shared-extension-installations\/([^/]+)(?:\/(?:filesystem-grants|lifecycle|releases|update-review|update))?$/,
  // Installing, importing and reading settings history. The Spaces Worker requires Space owner or admin on each
  // (the Project history requires read access to that Project), so only the product session is resolved here.
  /^\/spaces\/([^/]+)\/shared-extensions\/[^/]+\/(?:install|install-review)$/,
  /^\/spaces\/([^/]+)\/shared-extension-imports(?:\/review)?$/,
  // Part 33 P33.02: a partner submits a release; a customer admin reads the catalog and imports. Spaces requires a Space admin.
  /^\/spaces\/([^/]+)\/partner-releases$/,
  /^\/spaces\/([^/]+)\/partner-(?:clients|links)(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/partner-clients\/[^/]+\/limit$/,
  // 33.15: add a Project from a pattern a template brought (a client's Project). Spaces requires Space membership.
  /^\/spaces\/([^/]+)\/project-templates\/[^/]+\/stamp$/,
  /^\/spaces\/([^/]+)\/partner-account(?:\/leave)?$/,
  /^\/spaces\/([^/]+)\/partner-catalog(?:\/[^/]+\/import)?$/,
  // Publishing a Space as a template; Spaces requires Space owner or admin on each.
  /^\/spaces\/([^/]+)\/export-template(?:\/[^/]+)?$/,
  /^\/spaces\/([^/]+)\/export-template-artifact\/[^/]+$/,
  /^\/spaces\/([^/]+)\/extension-installations\/[^/]+\/settings-audit$/,
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/extension-installations\/[^/]+\/settings-audit$/,
  // These two extension directory reads are used in the product extensions page; Spaces checks
  // current Space membership before returning the Space-scoped list or catalog.
  /^\/spaces\/([^/]+)\/shared-extension-apps$/,
  // Owner/admin-only reads the Product Shell makes for the org owner, who signs in as a product_end_user.
  // The router only resolves the product session; the Spaces Worker's requireSpaceMembership({ admin })
  // plus canExportBlueprint/resolveEndUserSpaceRole reject every other role and Space (exact paths only).
  /^\/spaces\/([^/]+)\/shared-extension-update-receipts$/,
  /^\/spaces\/([^/]+)\/data-ops$/,
  /^\/spaces\/([^/]+)\/shared-extension-catalog$/,
  // Step 18: the public-within-the-product business directory (all active businesses under this
  // product; safe projection only + an is_mine flag). Identity here (which product's session to
  // verify), authorization there (the route computes is_mine from the caller's own memberships and
  // never leaks owner identity/revenue). A single dynamic leaf segment, not the corrupting shape.
  // Discover's "what other businesses are doing" showcase — cross-tenant AGGREGATE COUNTS only
  // (see the route's own header on the spaces worker). No requireSpaceMembership needed: the
  // productSpaceId in the path only identifies which product's session to verify, the query
  // itself carries no tenant filter to authorize against.
  // Live Market Radar is product-scoped for session verification; the spaces worker creates the
  // launched venture as a child of this product and applies the same authenticated identity.
  // Phase E (§A1.17): pricing display + checkout initiation. All three are additionally gated by
  // Storefront pricing, business subscriptions, revenue, orders, and personal billing routes
  // were retired with Launchpad's business-commerce surface. Naelao plan billing and FDE
  // marketplace settlement use their dedicated platform endpoints.
  /^\/spaces\/([^/]+)\/agent-analytics$/,
  // Phase S (§A1.17): a business member granting the assistant access to their OWN machine —
  // additionally gated by requireSpaceMembership on the spaces worker exactly like the
  // pricing/products routes above (identity here, authorization there).
  /^\/spaces\/([^/]+)\/local-grants(\/|$)/,
  /^\/spaces\/([^/]+)\/local-tunnel\/connect-token$/,
  // D16.M11: the computers a person has connected. The Spaces worker lets members read and admins change them.
  /^\/spaces\/([^/]+)\/tunnels$/,
  /^\/spaces\/([^/]+)\/tunnels\/enrollment$/,
  /^\/spaces\/([^/]+)\/tunnels\/[^/]+\/[^/]+$/,
  // The Project's cloud desktop; the agents worker checks the Project role.
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/desktop$/,
  // Per-business connector connect (BYO Whop account — no Naelao Platforms invite needed):
  // additionally gated by requireSpaceMembership on the spaces worker exactly like the
  // routes above (status is member-level read, connect is admin-level write).
  /^\/spaces\/([^/]+)\/connectors\/status$/,
  /^\/spaces\/([^/]+)\/connectors\/share$/,
  /^\/spaces\/([^/]+)\/connectors\/accounts\/(rename|disconnect)$/,
  /^\/spaces\/([^/]+)\/connectors\/connect$/,
  /^\/spaces\/([^/]+)\/connectors\/oauth-start$/,
  // A business's own sign-in app: Spaces admits only an owner or admin to both.
  /^\/spaces\/([^/]+)\/connectors\/custom-oauth-(start|redirect)$/,
  // The full provider directory (every Composio toolkit + Pipedream app, not just the curated
  // dozen) — a member-level read; connecting one is still admin-gated by provider-connect-start
  // below, same identity-here-authorization-there split.
  /^\/spaces\/([^/]+)\/connectors\/directory$/,
  // Per-bot app permissions for the Connected apps grid: member GET, owner/admin (or the personal
  // account's owner) PUT, re-authorized by the spaces worker's own route.
  /^\/spaces\/([^/]+)\/connectors\/app-grants$/,
  // Composio "click Install" hosted-connect flow (G-1/G-3 growth layer): same admin-level write
  // gate as connect/oauth-start above (requireSpaceMembership on the spaces worker).
  /^\/spaces\/([^/]+)\/connectors\/provider-connect-start$/,
  /^\/spaces\/([^/]+)\/connector-aliases(\/[^/]+)?$/,
  // Step 28: business-wide BYOK LLM keys and catalog activation. Credential mutations and model
  // activation are re-authorized by their destination worker; key material stays in the vault.
  /^\/spaces\/([^/]+)\/llm-byok(?:\/.*)?$/,
  // Naelao Agent Templates: browsing is member-level, instantiating a real agent from one is
  // admin-level — both enforced by requireSpaceMembership on the spaces worker.
  /^\/spaces\/([^/]+)\/agent-templates$/,
  // AVOS plan step 5 — the capability-firewall archetype presets a custom agent can opt into;
  // read-only, member-level, same enforcement split as agent-templates above.
  // H3: the skills directory of a Space the caller belongs to; the Spaces worker checks membership
  // (requireSpaceMembership) before forwarding to the agents worker.
  /^\/spaces\/([^/]+)\/skills\/directory$/,
  /^\/spaces\/([^/]+)\/archetypes$/,
  // WS-2 (Space Assistant surface): the Status/Crons panels — additionally gated by
  // resolveEndUserSpaceRole on the spaces worker exactly like the routes above. PATCH is now
  // reachable too (a business-admin end user genuinely IS the owner of their own business, see
  // that route's own comment) — requireSpaceMembership's admin floor does the real gating.
  /^\/spaces\/([^/]+)\/assistant-policy$/,
  // D14.M1.4 spending and messaging limits: member read, admin tighten, owner loosen (enforced on the spaces worker).
  /^\/spaces\/([^/]+)\/action-limits$/,
  // Which model this business's assistant/agents run on — admin-gated by requireSpaceMembership
  // on the spaces worker, same identity-here-authorization-there split as every route above.
  /^\/spaces\/([^/]+)\/model-config$/,
  // Plan classes: member-level read of the Space's plan, admin-level quote/change and plan-limited settings
  // (requireSpaceMembership on the spaces worker).
  /^\/spaces\/([^/]+)\/plan(?:\/(?:quote|change|alerts))?$/,
  /^\/spaces\/([^/]+)\/product-config$/,
  // Phase 3 item 27/28: a self-serve Crons editing UI needs write access too, not just the list
  // — the trailing `(\/[^/]+)?` also allows the single-job PATCH/DELETE path (`:jobId`), gated
  // by requireSpaceMembership's admin floor on the spaces worker exactly like model-config
  // above (identity here, authorization there). This is a single dynamic LEAF segment (no static
  // suffix after it), the same safe shape as /projects(\/[^/]+)? a few entries up — not the
  // dynamic-then-static-suffix shape that has repeatedly corrupted this codebase's Hono route
  // tables (that risk lives in the spaces worker's own route table, not this plain regex list).
  /^\/spaces\/([^/]+)\/scheduled-jobs(\/[^/]+)?$/,
  // D09.8.6: Project-scoped schedules with revisions. Creating or editing needs the bot owner or a
  // Space admin, checked on the spaces worker against the Project (identity here, authorization there).
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/schedules(?:\/[^/]+(?:\/revisions(?:\/[^/]+\/(?:approve|reject))?)?)?$/,
  // D20.M2.1: webhooks for the Space's events; owner/admin only, checked on the spaces worker.
  /^\/spaces\/([^/]+)\/event-subscriptions(?:\/[^/]+(?:\/rotate)?)?$/,
  // Phase 3 item 27/28: recent-fires history for a scheduled job — same auth floor as
  // scheduled-jobs itself (resolveEndUserSpaceRole on the spaces worker).
  /^\/spaces\/([^/]+)\/scheduled-job-runs$/,
  // A schedule's note between runs; the spaces worker allows only whoever made the schedule.
  /^\/spaces\/([^/]+)\/scheduled-job-note$/,
  // Discover → Workflows: the published workflow template catalogue with this Space's app
  // readiness and credit figures; member-level read (requireSpaceMembership on the spaces worker).
  // Adding one goes through scheduled-jobs above with workflow_template_id.
  /^\/spaces\/([^/]+)\/workflow-templates$/,
  // Run from here: start one scheduled job now. The Spaces worker allows only a Space owner/admin
  // or the job's creator, and Agents reuses the scheduled dispatch path.
  /^\/spaces\/([^/]+)\/scheduled-job-manual-runs$/,
  // The Memory/Channels/Sub-agents/Files panels — additionally gated by
// requireEndUserSpaceMembership on the agents worker (same floor, different worker since
  // these routes live there).
  /^\/spaces\/([^/]+)\/assistant\/(memory|channels|channel-capabilities|sub-agents|files|capabilities|night-learning)$/,
  // The same panels' per-item routes. These were unreachable because the pattern above is anchored
  // with `$`: the Files panel could LIST files but opening one 401'd, and the Artifacts panel was
  // never reachable at all. `files` takes an arbitrary nested path; `artifacts` takes an id (and
  // its own list route, which the pattern above never covered). Authorization is unchanged and
// still enforced on the agents worker by requireEndUserSpaceMembership — identity here,
  // authorization there, exactly like the routes above.
  // Forgetting or correcting one memory. Without this the Forget button was refused for signed-in product users.
  /^\/spaces\/([^/]+)\/assistant\/memory\/[^/]+\/[^/]+$/,
  /^\/spaces\/([^/]+)\/assistant\/files\/.+$/,
  // Skills as SKILL.md files; owners and admins only, checked on the agents worker.
  /^\/spaces\/([^/]+)\/assistant\/skills\/(import|[^/]+\/(export|edit))$/,
  // Part 35: a bot's instructions and notes; the agents worker asks the spaces worker who may.
  /^\/spaces\/([^/]+)\/projects\/[^/]+\/assistant\/bot-files(?:\/(notes|groups|instructions(?:-(?:owner|admin|member|viewer|guest))?))?$/,
  /^\/spaces\/([^/]+)\/assistant\/artifacts(\/[^/]+)?$/,
  // Planner/worker review previews and checked resolutions keep the project-scoped authorization
  // checks in Agents while resolving the caller through the product session.
  /^\/spaces\/([^/]+)\/assistant\/sub-agents\/[^/]+\/(stop|steer|workspace-conflicts\/(preview|resolve))$/,
  // Web preview: whether the project's computer runs an app, and a short link to it. Agents checks access.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/app-preview$/,
  // Project Journal reviews use current Project/Space authority in Agents and exact journal revisions.
  /^\/spaces\/([^/]+)\/projects\/([^/]+)\/assistant\/project-journal\/decisions(?:\/[A-Za-z0-9._:%-]+\/review)?$/,
  // Notifications inbox — end-user-facing (a business admin reading their own business's
  // notifications), additionally gated by requireSpaceMembership on the spaces worker exactly
  // like the routes above (identity here, authorization there).
  /^\/spaces\/([^/]+)\/notifications$/,
  /^\/spaces\/([^/]+)\/push-notifications$/,
  // The caller's own notification preferences (alerts, quiet hours, digest); membership-gated on spaces.
  /^\/spaces\/([^/]+)\/notification-preferences$/,
  // Per-kind channel choices: the caller's own, and the Space defaults (admin PUT on spaces).
  /^\/spaces\/([^/]+)\/notification-(kinds|defaults)$/,
  // A single project agent's own approval-policy override — same identity-here-authorization-
  // there split as assistant-policy above (requireSpaceMembership: member GET / admin PATCH
  // on the spaces worker). Previously builder-JWT-only; a business admin had no reachable way to
  // configure a project agent's own approvals at all.
  /^\/spaces\/([^/]+)\/agents\/[^/]+\/policy$/,
  // Project Bots page: advisory portfolio review signals (member GET) and owner/admin decisions
  // (admin POST). Both are gated by requireSpaceMembership on the spaces worker, which resolves
  // the end user's real Space role — identity here, authorization there.
  /^\/spaces\/([^/]+)\/project-steward\/reviews(?:\/decision)?$/,
];

/** Resolve productId from the path if it matches an end-user-reachable route pattern. Strips the
 *  /v1 mount prefix first — c.req.path inside the `api` sub-app still carries it (same reason
 *  proxyTo strips it before forwarding downstream; see its comment above). */
export function matchProductEndUserPath(path: string): string | null {
  const stripped = path.replace(/^\/v1(?=\/|$)/, "") || "/";
  for (const pattern of PRODUCT_END_USER_PATH_PATTERNS) {
    const m = pattern.exec(stripped);
    if (m) return m[1] ?? null;
  }
  return null;
}

/** Verify a Bearer nps_... product session token against the space's ProductUserDO via the
 *  spaces worker's internal endpoint, returning router-shaped claims on success. The chicken-
 *  and-egg here (we don't know the owning tenantId until AFTER verifying) is why this is gated
 *  by a direct platform-secret header, not requireInternalHmac — same precedent as
 *  /internal/space-types/seed. */
async function resolveProductEndUserProductId(env: Env, productId: string): Promise<string | null> {
  // The product and Space lookups are independent reads of the same id: issue them together (each D1
  // round trip is ~250 ms in production) and keep the original precedence — a direct active product
  // wins, otherwise the Space's own product link decides.
  const [direct, requested] = await Promise.all([
    env.PLATFORM_DB.prepare("SELECT id FROM products WHERE id = ? AND status = 'active'")
      .bind(productId).first<{ id: string }>(),
    env.PLATFORM_DB.prepare("SELECT tenant_id, product_id FROM spaces WHERE id = ? AND status != 'deleted'")
      .bind(productId).first<{ tenant_id: string; product_id: string | null }>(),
  ]);
  if (direct?.id) return direct.id;
  if (!requested) return null;
  if (!requested.product_id) return productId;

  const product = await env.PLATFORM_DB.prepare(
    "SELECT id FROM products WHERE id = ? AND tenant_id = ? AND status = 'active'"
  ).bind(requested.product_id, requested.tenant_id).first<{ id: string }>();
  return product?.id ?? null;
}

async function productEndUserErasureStarted(env: Env, productId: string, endUserId: string): Promise<boolean | null> {
  try {
    const row = await env.PLATFORM_DB.prepare(
      "SELECT erasure_started_at FROM product_end_users WHERE product_space_id = ? AND end_user_id = ?"
    ).bind(productId, endUserId).first<{ erasure_started_at: string | null }>();
    return row ? row.erasure_started_at !== null : null;
  } catch {
    return null;
  }
}

function isProductUserErasureRetry(method: string, path: string): boolean {
  const stripped = path.replace(/^\/v1(?=\/|$)/, "") || "/";
  return method.toUpperCase() === "DELETE" && /^\/spaces\/[^/]+\/product-users\/me$/.test(stripped);
}

function productEndUserClaims(endUserId: string, tenantId: string): NaelaoJwtClaims {
  const now = Math.floor(Date.now() / 1000);
  return { sub: endUserId, tid: tenantId, email: "", role: "product_end_user", scopes: [], iat: now, exp: now + 3600, jti: "" };
}

type ProductSessionOutcome =
  | { status: "invalid" }
  | { status: "unavailable" }
  | { status: "ok"; tenantId: string; productId: string; erasureStarted: boolean };

/**
 * Full Product-session admission: resolve the Product, verify the token with the spaces worker and read
 * the erasure flag. The erasure read only needs the resolved product id, so it runs while the (slower)
 * token verification is in flight; the verification result still decides first, preserving the
 * 401-before-503 precedence. Concurrent identical requests share one resolution, and a verified,
 * non-erased result is reused for a few seconds (see product-session-cache.ts for the revocation bound).
 */
async function admitProductEndUserSession(
  env: Env,
  productId: string,
  endUserId: string,
  sessionToken: string
): Promise<ProductSessionOutcome> {
  const resolveOnce = async (): Promise<ProductSessionOutcome> => {
    // Product sessions establish identity; end-user Spaces still require their own membership.
    const sessionProductId = await resolveProductEndUserProductId(env, productId);
    if (!sessionProductId) return { status: "invalid" };
    const erasure = productEndUserErasureStarted(env, sessionProductId, endUserId);
    erasure.catch(() => undefined);
    const res = await traced(env.SPACES_WORKER).fetch(
      new Request("http://spaces/internal/product-sessions/verify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-platform-secret": env.PLATFORM_SECRET },
        body: JSON.stringify({ productId: sessionProductId, endUserId, sessionToken }),
      })
    );
    if (!res.ok) return { status: "invalid" };
    const result = await res.json<{ valid: boolean; tenant_id?: string }>();
    if (!result.valid || !result.tenant_id) return { status: "invalid" };
    const erasureStarted = await erasure;
    if (erasureStarted === null) return { status: "unavailable" };
    return { status: "ok", tenantId: result.tenant_id, productId: sessionProductId, erasureStarted };
  };
  let key: string;
  try { key = await productSessionCacheKey(productId, endUserId, sessionToken); } catch { return resolveOnce(); }
  return resolveProductSessionCached(key, resolveOnce, (outcome) => outcome.status === "ok" && !outcome.erasureStarted);
}

// §A1.17 Phase O: "make an API for the whole platform — what a builder/user can do manually, an
// agent can do the same way, through the same routes." An agent authenticates with its own
// Bearer nak_... key (minted per agents/:agentId/api-keys, workers/spaces) against ANY
// /spaces/:spaceId/... route EXCEPT the credential store (credentials/* exposes OAuth tokens,
// API keys, and secrets that an agent must never be able to read even via a GET — a leaked or
// prompt-injection-steered agent key is a read-everything key otherwise). Mutating access is
// still gated by the approval gate below; this is an additional, unconditional READ block on
// the credentials surface alone.
const AGENT_KEY_BLOCKED_PATH_PREFIXES = ["/credentials"];

export function matchAgentSpacePath(path: string): string | null {
  const stripped = path.replace(/^\/v1(?=\/|$)/, "") || "/";
  const m = /^\/spaces\/([^/]+)(\/|$)/.exec(stripped);
  if (!m) return null;
  const spaceId = m[1];
  if (!spaceId) return null;
  // Block agent keys from the credential store regardless of method — credentials/* carries
  // raw secrets (OAuth tokens, API keys) that an agent must never read directly.
  const afterSpace = stripped.slice(`/spaces/${spaceId}`.length);
  if (AGENT_KEY_BLOCKED_PATH_PREFIXES.some((p) => afterSpace === p || afterSpace.startsWith(`${p}/`))) {
    return null; // treat as "no agent space match" → falls through to JWT auth → 401
  }
  return spaceId;
}

/** Verify a Bearer nak_... agent key against the space's SpaceDO (via the spaces worker's
 *  internal verify endpoint), returning router-shaped claims plus the agent's effective
 *  approval policy in the same round trip — see SpaceDO.resolveAgentPolicy. */
async function resolveAgentApiKeyClaims(
  env: Env,
  spaceId: string,
  apiKey: string
): Promise<{ claims: NaelaoJwtClaims; approval: { mode: "always_ask" | "yolo"; autoApproved: string[] } } | null> {
  const res = await traced(env.SPACES_WORKER).fetch(
    new Request("http://spaces/internal/agent-keys/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-platform-secret": env.PLATFORM_SECRET },
      body: JSON.stringify({ spaceId, key: apiKey }),
    })
  );
  if (!res.ok) return null;
  const result = await res.json<{
    valid: boolean; tenant_id?: string; agent_id?: string;
    approval_mode?: "always_ask" | "yolo"; auto_approved_actions?: string[];
  }>();
  if (!result.valid || !result.tenant_id || !result.agent_id) return null;

  const now = Math.floor(Date.now() / 1000);
  return {
    claims: {
      sub: result.agent_id, tid: result.tenant_id, email: "", role: "agent", scopes: [],
      iat: now, exp: now + 3600, jti: "",
    },
    approval: { mode: result.approval_mode ?? "always_ask", autoApproved: result.auto_approved_actions ?? [] },
  };
}

async function resolveBuilderApiKeyClaims(env: Env, apiKey: string): Promise<NaelaoJwtClaims | null> {
  const response = await traced(env.SPACES_WORKER).fetch(new Request("http://spaces/internal/builder-api-keys/verify", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-platform-secret": env.PLATFORM_SECRET },
    body: JSON.stringify({ key: apiKey }),
  }));
  if (!response.ok) return null;
  const verified = await response.json<{ valid?: boolean; tenant_id?: string; scopes?: string[] }>();
  if (!verified.valid || !verified.tenant_id || !Array.isArray(verified.scopes) || verified.scopes.some(scope => typeof scope !== "string")) return null;
  const now = Math.floor(Date.now() / 1000);
  return { sub: "team-api-key", tid: verified.tenant_id, email: "", role: "team_api_key", scopes: verified.scopes,
    iat: now, exp: now + 300, jti: "" };
}

/** Coarse action name a mutating agent request maps to for the approval gate —
 *  "METHOD:firstSegmentAfterSpaceId" (e.g. POST /spaces/S/projects -> "POST:projects"). Coarse
 *  by design: matches the granularity agents.md's own requires_approval_for list already uses
 *  for script actions, not a full URL-per-permission model. */
function agentActionKey(method: string, path: string, spaceId: string): string {
  const stripped = path.replace(/^\/v1(?=\/|$)/, "") || "/";
  const rest = stripped.slice(`/spaces/${spaceId}`.length).replace(/^\//, "");
  return `${method.toUpperCase()}:${rest.split("/")[0] || ""}`;
}

// ── Protected API routes ─────────────────────────────────────────────────────
const api = new Hono<{ Bindings: Env }>();
const PLATFORM_NOTIFICATION_ROLES = new Set(["owner", "admin", "editor", "viewer"]);

function platformNotificationIdentity(claims: NaelaoJwtClaims | undefined): { tenantId: string; userId: string } | null {
  if (!claims || !PLATFORM_NOTIFICATION_ROLES.has(claims.role) || !claims.tid || !claims.sub) return null;
  return { tenantId: claims.tid, userId: claims.sub };
}

api.use("*", async (c, next) => {
  const desk = readDeskSession(c.req.header("cookie"));
  const cookieAuth = !c.req.header("authorization") && desk;
  if (cookieAuth && !["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin") ?? "";
    if (!origin || !((c.env.CORS_ALLOWLIST ?? "").split(",").map(v => v.trim()).includes(origin) || await isDynamicOriginAllowed(c.env, origin))) throw unauthorized("Cookie requests require an authorized origin");
  }
  const authHeader = c.req.header("authorization") ?? (desk ? `Bearer ${desk.token}` : "");
  const headerMatch = /^Bearer\s+(nps_\S+)$/.exec(authHeader);
  // Builder API keys are accepted only on the team administration surface. The downstream
  // Spaces worker resolves the key hash, expiry, revocation and exact scope, then independently
  // pins the tenant to NAELAO_DASHBOARD_TENANT_ID. Do not turn this into a generic API-key auth
  // path: ordinary Space APIs require a user session or an explicitly scoped agent key.
  const builderKeyMatch = /^Bearer\s+(nbk_[a-f0-9]{32})$/.exec(authHeader);
  const authPath = c.req.path.replace(/^\/v1(?=\/|$)/, "") || "/";
  // Template builders' SDK keys may also read the plan classes and preview template pricing (never edit: their role is team_api_key).
  const planClassKeyPath = (c.req.method === "GET" && authPath === "/platform/plan-classes") || (c.req.method === "POST" && authPath === "/platform/plan-classes/preview");
  if ((/^\/builder(?:\/|$)/.test(authPath) || planClassKeyPath) && builderKeyMatch?.[1]) {
    const claims = await resolveBuilderApiKeyClaims(c.env, builderKeyMatch[1]);
    if (!claims) throw unauthorized("Invalid, expired or revoked team API key");
    c.set("claims", claims);
    return next();
  }
  // The browser's native EventSource API cannot set custom headers, so the SSE stream endpoint
  // (.../agent/runs/:runId/stream) has no way to carry a Bearer header. Previously we accepted
  // the full nps_ session token as a query param — but that puts a long-lived credential into
  // CF access logs, proxy logs, and browser history. Fixed: the client POSTs to
  // /spaces/:spaceId/sessions/stream-ticket first (authenticated with the Bearer header), gets
  // a short-lived (60s), single-use stream_ticket, and passes that in ?stream_ticket= instead.
  // The spaces worker's stream-ticket endpoint verifies the ticket and replies with the real
  // identity, so the stream endpoint never needs the raw session token at all.
  // Legacy ?session_token= fallback kept ONLY for the GET stream path while clients migrate;
  // scope-limited to SSE paths matching agent/runs/:id/stream to prevent it being a general
  // auth bypass for any GET endpoint.
  const isStreamPath = /\/agent\/runs\/[^/]+\/stream$/.test(c.req.path);
  const queryStreamTicket = c.req.method === "GET" && isStreamPath ? c.req.query("stream_ticket") : undefined;
  const queryToken = c.req.method === "GET" && isStreamPath ? c.req.query("session_token") : undefined;
  const queryEndUserId = c.req.method === "GET" ? c.req.query("end_user_id") : undefined;

  // Stream ticket path — short-lived, single-use, no long-lived secret in logs.
  if (queryStreamTicket && queryEndUserId) {
    const productId = matchProductEndUserPath(c.req.path);
    if (productId) {
      // Product and erasure status only depend on the path's product id, so resolve them while the
      // ticket is consumed instead of after it. An invalid ticket still answers 401 before any status
      // result is looked at.
      const statusPromise = resolveProductEndUserProductId(c.env, productId).catch(() => null)
        .then(async (resolvedId) => ({ resolvedId, erasure: resolvedId ? await productEndUserErasureStarted(c.env, resolvedId, queryEndUserId) : null }));
      statusPromise.catch(() => undefined);
      const ticketRes = await traced(c.env.SPACES_WORKER).fetch(new Request("http://spaces/internal/stream-tickets/consume", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-platform-secret": c.env.PLATFORM_SECRET },
        body: JSON.stringify({ productId, endUserId: queryEndUserId, ticket: queryStreamTicket }),
      }));
      if (!ticketRes.ok) throw unauthorized("Invalid or expired stream ticket");
      const { valid, tenant_id } = await ticketRes.json<{ valid: boolean; tenant_id?: string }>();
      if (!valid || !tenant_id) throw unauthorized("Invalid or expired stream ticket");
      const { resolvedId: sessionProductId, erasure: erasureStarted } = await statusPromise;
      if (!sessionProductId || erasureStarted === null) return c.json({ error_code: "product_user_status_unavailable" }, 503);
      if (erasureStarted) return c.json({ error_code: "product_user_erasure_started" }, 410);
      c.set("claims", productEndUserClaims(queryEndUserId, tenant_id));
      return next();
    }
  }

  const sessionToken = headerMatch?.[1] ?? (queryToken?.startsWith("nps_") ? queryToken : undefined);
  const endUserId = cookieAuth ? desk.userId : c.req.header("x-naelao-end-user-id") ?? queryEndUserId;
  const productId = matchProductEndUserPath(c.req.path);

  const pathWithoutVersion = c.req.path.replace(/^\/v1(?=\/|$)/, "") || "/";
  if (sessionToken && endUserId && productId && c.req.method !== "GET" &&
      /^\/spaces\/[^/]+\/bots\/[^/]+\/chats(?:\/[^/]+)?$/.test(pathWithoutVersion)) {
    return c.json({ error_code: "method_not_allowed" }, 405);
  }

  if (sessionToken && endUserId && productId) {
    const admitted = await admitProductEndUserSession(c.env, productId, endUserId, sessionToken);
    if (admitted.status === "invalid") throw unauthorized("Invalid or expired product session");
    if (admitted.status === "unavailable") return c.json({ error_code: "product_user_status_unavailable" }, 503);
    if (admitted.erasureStarted && !isProductUserErasureRetry(c.req.method, c.req.path))
      return c.json({ error_code: "product_user_erasure_started" }, 410);
    c.set("claims", productEndUserClaims(endUserId, admitted.tenantId));
    return next();
  }

  const agentKeyMatch = /^Bearer\s+(nak_\S+)$/.exec(authHeader);
  const agentSpaceId = agentKeyMatch ? matchAgentSpacePath(c.req.path) : null;
  if (agentKeyMatch && agentSpaceId) {
    const apiKey = agentKeyMatch[1];
    if (!apiKey) throw unauthorized("Invalid or expired agent API key");
    const resolved = await resolveAgentApiKeyClaims(c.env, agentSpaceId, apiKey);
    if (!resolved) throw unauthorized("Invalid or expired agent API key");
    c.set("claims", resolved.claims);
    c.set("agentApproval", { mode: resolved.approval.mode, autoApproved: resolved.approval.autoApproved });
    return next();
  }

  // Not a product end-user or agent-key request (or missing required pieces for one) — fall
  // through to the ordinary platform JWT path. A Bearer nps_/nak_ token on a non-matching path
  // is rejected here, same as any other malformed/foreign token.
  return jwtAuth((cc) => (cc as unknown as { env: Env }).env.JWT_SECRET)(c, next);
});

// D14-16: a product session proves who someone is on a product, not that they belong to the Space in the path.
// Every business Space (one that belongs to a product) is closed to non-members here, whatever the route, so a
// route that forgets its own membership check cannot leak another owner's Space. Redeeming a member invitation is
// the one thing a non-member does.
const NON_MEMBER_SPACE_ACTIONS = /^\/spaces\/[^/]+\/member-invitations\/[^/]+\/redeem$/;

async function businessSpaceAccess(env: Env, spaceId: string, endUserId: string, tenantId: string): Promise<"allowed" | "denied" | "unavailable"> {
  try {
    // One round trip: the Space's owner product and whether this person is a current member.
    const space = await env.PLATFORM_DB.prepare(
      "SELECT s.product_id, EXISTS(SELECT 1 FROM space_members m WHERE m.space_id = s.id AND m.end_user_id = ? AND s.tenant_id = ? AND m.suspended_at IS NULL) AS member FROM spaces s WHERE s.id = ? AND s.status != 'deleted'",
    ).bind(endUserId, tenantId, spaceId).first<{ product_id: string | null; member: number }>();
    if (!space?.product_id || space.product_id === spaceId) return "allowed";
    return endUserId && space.member === 1 ? "allowed" : "denied";
  } catch {
    return "unavailable";
  }
}

api.use("*", async (c, next) => {
  const claims = c.get("claims") as NaelaoJwtClaims | undefined;
  if (claims?.role !== "product_end_user") return next();
  const spaceId = matchProductEndUserPath(c.req.path);
  if (!spaceId || NON_MEMBER_SPACE_ACTIONS.test(c.req.path.replace(/^\/v1(?=\/|$)/, ""))) return next();
  const access = await businessSpaceAccess(c.env, spaceId, claims.sub, claims.tid);
  if (access === "unavailable") return c.json({ error_code: "space_membership_unavailable" }, 503);
  if (access === "denied") return c.json({ error_code: "forbidden", message: "Not a member of this Space" }, 403);
  return next();
});

// A bot made for a member is theirs alone. Admins may still see it exists, limit, pause or remove it; anything
// else that names it is answered as if there were no such bot.
api.use("*", async (c, next) => {
  const claims = c.get("claims") as NaelaoJwtClaims | undefined;
  if (claims?.role !== "product_end_user") return next();
  const path = c.req.path.replace(/^\/v1(?=\/|$)/, "");
  const [, spaceId, named, rest = ""] = /^\/spaces\/([^/]+)(?:\/(?:projects|bots)\/([^/]+)(\/.*)?)?/.exec(path) ?? [];
  if (!spaceId || !(c.env.MEMBER_BOT_SPACES ?? "").split(",").includes(spaceId)) return next();
  const oversight = (rest === "" && ["GET", "PATCH", "DELETE"].includes(c.req.method)) || rest === "/bot-pause";
  const bots = [...(named && !oversight ? [decodeURIComponent(named)] : []), c.req.query("project_id"), c.req.query("bot_id")];
  for (const bot of new Set(bots.filter((id): id is string => Boolean(id)))) {
    const answer = await traced(c.env.SPACES_WORKER).fetch(new Request(
      `http://spaces/internal/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(bot)}/closed?user_id=${encodeURIComponent(claims.sub)}`,
      { headers: { "x-naelao-platform-secret": c.env.PLATFORM_SECRET, "x-naelao-tenant-id": claims.tid } })).catch(() => null);
    const body = answer?.ok ? await answer.json<{ closed?: boolean }>().catch(() => null) : null;
    if (!body) return c.json({ error_code: "bot_access_unavailable" }, 503);
    if (body.closed) return c.json({ error_code: "not_found", message: "Bot not found" }, 404);
  }
  return next();
});

// Tenant suspension is the organization-wide emergency gate. Resolve it after every public
// identity path (JWT, product session, and agent key) has populated claims, before proxying to
// any feature worker. A short isolate cache bounds D1 load while keeping the kill switch prompt.
api.use("*", async (c, next) => {
  const tenantId = c.get("claims")?.tid;
  if (tenantId) {
    // An org owner must be able to inspect or cancel an erasure during its cooling-off period.
    // The Spaces route rechecks tenant, owner, request ID, and pending status before restoring.
    const erasureLifecycleRoute = isErasureLifecycleAccess(c.req.method, c.req.path.replace(/^\/v1(?=\/|$)/, ""));
    if (!c.env.PLATFORM_DB) return c.json({ error_code: "tenant_status_unavailable" }, 503);
    if (!(await isTenantActive(c.env.PLATFORM_DB, tenantId)) && !erasureLifecycleRoute) {
      return c.json({ error_code: "tenant_suspended", message: "This tenant is suspended" }, 403);
    }
  }
  return next();
});

// A valid builder session with no active subscription remains usable for plan recovery only.
// Enforce this after identity verification and before every authenticated route, including the
// broad /builder proxy, so a client cannot carry the billing claim into product data APIs.
api.use("*", async (c, next) => {
  const claims = c.get("claims") as NaelaoJwtClaims | undefined;
  if (claims?.billing_state === "inactive" && !isInactiveBillingRouteAllowed(c.req.method, new URL(c.req.url).pathname)) {
    return c.json({ error_code: "subscription_inactive", message: "An active subscription is required for this route." }, 403);
  }
  return next();
});

// §A1.17 Phase O: "agents are given a default API key that requires approval for actions — but
// the user can always change that." An agent's mutating request (POST/PUT/PATCH/DELETE) is
// gated exactly like the in-loop HITL gate (loop.ts's gate_unless_listed): allowed straight
// through under 'yolo' or when its coarse action key is in auto_approved_actions; otherwise it
// opens a (longer-lived, non-30s-auto-reject) HITLApprovalDO request, fires approval.requested
// (which wakes the Space Assistant to notify the owner over its configured channel — see
// NaelaoAgentDO.notifyApprovalRequested), and returns 202 instead of proxying. The agent's own
// caller (its script, or the @naelao/agent-sdk wrapper around this API) polls
// GET /spaces/:spaceId/approvals/:id and, once approved, resubmits the SAME request with an
// `X-Naelao-Approval-Id` header — checked and single-use-consumed by the second branch below.
api.use("*", async (c, next) => {
  const claims = c.get("claims");
  const pathSpaceId = matchAgentSpacePath(c.req.path);
  const claimedSpaceId = c.req.header("x-naelao-space-id");
  // The route and authenticated claims are authoritative. A caller cannot substitute a
  // different space through a header while the request is being proxied downstream.
  if (claims && pathSpaceId && claimedSpaceId && claimedSpaceId !== pathSpaceId) {
    return c.json({ error_code: "capability_scope_mismatch", message: "The requested space does not match the authenticated scope" }, 403);
  }
  return next();
});

api.use("*", async (c, next) => {
  const claims = c.get("claims");
  const approval = c.get("agentApproval");
  const isMutating = ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method);
  if (claims?.role !== "agent" || !approval || !isMutating) return next();

  const spaceId = matchAgentSpacePath(c.req.path);
  if (!spaceId) return next();
  const actionKey = agentActionKey(c.req.method, c.req.path, spaceId);
  const preApproved = approval.mode === "yolo" || approval.autoApproved.includes(actionKey);
  if (preApproved) return next();

  const internalToken = await mintInternalToken(c.env.PLATFORM_SECRET, claims.tid);
  const approvalIdHeader = c.req.header("x-naelao-approval-id");
  if (approvalIdHeader) {
    const consumeRes = await traced(c.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request("http://agents-worker/internal/agent-approvals/consume", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": claims.tid, "x-naelao-internal-token": internalToken },
      body: JSON.stringify({ spaceId, approvalId: approvalIdHeader, agentId: claims.sub, actionKey }),
    }), c.env.PLATFORM_SECRET));
    if (consumeRes.ok) {
      const { consumed } = await consumeRes.json<{ consumed: boolean }>();
      if (consumed) return next();
    }
    return c.json({ error_code: "approval_not_ready", message: "Approval is not approved (or already used) for this exact action" }, 409);
  }

  const createRes = await traced(c.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request("http://agents-worker/internal/agent-approvals", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": claims.tid, "x-naelao-internal-token": internalToken },
    body: JSON.stringify({
      spaceId, tenantId: claims.tid, agentId: claims.sub, actionKey,
      description: `Agent '${claims.sub}' wants to ${c.req.method} ${c.req.path}`,
    }),
  }), c.env.PLATFORM_SECRET));
  if (!createRes.ok) {
    return c.json({ error_code: "approval_unavailable", message: "Could not create an approval request" }, 503);
  }
  const { approval_id, poll_url } = await createRes.json<{ approval_id: string; poll_url: string }>();
  return c.json({ status: "pending_approval", approval_id, poll_url }, 202);
});

// G-AX27: Replay attack prevention — timestamp skew + nonce dedup
api.use("*", async (c, next) => {
  if (c.env.NONCE_STORE) {
    const result = await checkReplayPrevention(c.req.raw, c.env.NONCE_STORE);
    if (!result.ok) {
      return c.json({ error_code: "replay_detected", message: result.reason }, 400);
    }
  }
  return next();
});

// G-AX12: Token bucket rate limiting per authenticated user
// Default: 120 requests/minute (2× smoother than fixed 60-window)
const DEFAULT_RATE_LIMIT = 120;
api.use("*", async (c, next) => {
  if (!c.env.RATE_LIMIT_DO) return next();
  const claims = c.get("claims");
  // F7: X-Forwarded-For is client-supplied on the first hop — an unauthenticated attacker can
  // rotate it to mint unlimited fresh buckets (bypass) or converge onto a victim's IP (targeted
  // starvation). cf-connecting-ip is set by Cloudflare's edge and cannot be spoofed by the
  // client. Sharding by idFromName(bucketKey) (was a single "global-rate-limiter" DO for the
  // whole platform) also means each key gets its own DO instead of serializing all traffic
  // through one chokepoint.
  const bucketKey = claims?.sub ?? c.req.header("cf-connecting-ip") ?? "anonymous";
  const doId = c.env.RATE_LIMIT_DO.idFromName(bucketKey);
  const stub = c.env.RATE_LIMIT_DO.get(doId);
  try {
    const rl = await traced(stub).fetch("http://do/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: bucketKey, limit: DEFAULT_RATE_LIMIT }),
    });
    const result = await rl.json<{ allowed: boolean; remaining: number; retry_after_ms: number }>();
    if (!result.allowed) {
      return c.json(
        { error_code: "rate_limited", message: "Too many requests", retry_after_ms: result.retry_after_ms },
        429
      );
    }
    // Surface remaining quota in response headers (set after response via header)
    c.header("X-RateLimit-Limit", String(DEFAULT_RATE_LIMIT));
    c.header("X-RateLimit-Remaining", String(result.remaining));
  } catch {
    // Rate limiter unavailable — fail open to avoid blocking all traffic
  }
  return next();
});

// G-BA02: Tenant resource quota enforcement at ingress.
// Reads cached quota status from KV (written by billing/usage workers every 60s).
// Key: quota:{tenantId}:blocked → "1" | absent
// Grace: 5% overage is allowed; only hard-blocked tenants are rejected.
// Fails open — if KV unavailable, request passes through.
api.use("*", async (c, next) => {
  if (!c.env.QUOTA_CACHE) return next();
  const claims = c.get("claims");
  const tenantId = claims?.tid ?? "";
  if (!tenantId) return next();

  try {
    const blocked = await c.env.QUOTA_CACHE.get(`quota:${tenantId}:blocked`);
    if (blocked === "1") {
      const detail = await c.env.QUOTA_CACHE.get(`quota:${tenantId}:detail`);
      let detailObj: Record<string, unknown> = {};
      try { detailObj = detail ? JSON.parse(detail) : {}; } catch { /* ignore */ }
      return c.json({
        error_code: "quota_exceeded",
        message: "Tenant resource quota exceeded — upgrade plan or contact support",
        detail: detailObj,
      }, 429);
    }
  } catch {
    // Fail open — quota check errors never block requests
  }
  return next();
});

// G-AD02: Token version check — only the exact current version is valid. A signed claim from a
// future version can exist after DB restore/rollback, so treating it as "newer" would bypass the
// revocation epoch check until that version catches up.
// Uses 5s in-memory cache to avoid a D1 read on every request.
api.use("*", async (c, next) => {
  const claims = c.get("claims");
  if (claims?.tv !== undefined) {
    const valid = await checkTokenVersion(c.env.PLATFORM_DB, claims.sub, claims.tv);
    if (!valid) {
      return c.json(
        { error_code: "token_revoked", message: "Session has been revoked" },
        401
      );
    }
  }
  return next();
});

// G-I01: Sign inter-worker requests with HMAC so downstream workers can verify origin
const V2_SIGNED_BODY_LIMIT = 8 * 1024 * 1024;
async function proxyTo(
  worker: Fetcher,
  claims: NaelaoJwtClaims | undefined,
  req: Request,
  platformSecret: string,
  preserveV1 = false,
  preferredLanguage?: string | null,
): Promise<Response> {
  const headers = new Headers(req.headers);
  const desk = readDeskSession(req.headers.get("cookie") ?? undefined);
  if (!headers.has("authorization") && desk && claims?.role === "product_end_user" && claims.sub === desk.userId) headers.set("authorization", `Bearer ${desk.token}`);
  // B2 fix: strip client-supplied identity/internal headers UNCONDITIONALLY before setting
  // them from verified claims below. Previously these were only overwritten inside
  // `if (claims)`, so any route reachable without auth would forward the caller's own
  // (attacker-controlled) x-naelao-tenant-id / x-naelao-role straight through to the
  // downstream worker, which trusts them as-is.
  stripNaelaoRequestHeaders(headers);
  // WS-7 (audit plan): x-naelao-end-user-id was never stripped here — a latent client-controlled
  // identity header (not an active authz bypass today, since the business gate keys off
  // x-naelao-user-id, but closed for defense in depth). Genuinely-public routes that accept an
  // end_user_id with no JWT at all used to be accepted by the GDPR /me/export and /me/data
  // handlers. Those paths now participate in product-session resolution and the Spaces worker
  // binds the target ID to verified claims; callers may still supply it in the query while the
  // router uses it only to locate and verify the matching session.
  // Never accept this private planner context from a caller. It is populated only after
  // authentication, from the product end user's own roster row, for the agent-run request.
  if (claims) {
    headers.set("x-naelao-tenant-id", claims.tid);
    headers.set("x-naelao-user-id", claims.sub);
    headers.set("x-naelao-role", claims.role);
    headers.set("x-naelao-scopes", claims.scopes.join(","));
    if (claims.role === "product_end_user") {
      headers.set("x-naelao-end-user-id", claims.sub);
    }
    if (preferredLanguage) headers.set("x-naelao-preferred-language", preferredLanguage);
  }
  // Strip the /v1 mount prefix so downstream workers (which define routes WITHOUT
  // /v1, e.g. /spaces, /business) actually match. Mirrors the auth-route rewrite.
  const u = new URL(req.url);
  if (!preserveV1) u.pathname = u.pathname.replace(/^\/v1(?=\/|$)/, "") || "/";
  const forwarded = new Request(u.toString(), { redirect: "manual",
    method: req.method,
    headers,
    body: req.body,
    duplex: "half",
  } as RequestInit);
  if (!claims) return traced(worker).fetch(forwarded);
  // D14-07: a signed body is buffered. Large or unsized uploads leave the body unsigned instead (owner
  // ruling 2026-12-23); the token still binds tenant, user, role, method and path.
  const length = req.body ? Number(req.headers.get("content-length") ?? NaN) : 0;
  const unsignedBody = !(Number.isFinite(length) && length <= V2_SIGNED_BODY_LIMIT);
  return traced(worker).fetch(await signInternalRequest(forwarded, platformSecret, "x-naelao-internal-token", { unsignedBody }));
}

for (const path of ["/marketplace", "/marketplace/*"]) api.all(path, async c => {
  if (!c.env.MARKETPLACE_WORKER) return c.json({ error_code: "marketplace_unavailable" }, 503);
  return proxyTo(c.env.MARKETPLACE_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET, true);
});

api.post("/spaces/:spaceId/template-listings/:listingId/fork", async c => {
  if (!c.env.MARKETPLACE_WORKER) return c.json({ error_code: "marketplace_unavailable" }, 503);
  const claims = c.get("claims") as NaelaoJwtClaims | undefined;
  if (!claims || claims.role !== "product_end_user") return c.json({ error_code: "forbidden" }, 403);
  const target = new Request(`http://marketplace/v1/marketplace/${encodeURIComponent(c.req.param("listingId"))}/fork`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  return proxyTo(c.env.MARKETPLACE_WORKER, claims, target, c.env.PLATFORM_SECRET, true);
});

// Portal domain mappings are owner/admin operations. Forward through the signed service binding
// so the Portal Router never trusts identity headers received directly from a public caller.
for (const path of ["/domains", "/domains/*", "/subdomains", "/subdomains/*"]) api.all(path, async (c) => {
  const claims = c.get("claims") as NaelaoJwtClaims | undefined;
  if (!claims || (claims.role !== "owner" && claims.role !== "admin")) {
    return c.json({ error_code: "forbidden", message: "Only tenant owners and admins can manage portal domains" }, 403);
  }
  if (!c.env.PORTAL_ROUTER) return c.json({ error_code: "portal_unavailable" }, 503);
  return proxyTo(c.env.PORTAL_ROUTER, claims, c.req.raw, c.env.PLATFORM_SECRET, true);
});

for (const path of ["/billing/partner/*", "/billing/template-subscriptions"]) api.all(path, async c => {
  if (!c.env.BILLING_WORKER) return c.json({ error_code: "billing_unavailable" }, 503);
  return proxyTo(c.env.BILLING_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET);
});

// Eval suites (G-Q03 / §A1 Harness Excellence HX3) → eval worker.
//
// Builder-only, tenant-scoped: every query in that worker filters on the tenant_id proxyTo sets
// from verified claims, and the worker itself is workers_dev=false so this is its only ingress.
// It had NO router route at all until now — meaning the benchmark runner
// (infra/scripts/run-eval-suite.mjs) had never actually been able to reach a deployment, and the
// worker's own routes were registered under /v1 (which proxyTo strips), so they could not have
// matched even if a route had existed. Both fixed together.
api.all("/evals", async (c) => proxyTo(c.env.EVAL_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/evals/*", async (c) => proxyTo(c.env.EVAL_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));

// Knowledge (KB) → knowledge worker
// S0.1: For product_end_user callers, verify business membership first.
api.all("/spaces/:spaceId/kb/*", async (c) => {
  const claims = c.get("claims") as NaelaoJwtClaims | undefined;
  if (claims?.role === "product_end_user") {
    const spaceId = c.req.param("spaceId");
    const endUserId = claims.sub;
    const token = await mintInternalToken(c.env.PLATFORM_SECRET, claims.tid);
    const res = await traced(c.env.SPACES_WORKER).fetch(
      await upgradeInternalRequest(new Request(`http://spaces/internal/space-role?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(endUserId)}`, {
        method: "GET",
        headers: { "x-naelao-tenant-id": claims.tid, "x-naelao-internal-token": token },
      }), c.env.PLATFORM_SECRET)
    );
    if (!res.ok) {
      return c.json({ error_code: "forbidden", message: "Not a member of this business" }, 403);
    }
  }
  return proxyTo(c.env.KNOWLEDGE_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET);
});

// Authenticated, service-bound citation resolution must win over the generic spaces catch-all.
// The knowledge worker independently repeats project authorization and derives the R2 key.
api.get("/spaces/:spaceId/projects/:projectId/citations/:documentId/:chunkId", async (c) =>
  proxyTo(c.env.KNOWLEDGE_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// Credentials (per-user / per-space / privileged-override hierarchy) → credentials worker.
// Never proxy /internal/* here — internal credential resolution is service-binding-only.
api.all("/spaces/:spaceId/deleted-bots", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.post("/spaces/:spaceId/deleted-bots/:botId/restore", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/spaces/:spaceId/credentials", async (c) =>
  proxyTo(c.env.CREDENTIALS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/credentials/:credId", async (c) =>
  proxyTo(c.env.CREDENTIALS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// Three-Tier Platform Model, Phase 6: found and fixed a real routing mismatch here — every
// /spaces/:spaceId/sessions/* request was sent to AGENTS_WORKER, but session CREATE and
// message GET/POST are implemented in the SPACES worker (forwarded to SpaceDO, gated by
// requireInternalHmac — see workers/spaces/src/index.ts's SpaceDO session proxy comment).
// AGENTS_WORKER only implements the agent-run sub-paths (kicking off/polling/streaming the
// actual reasoning loop) and approvals — never session/message CRUD itself. Previously this
// meant startSession()/getMessages()/sendMessage()'s first step 404'd even once auth was fixed.
// The more specific agent/approvals sub-paths are registered FIRST so they win over the general
// catch-all below.
api.post("/spaces/:spaceId/sessions/:sessionId/voice-ticket", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// D14-01b: mint the WebSocket ticket the ws-gateway requires on upgrade. The router issues it only
// to a verified caller with a Space membership row in the claimed tenant; the ticket binds that
// tenant, Space and user and expires after WS_TICKET_TTL_SECONDS.
api.post("/spaces/:spaceId/ws-ticket", async (c) => {
  const claims = c.get("claims");
  const spaceId = c.req.param("spaceId");
  if (!claims || !spaceId) return c.json({ error_code: "unauthorized", message: "Authentication required" }, 401);
  const member = await c.env.PLATFORM_DB.prepare(
    `SELECT sm.role
       FROM spaces s
       JOIN space_members sm ON sm.space_id = s.id
      WHERE s.id = ? AND s.tenant_id = ? AND s.status != 'deleted'
        AND sm.end_user_id = ? AND sm.suspended_at IS NULL`
  ).bind(spaceId, claims.tid, claims.sub).first<{ role: string }>();
  if (!member) return c.json({ error_code: "forbidden", message: "Not a member of this Space" }, 403);
  const expiresAt = Math.floor(Date.now() / 1000) + WS_TICKET_TTL_SECONDS;
  const ticket = await signWsTicket(c.env.PLATFORM_SECRET, { tenantId: claims.tid, spaceId, userId: claims.sub }, expiresAt);
  return c.json({ ticket, expires_at: expiresAt, tenant_id: claims.tid });
});
// P24.07: a bot's reply in a shared Project is written by the Agents worker.
api.post("/spaces/:spaceId/shared-projects/:projectId/apps/:app/connect", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.post("/spaces/:spaceId/shared-projects/:projectId/reply", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.post("/spaces/:spaceId/shared-projects/:projectId/reply/stop", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.post("/spaces/:spaceId/sessions/:sessionId/agent/run", async (c) => {
  const claims = c.get("claims");
  let preferredLanguage: string | null = null;
  if (claims) {
    preferredLanguage = await loadSavedLanguagePreference(c.env.PLATFORM_DB, claims, c.req.param("spaceId"));
  }
  return proxyTo(c.env.AGENTS_WORKER, claims, c.req.raw, c.env.PLATFORM_SECRET, false, preferredLanguage);
});
api.all("/spaces/:spaceId/sessions/:sessionId/agent/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/sessions/:sessionId/approvals/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/sessions/:sessionId/approvals", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// §A1.27: context-window usage UI + pre-send compaction — implemented on the agents worker
// (reuses NaelaoAgentDO/getAgentDOForSpace), so these two need the same explicit-before-catch-all
// registration the agent/approvals sub-paths above needed, or they'd silently fall through to the
// generic sessions/* catch-all below and 404 against SPACES_WORKER (which doesn't implement them).
api.all("/spaces/:spaceId/sessions/:sessionId/context-usage", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/sessions/:sessionId/compact", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// §A1 connector default-vs-personal switch — same explicit-before-catch-all registration as
// context-usage/compact above (implemented on the agents worker, would otherwise silently fall
// through to the generic sessions/* catch-all and 404 against SPACES_WORKER).
api.all("/spaces/:spaceId/sessions/:sessionId/connector-mode", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/connector-aliases/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/connector-aliases", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// Spec P32.11: a chat's Deep Solve view and Stop all live on the agents worker.
api.all("/spaces/:spaceId/sessions/:sessionId/deep-solve", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/sessions/:sessionId/deep-solve/stop", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// Chat uploads (files attached in this conversation, read directly by the agent — see the
// agents-worker route's own header for how this differs from knowledge-base ingestion). Same
// explicit-before-catch-all registration as every other agents-worker sub-path above.
api.all("/spaces/:spaceId/sessions/:sessionId/uploads/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/sessions/:sessionId/uploads", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// Session + message CRUD (session create/get, message get/post, feedback) → spaces worker,
// which owns this via SpaceDO. proxyTo already mints the x-naelao-internal-token
// requireInternalHmac checks there, using claims.tid (the product's owning tenant for a
// product_end_user, or the real tenant for a Team collaborator) — no separate gate needed here.
api.all("/spaces/:spaceId/sessions/*", async (c) =>
  proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/sessions", async (c) =>
  proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// First-run bootstrap (create projects + run setup scripts) → agents worker

// Project computers and sandbox control-plane resources use the same authenticated tenant
// claims and internal HMAC boundary as other worker-owned APIs.
for (const path of [
  "/computers",
  "/computers/*",
  "/sandbox-workspace-blobs/*",
  "/providers",
  "/templates",
  "/connections",
  "/connections/*",
  "/usage",
  "/estimates",
  "/filesystems",
  "/filesystems/*",
  "/executions",
  "/executions/*",
  "/desktop",
  "/desktop/*",
]) {
  api.all(path, async (c) =>
    c.env.SANDBOXES_WORKER
      ? proxyTo(
          c.env.SANDBOXES_WORKER,
          c.get("claims"),
          c.req.raw,
          c.env.PLATFORM_SECRET
        )
      : c.json(
          {
            error_code: "sandboxes_unavailable",
            message: "Sandbox service is not configured",
          },
          503
        )
  );
}

// Customer-bot channel observability + human-takeover admin control → agents worker
// (proxies straight through to the space's agent DO).
// Plan model catalog + cached public OpenRouter catalog (agents worker; any authenticated caller).
api.get("/models/catalog", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.get("/spaces/:spaceId/models/catalog", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.post("/spaces/:spaceId/tunnels/:machineId/screen", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.post("/spaces/:spaceId/projects/:projectId/desktop", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.post("/spaces/:spaceId/voice/transcribe", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.get("/spaces/:spaceId/voice/stt-models", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
// AgentPort registry, account grants and event delivery use the same authenticated Space and
// agent-key boundary as the rest of the platform API.
api.all("/spaces/:spaceId/agentport", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/spaces/:spaceId/agentport/*", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/spaces/:spaceId/channels/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

api.all("/spaces/:spaceId/assistant-communications", async c => proxyTo(c.env.AGENTS_WORKER,c.get("claims"),c.req.raw,c.env.PLATFORM_SECRET));

api.all("/spaces/:spaceId/projects/:projectId/telegram", async c => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/spaces/:spaceId/projects/:projectId/telegram/:action", async c => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
// Provider OAuth, credential vaulting, and connection lifecycle for a specific composed project
// extension are Agents-owned. Keep this before `/spaces/*` so it does not land in Spaces Worker.
api.all("/spaces/:spaceId/projects/:projectId/extensions/:installationId/connections/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// Project runtime profiles, artifact receipts, and workspace retention are Agents-owned D1/DO
// surfaces. They must be registered before `/spaces/*`; otherwise the generic catch-all sends the
// Shell's profile and retention callers to Spaces, where these paths are not implemented.
api.all("/spaces/:spaceId/projects/:projectId/app-preview", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/assistant/bot-files", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/assistant/bot-files/:file", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/assistant/project-journal/decisions", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/assistant/project-journal/decisions/:decisionId/review", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// Agents-owned durable tasks (TaskDO). `/spaces/:spaceId/tasks` on the Spaces Worker is the AVOS task
// DAG, so Shell callers use this distinct prefix; the router path `/spaces/:id/tasks` is unchanged.
api.get("/spaces/:spaceId/durable-tasks", async c => {
  const url = new URL(c.req.url);
  return proxyTo(c.env.AGENTS_WORKER, c.get("claims"), new Request(new URL(`/spaces/${encodeURIComponent(c.req.param("spaceId"))}/tasks${url.search}`, url), c.req.raw), c.env.PLATFORM_SECRET);
});
api.get("/spaces/:spaceId/durable-tasks/:taskId", async c => {
  const url = new URL(c.req.url);
  return proxyTo(c.env.AGENTS_WORKER, c.get("claims"), new Request(new URL(`/spaces/${encodeURIComponent(c.req.param("spaceId"))}/tasks/${encodeURIComponent(c.req.param("taskId"))}${url.search}`, url), c.req.raw), c.env.PLATFORM_SECRET);
});
// Rehearse (dry run): Agents enforces Project owner or Space owner/admin and normal billing admission.
api.post("/spaces/:spaceId/rehearsals", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// MS-07: stop a Project task (owner/admin or Project owner; enforced by Agents).
api.post("/spaces/:spaceId/projects/:projectId/task-stop", async c =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.post("/spaces/:spaceId/projects/:projectId/runtime-installations/:installationId/containers/:containerId/profile/reset", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/runtime-installations/:installationId/containers/:containerId/:action", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/main-runtime-profile", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/main-runtime-private-state", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/main-runtime-private-state/backups", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/main-runtime-private-state/backups/:backupId/restore", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/modal-operations", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/runtime-budget-reservations", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/main-runtime-restart-recipes", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/workspace-retention", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
// The external channel inbox is Agents-owned; channel installation, removal, and session cleanup
// remain on Spaces. Keep the exact inbox subtree ahead of the general Spaces project proxy.
api.all("/spaces/:spaceId/projects/:projectId/channel-extensions/:installationId/inbox/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);
api.all("/spaces/:spaceId/projects/:projectId/channel-extensions/:installationId/inbox", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// WS-2: Space Assistant surface read-only panels (Memory/Channels/Sub-agents/Files) → agents
// worker, which owns the NaelaoAgentDO forwarding + R2 workspace listing for these.
api.all("/spaces/:spaceId/assistant/*", async (c) =>
  proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
);

// Public vocabulary: internally, project = bot. The old project route remains the
// compatibility implementation and owns authorization; these exact aliases only rewrite paths.
function hasConflictingAliasIdentifier(url: URL, expectedId: string, queryNames: string[]): boolean {
  return queryNames.some((name) => url.searchParams.getAll(name).some((value) => value !== expectedId));
}

async function hasConflictingAliasBodyIdentifier(request: Request, expectedId: string, bodyNames: string[]): Promise<boolean> {
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) return false;
  const body = await request.clone().json().catch(() => null) as Record<string, unknown> | null;
  return !!body && !Array.isArray(body) && bodyNames.some((name) => typeof body[name] === "string" && body[name] !== expectedId);
}

async function withBotIdentifier(response: Response, fallbackBotId?: string): Promise<Response> {
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return response;
  const payload = await response.clone().json().catch(() => null) as unknown;
  if (payload === null) return response;
  const identify = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const row = value as Record<string, unknown>;
    const botId = typeof row.bot_id === "string" ? row.bot_id
      : typeof row.id === "string" ? row.id
      : typeof row.project_id === "string" ? row.project_id
      : fallbackBotId;
    return botId ? { ...row, bot_id: botId } : row;
  };
  let result: unknown = payload;
  if (Array.isArray(payload)) result = payload.map(identify);
  else if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.data)) result = { ...record, data: record.data.map(identify) };
    else if (record.data && typeof record.data === "object") result = { ...record, data: identify(record.data) };
    else result = identify(record);
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("etag");
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(result), { status: response.status, statusText: response.statusText, headers });
}

api.all("/spaces/:spaceId/bots", async c => {
  const url = new URL(c.req.url);
  url.pathname = url.pathname.replace(/\/bots$/, "/projects");
  const response = await proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(url, c.req.raw), c.env.PLATFORM_SECRET);
  return withBotIdentifier(response);
});
api.all("/spaces/:spaceId/bots/:botId", async c => {
  const botId = c.req.param("botId");
  const url = new URL(c.req.url);
  if (!botId) return c.json({ error_code: "not_found" }, 404);
  if (hasConflictingAliasIdentifier(url, botId, ["bot_id", "project_id"]) || await hasConflictingAliasBodyIdentifier(c.req.raw, botId, ["bot_id", "project_id"])) {
    return c.json({ error_code: "identifier_conflict", message: "bot_id and project_id must match the bot path" }, 400);
  }
  url.pathname = url.pathname.replace(/\/bots\/[^/]+$/, `/projects/${encodeURIComponent(botId)}`);
  const response = await proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(url, c.req.raw), c.env.PLATFORM_SECRET);
  return withBotIdentifier(response, botId);
});
const proxyBotWorkspaceFileRead = async (c: Context<{ Bindings: Env; Variables: { claims: NaelaoJwtClaims } }>) => {
  const botId = c.req.param("botId");
  if (!botId) return c.json({ error_code: "not_found" }, 404);
  const url = new URL(c.req.url);
  url.pathname = url.pathname.replace(
    /\/bots\/[^/]+(?=\/workspace\/files(?:\/|$))/,
    `/projects/${encodeURIComponent(botId)}`
  );
  return proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(url, c.req.raw), c.env.PLATFORM_SECRET);
};
api.get("/spaces/:spaceId/bots/:botId/workspace/files", proxyBotWorkspaceFileRead);
api.get("/spaces/:spaceId/bots/:botId/workspace/files/*", proxyBotWorkspaceFileRead);
api.get("/spaces/:spaceId/bots/:botId/chats", async c => {
  const botId = c.req.param("botId");
  if (!botId) return c.json({ error_code: "not_found" }, 404);
  const url = new URL(c.req.url);
  if (hasConflictingAliasIdentifier(url, botId, ["bot_id", "project_id"])) {
    return c.json({ error_code: "identifier_conflict", message: "bot_id and project_id must match the bot path" }, 400);
  }
  url.pathname = url.pathname.replace(/\/bots\/[^/]+\/chats$/, "/threads");
  url.searchParams.set("project_id", botId);
  url.searchParams.set("bot_chat", "true");
  const response = await proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(url, c.req.raw), c.env.PLATFORM_SECRET);
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return response;
  const payload = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
  if (!payload || !Array.isArray(payload.data)) return response;
  const data = payload.data.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const row = value as Record<string, unknown>;
    const chatId = typeof row.chat_id === "string" ? row.chat_id : typeof row.id === "string" ? row.id : undefined;
    const resultBotId = typeof row.group_host_bot_id === "string" ? row.group_host_bot_id
      : typeof row.bot_id === "string" ? row.bot_id
      : typeof row.project_id === "string" ? row.project_id : botId;
    return { ...row, ...(chatId ? { chat_id: chatId } : {}), bot_id: resultBotId };
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("etag");
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify({ ...payload, data }), { status: response.status, headers });
});
api.all("/spaces/:spaceId/bots/:botId/chats/:chatId", async c => {
  if (c.req.method !== "GET") return c.json({ error_code: "method_not_allowed" }, 405);
  const botId = c.req.param("botId");
  const chatId = c.req.param("chatId");
  if (!botId || !chatId) return c.json({ error_code: "not_found" }, 404);
  const url = new URL(c.req.url);
  if (hasConflictingAliasIdentifier(url, botId, ["bot_id", "project_id"]) || hasConflictingAliasIdentifier(url, chatId, ["chat_id", "thread_id"])) {
    return c.json({ error_code: "identifier_conflict", message: "bot_id/chat_id must match the bot chat path" }, 400);
  }
  url.pathname = url.pathname.replace(/\/bots\/[^/]+\/chats\/[^/]+$/, `/threads/${encodeURIComponent(chatId)}`);
  // The path is authoritative; reject duplicate identifiers that disagree instead of silently selecting one.
  url.searchParams.set("bot_chat", "true");
  url.searchParams.set("bot_id", botId);
  url.searchParams.delete("viewer_id");
  const response = await proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(url, c.req.raw), c.env.PLATFORM_SECRET);
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return response;
  const payload = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return response;
  const resultBotId = typeof payload.group_host_bot_id === "string" ? payload.group_host_bot_id : botId;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("etag");
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify({ ...payload, chat_id: chatId, bot_id: resultBotId }), { status: response.status, headers });
});

// Spaces CRUD → spaces worker
// F15: this catch-all MUST be registered AFTER every specific /spaces/:spaceId/... route
// above. Hono dispatches to the first matching handler in registration order, and none of
// the proxy handlers call next() — so if this were registered first (as it originally was),
// it would swallow every /spaces/:spaceId/kb, /credentials, /sessions, /bootstrap,
// /projects/from-template, and /channels request before the specific routes ever got a look.
api.all("/me/preferences", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
for (const p of ["/spaces/:spaceId/api-keys", "/spaces/:spaceId/api-keys/*"]) api.all(p, async c => proxyTo(c.env.AUTH_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/spaces/*", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/spaces", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));

// F-1: Builder Dashboard API (/builder/products*, /builder/api-keys*, /builder/space-types,
// /builder/billing, /builder/payouts, …) → spaces worker (registerBuilderRoutes). Authenticated
// with the builder JWT (this is inside the `api` group), so proxyTo mints the internal token from
// verified claims. Without this route the ENTIRE builder dashboard 404'd — every management tab
// (create product, users, analytics, pricing, domain, payouts) was dead.
// Operator dependency health (NQA07): the Spaces worker's team gate (Naelao team tenant, owner/admin
// or scoped team key) decides who may see failing dependency names; the router never decides alone.
api.get("/builder/operator/health", async (c) => {
  const gate = await proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(new URL("/v1/builder/operator/whoami", c.req.url), { headers: c.req.raw.headers }), c.env.PLATFORM_SECRET);
  if (!gate.ok) return gate;
  const results = await checkDependencies(c.env);
  const ok = results.every((result) => result.ok);
  return c.json({ ok, checked: results.length, failed: results.filter((r) => !r.ok).length,
    request_id: c.get("requestId"), dependencies: results }, ok ? 200 : 503);
});
for (const path of ["/builder/operator/incidents", "/builder/operator/incidents/:id/updates"]) api.all(path, async (c) => operatorIncidents(c.req.raw, c.env.PLATFORM_DB,
  async () => proxyTo(c.env.SPACES_WORKER, c.get("claims"), new Request(new URL("/v1/builder/operator/whoami", c.req.url), { headers: c.req.raw.headers }), c.env.PLATFORM_SECRET),
  (update) => c.executionCtx.waitUntil(notifyIncidentSubscribers(c.env, update))));
// Platform plan classes (usage billing v3): dashboard JWT read/edit; the Spaces worker decides who may edit.
// Part 33: partner and release review. Spaces admits only a platform operator's owner or admin.
for (const path of ["/platform/partners", "/platform/partners/*", "/platform/partner-releases", "/platform/partner-releases/*"])
  api.all(path, async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/platform/plan-classes", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/platform/plan-classes/*", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/builder/*", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/builder", async (c) => proxyTo(c.env.SPACES_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));

// Go-live audit F2: the builder's OWN platform subscription surface (billing worker's
// /billing/subscription plan+quota, /billing/checkout upgrade, /billing/portal) was never
// proxied here at all — apps/dashboard's Settings page calls getBillingSubscription()/
// createBillingCheckout() against these paths and every call 404'd at the router, so a builder
// could neither see their plan nor upgrade off free (which now gates free_tier_eligible templates,
// G-BF08 — a builder stuck on free had no in-product way out). These are builder-authenticated
// (the billing worker reads x-naelao-tenant-id set by proxyTo from the validated JWT; the worker
// is shielded by workers_dev=false so the header can't be spoofed by a direct caller). Proxied as
// three EXPLICIT routes rather than a blanket /billing/* on purpose: /billing/usage and every
// /internal/* billing route are requireInternalHmac-gated for service callers only and must NOT
// become reachable by an ordinary authenticated builder.
const proxyBilling = async (c: { env: Env; get: (k: "claims") => NaelaoJwtClaims | undefined; req: { raw: Request } }) =>
  c.env.BILLING_WORKER
    ? proxyTo(c.env.BILLING_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET)
    : new Response(JSON.stringify({ error_code: "billing_unavailable", message: "Billing worker not configured" }), { status: 503, headers: { "content-type": "application/json" } });
api.all("/billing/subscription", proxyBilling);
api.all("/billing/checkout", proxyBilling);
api.all("/billing/topup", proxyBilling);
api.all("/billing/extra-usage", proxyBilling);
api.all("/billing/portal", proxyBilling);
api.all("/billing/dunning-notifications", proxyBilling);
api.all("/billing/notification-deliveries", proxyBilling);
api.all("/billing/plans", proxyBilling);
api.all("/billing/usage-alerts", proxyBilling);
api.all("/billing/model-catalog", proxyBilling);
api.all("/billing/invoices", proxyBilling);

// Builder/platform notifications are keyed by the verified platform JWT identity in
// PLATFORM_DB. Keep them distinct from SpaceDO notifications and ProductUserDO inbox records;
// end-user and agent identities cannot read rows from this table.
api.get("/me/notifications", async (c) => {
  const identity = platformNotificationIdentity(c.get("claims"));
  if (!identity) return c.json({ error_code: "forbidden" }, 403);
  const status = c.req.query("status") ?? "unread";
  const rawLimit = c.req.query("limit") ?? "50";
  const cursor = c.req.query("cursor");
  if ((status !== "all" && status !== "unread") || !/^\d{1,3}$/.test(rawLimit)) {
    return c.json({ error_code: "platform_notification_query_invalid" }, 400);
  }
  try {
    const result = await listPlatformNotifications(c.env.PLATFORM_DB, {
      ...identity,
      status,
      limit: Number(rawLimit),
      ...(cursor === undefined ? {} : { cursor }),
    });
    c.header("cache-control", "private, no-store");
    return c.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "platform_notification_cursor_invalid") {
      return c.json({ error_code: "platform_notification_cursor_invalid" }, 400);
    }
    if (error instanceof Error && error.message === "platform_notification_query_invalid") {
      return c.json({ error_code: "platform_notification_query_invalid" }, 400);
    }
    throw error;
  }
});

api.post("/me/notifications/:notificationId/read", async (c) => {
  const identity = platformNotificationIdentity(c.get("claims"));
  if (!identity) return c.json({ error_code: "forbidden" }, 403);
  const notificationId = c.req.param("notificationId");
  let found: boolean;
  try {
    found = await markPlatformNotificationRead(c.env.PLATFORM_DB, { ...identity, notificationId });
  } catch (error) {
    if (error instanceof Error && error.message === "platform_notification_id_invalid") {
      return c.json({ error_code: "platform_notification_id_invalid" }, 400);
    }
    throw error;
  }
  if (!found) return c.json({ error_code: "notification_not_found" }, 404);
  return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
});

// Owner-only runtime distribution evidence. The analytics worker performs a second role and
// platform-secret check before querying the private agent-event dataset.
api.get("/analytics/runtime-economics", async (c) => {
  if (!c.env.ANALYTICS_WORKER) {
    return c.json({ error_code: "analytics_unavailable", message: "Analytics worker not configured" }, 503);
  }
  const url = new URL(c.req.url);
  url.pathname = "/metrics/runtime-economics";
  return proxyTo(
    c.env.ANALYTICS_WORKER,
    c.get("claims"),
    new Request(url, c.req.raw),
    c.env.PLATFORM_SECRET,
  );
});

// External-platform connectors (catalogue + connect flow) → agents worker.
api.all("/connectors/*", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/connectors", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));

// Federated template learning (promote / inherit shared skills) → agents worker.
api.all("/skills/*", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));
api.all("/templates/*", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));

// Multi-channel gateway connect flow (authenticated; the public inbound webhook is registered
// above, before the JWT gate) → agents worker.
api.all("/channels/:channel/connect", async (c) => proxyTo(c.env.AGENTS_WORKER, c.get("claims"), c.req.raw, c.env.PLATFORM_SECRET));


app.route("/v1/public", publicApi);
app.route("/v1", api);

export { app };

// ── Error handler ────────────────────────────────────────────────────────────
app.onError((err, c) => {
  const reqId = c.get("requestId") ?? "unknown";
  return errorResponse(err, reqId);
});

app.notFound((c) => {
  return c.json(
    { error_code: "not_found", message: "Route not found", request_id: c.get("requestId") },
    404
  );
});

export default traceHandlers({
  fetch: app.fetch,
}) satisfies ExportedHandler<Env>;
