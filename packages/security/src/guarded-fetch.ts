import { scanAndScrubEgress } from "./dlp.js";
import {
  EgressPolicyError,
  normalizeAllowedHosts,
  type SpaceEgressPolicy,
} from "./egress-policy.js";
import { fetchPinned, type SocketConnector } from "./pinned-fetch.js";
import { isPrivateNetworkAddress, resolveHostnameIps } from "./ssrf.js";

/**
 * D14.M3.1 unified egress. Every outbound request from model-driven code is meant to pass through here:
 * authorize the URL (scheme, port, credentials, Space grant), resolve DNS once and fail closed, connect to the
 * pinned address that passed the check, re-authorize every redirect hop, run DLP on the outbound URL and body,
 * and enforce redirect, response-size and time limits.
 *
 * Spec: docs/specs/naelao-master-spec.md lines 5525-5535 (D14.M3.1) and 5536-5538 (R-D14-2 default policy).
 */

export type EgressPurpose =
  | "shell"
  | "fetch_page"
  | "browser"
  | "mcp"
  | "webhook"
  | "email_webhook"
  | "internal";

export interface GuardedFetchOptions {
  /** Caller label for audit. It does not change the decision, so every purpose gets the same checks. */
  purpose: EgressPurpose;
  policy: SpaceEgressPolicy;
  /** Socket factory used to connect to the pinned address (Cloudflare `connect` in workers, a fake in tests). */
  connector: SocketConnector;
  /** DNS-over-HTTPS fetch used for hostname resolution. Defaults to the global fetch. */
  dnsFetch?: typeof fetch;
  /** Whole-operation deadline, covering DNS, connect, request and response. Default 30 s. */
  timeoutMs?: number;
  /** Maximum followed redirects. Default 5 (matches CURL_MAX_REDIRECTS). */
  maxRedirects?: number;
  /** Response body cap in bytes. Default 10 MiB. */
  maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const CREDENTIAL_HEADER =
  /^(?:authorization|proxy-authorization|cookie|x-api-key|api-key)$|(?:^|[-_])(?:token|secret|password|key)(?:[-_]|$)/i;

function hasCredentialHeader(headers: Headers): boolean {
  for (const name of headers.keys()) if (CREDENTIAL_HEADER.test(name)) return true;
  return false;
}

/**
 * Scheme, port, credential, literal-address and Space-grant checks. Runs before any DNS lookup, so a denied URL
 * never causes a resolver query or a socket.
 */
function authorizeHop(url: URL, needsGrant: boolean, policy: SpaceEgressPolicy): string {
  const secure = url.protocol === "https:";
  if (!secure && !(url.protocol === "http:" && policy.allowHttp === true)) {
    throw new EgressPolicyError("scheme_denied", "Only approved HTTPS destinations are allowed");
  }
  if (url.username || url.password) {
    throw new EgressPolicyError("invalid_url", "Destination URL credentials are not allowed");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const port = url.port || (secure ? "443" : "80");
  if ((secure && port !== "443") || (!secure && port !== "80")) {
    throw new EgressPolicyError("port_denied", "Destination port is not allowed");
  }
  // A grant never overrides the network block, so this runs before the grant check.
  if (!host || isPrivateNetworkAddress(host)) {
    throw new EgressPolicyError("network_denied", "Destination resolves to a prohibited or unverified network");
  }
  if (needsGrant && !new Set(normalizeAllowedHosts(policy.allowedHosts)).has(host)) {
    throw new EgressPolicyError("host_not_granted", "Destination host is not approved for this space");
  }
  return host;
}

/**
 * Resolve once and return the addresses that will be pinned. Any private answer, an empty answer or a DNS failure
 * denies the request.
 */
async function resolvePublicAddresses(host: string, dnsFetch: typeof fetch): Promise<string[]> {
  const literal = IPV4_LITERAL.test(host) || host.includes(":");
  let addresses: string[];
  if (literal) {
    addresses = [host.replace(/^\[|\]$/g, "")];
  } else {
    try {
      addresses = await resolveHostnameIps(host, dnsFetch);
    } catch {
      throw new EgressPolicyError("network_denied", "Destination DNS could not be verified");
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateNetworkAddress)) {
    throw new EgressPolicyError("network_denied", "Destination resolves to a prohibited or unverified network");
  }
  return addresses;
}

async function runGuardedFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: GuardedFetchOptions,
  signal: AbortSignal
): Promise<Response> {
  const dnsFetch = options.dnsFetch ?? fetch;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let request: Request;
  try {
    request = new Request(input, { ...init, redirect: "manual" });
  } catch {
    // The Request constructor rejects URL-embedded credentials and malformed URLs with a plain TypeError.
    throw new EgressPolicyError("invalid_url", "Destination URL is invalid");
  }
  const method = request.method.toUpperCase();
  const safeMethod = method === "GET" || method === "HEAD";
  const bodyBytes = safeMethod ? new Uint8Array() : new Uint8Array(await request.arrayBuffer());
  const headers = new Headers(request.headers);
  const credentialed = hasCredentialHeader(headers);
  // Public-web GET is open; anything with a body, a non-GET method or credentials needs a Space grant (R-D14-2).
  const needsGrant = !safeMethod || bodyBytes.byteLength > 0 || credentialed;

  // DLP: the outbound URL and body are scanned, and a finding blocks the request before any socket opens.
  const bodyText = bodyBytes.byteLength ? new TextDecoder().decode(bodyBytes) : "";
  scanAndScrubEgress({ url: request.url, body: bodyText }, "block", { strict: true });

  let current = new URL(request.url);
  let redirects = 0;
  for (;;) {
    const host = authorizeHop(current, needsGrant, options.policy);
    const addresses = await resolvePublicAddresses(host, dnsFetch);
    const hopInit: RequestInit = { method, headers, signal };
    if (bodyBytes.byteLength) hopInit.body = bodyBytes;
    const hop = new Request(current, hopInit);
    const response = await fetchPinned(hop, {}, options.connector, {
      resolvedAddresses: addresses,
      maxResponseBytes,
      timeoutMs,
    });

    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) return response;
    // Redirects are followed only for body-less reads. A 3xx to a write is returned to the caller unfollowed.
    if (!safeMethod) return response;
    if (redirects >= maxRedirects) {
      throw new EgressPolicyError("redirect_limit", "Too many redirects");
    }
    const next = new URL(location, current);
    // Credentials never leave their origin, even toward another granted host.
    if (credentialed && next.origin !== current.origin) {
      throw new EgressPolicyError(
        "host_not_granted",
        "Cross-origin redirects are not allowed for authenticated requests"
      );
    }
    redirects += 1;
    current = next;
  }
}

/**
 * Egress entry point. Throws EgressPolicyError for policy, network and limit denials, EgressDlpBlockError for DLP
 * findings, and the underlying error for transport failures.
 */
export async function guardedFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: GuardedFetchOptions
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Racing the whole operation covers a socket whose reads never settle, which a socket abort alone may not end.
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      deadline.abort();
      reject(new EgressPolicyError("timeout", "Outbound request timed out"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      runGuardedFetch(input, init, options, deadline.signal),
      expired,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
