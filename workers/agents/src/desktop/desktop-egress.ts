import { WorkerEntrypoint } from "cloudflare:workers";
import { isPrivateNetworkAddress, resolveHostnameIps } from "@naelao/security";
import { traceClass } from "@naelao/tracing";

/** Every `workers.dev` name is refused: our own staging services live there. */
const REFUSED_SUFFIXES = [".workers.dev", ".cloudflareaccess.com"];

/** The cloud desktop may open public websites and nothing else. Each redirect comes back through here, because
 * redirects are handed to the browser rather than followed. */
export async function refusedDesktopRequest(url: URL, resolve: (host: string) => Promise<string[]> = resolveHostnameIps): Promise<string | null> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (url.protocol !== "https:" && url.protocol !== "http:") return "only web pages can be opened";
  if (url.port && url.port !== "443" && url.port !== "80") return "only the usual web ports can be used";
  if (url.username || url.password) return "addresses with a password in them are not allowed";
  if (isPrivateNetworkAddress(host) || REFUSED_SUFFIXES.some(suffix => host.endsWith(suffix))) return "private and internal addresses are not allowed";
  if (/^[\d.]+$/.test(host) || host.includes(":")) return null; // A public address written out: nothing to look up.
  const addresses = await resolve(host).catch(() => [] as string[]);
  if (!addresses.length || addresses.some(isPrivateNetworkAddress)) return "private and internal addresses are not allowed";
  return null;
}

export class DesktopEgress extends WorkerEntrypoint {
  async fetch(request: Request): Promise<Response> {
    const refused = await refusedDesktopRequest(new URL(request.url));
    if (refused) return new Response(`Blocked: ${refused}.`, { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    return fetch(request, { redirect: "manual" });
  }
}
traceClass(DesktopEgress);
