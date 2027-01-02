// Showing an app that runs on a project's cloud computer (canvas "Web preview").
//
// The app is someone's own code, so its pages are served from an address of their own (workers/preview),
// never from Naelao's. A person who may open the project gets a link that holds for a few minutes; the link
// is the whole permission, because a sandboxed page has no cookies of its own to carry one.
import { mintInternalToken, upgradeInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import { sandboxInstanceName } from "./script-engine/sandbox-routing.js";

export const PREVIEW_LINK_MS = 10 * 60_000;
export interface PreviewScope { tenantId: string; spaceId: string; projectId: string; actorId: string }

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const decode = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const key = (secret: string) => crypto.subtle.importKey("raw", new TextEncoder().encode("app-preview.v1." + secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function signPreview(secret: string, scope: PreviewScope, now = Date.now()): Promise<string> {
  const body = encode(new TextEncoder().encode(JSON.stringify([scope.tenantId, scope.spaceId, scope.projectId, scope.actorId, now + PREVIEW_LINK_MS])));
  return `${body}.${encode(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(body))))}`;
}

export async function readPreview(secret: string, token: string, now = Date.now()): Promise<PreviewScope | null> {
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  try {
    if (!await crypto.subtle.verify("HMAC", await key(secret), decode(mac), new TextEncoder().encode(body))) return null;
    const [tenantId, spaceId, projectId, actorId, expires] = JSON.parse(new TextDecoder().decode(decode(body))) as [string, string, string, string, number];
    return expires > now ? { tenantId, spaceId, projectId, actorId } : null;
  } catch { return null; }
}

/** One request to the project's computer about its app. It never starts the computer. */
export interface AppComputers { idFromName(name: string): DurableObjectId; get(id: DurableObjectId): { fetch(request: Request): Promise<Response> } }
export async function askApp(namespace: AppComputers, secret: string, scope: PreviewScope, path: string, init: RequestInit = {}): Promise<Response> {
  const name = sandboxInstanceName(scope.spaceId, scope.projectId);
  const headers = new Headers(init.headers);
  headers.set("x-naelao-container-scope", JSON.stringify({ ...scope, agentId: "app-preview", runId: "app-preview", executionId: crypto.randomUUID(), timeoutMs: 30_000, deadline: Date.now() + 30_000 }));
  headers.set("x-naelao-runtime-object-name", name);
  headers.set("x-naelao-tenant-id", scope.tenantId);
  headers.set("x-naelao-internal-token", await mintInternalToken(secret, scope.tenantId));
  const request = new Request(`http://sandbox${path}`, { ...init, headers });
  return traced(namespace.get(namespace.idFromName(name))).fetch(await upgradeInternalRequest(request, secret));
}

/** Headers an app may not set on the preview address, and the ones that keep its page boxed in wherever it is opened. */
export function boxed(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const name of ["set-cookie", "content-security-policy-report-only", "clear-site-data", "service-worker-allowed", "strict-transport-security"]) headers.delete(name);
  headers.set("content-security-policy", "sandbox allow-scripts allow-forms");
  // Assets asked for from the site's root carry the page's own address, which holds the link.
  headers.set("referrer-policy", "same-origin");
  headers.set("access-control-allow-origin", "*");
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex");
  return new Response(response.body, { status: response.status, headers });
}
