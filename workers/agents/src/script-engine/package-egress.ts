import { WorkerEntrypoint } from "cloudflare:workers";
import { traceClass } from "@naelao/tracing";

/** Package hosts reachable from the Tier-6 tool container. Keep this list exact:
 * redirects are returned to the container and must match another intercepted host. */
export const TRUSTED_PACKAGE_HOSTS = [
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "index.crates.io",
  "static.crates.io",
  "github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
] as const;

export function isTrustedPackageUrl(input: string | URL): boolean {
  try {
    const url = input instanceof URL ? input : new URL(input);
    return url.protocol === "https:" && (url.port === "" || url.port === "443") && !url.username && !url.password && TRUSTED_PACKAGE_HOSTS.includes(url.hostname as typeof TRUSTED_PACKAGE_HOSTS[number]);
  } catch {
    return false;
  }
}

/** Spec Part 29: these sites are for downloading. Anything that writes, and any address that could carry a
 * message out, is refused: a push is git-receive-pack (a clone or fetch is git-upload-pack), publishing is
 * PUT or POST, and no download needs a query string except git's and GitHub's signed asset links. */
export function isPackageDownload(request: Request): boolean {
  if (!isTrustedPackageUrl(request.url)) return false;
  const url = new URL(request.url);
  const signedAsset = url.hostname === "objects.githubusercontent.com";
  if (url.pathname.length + url.search.length > (signedAsset ? 4096 : 1024)) return false;
  if (request.method === "POST")
    return url.hostname === "github.com" && !url.search && /^\/[\w.-]+\/[\w.-]+\/git-upload-pack$/.test(url.pathname);
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (!url.search || signedAsset) return true;
  return url.hostname === "github.com" && url.pathname.endsWith("/info/refs") && url.search === "?service=git-upload-pack";
}

/** Direct, uncached forwarding for exact package-source hosts. Cloudflare's container
 * interception supplies the network boundary; redirects are left for the container to
 * follow, so a redirect to any unlisted host remains blocked by enableInternet:false. */
export class PackageEgress extends WorkerEntrypoint {
  async fetch(request: Request): Promise<Response> {
    if (!isPackageDownload(request)) return new Response("only package downloads are allowed", { status: 403 });
    return fetch(request, { redirect: "manual" });
  }
}
traceClass(PackageEgress);
