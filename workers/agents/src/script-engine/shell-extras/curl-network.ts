/**
 * Network config that enables just-bash's built-in `curl` and routes every request through Naelao's guarded egress.
 *
 * How just-bash 3.6.1 behaves (read from dist/bundle/browser.js, `createSecureFetch`):
 *  - `guarded-fetch` (DNS resolution + connect-time IP pinning) is only loaded in the Node build; in the browser
 *    entry the loader is `null`, so no `node:dns` is ever touched.
 *  - With the loader missing and `denyPrivateRanges` true, every request throws "DNS pinning unavailable for private
 *    IP enforcement". `denyPrivateRanges` defaults to `typeof process !== "undefined"`, which is TRUE in a Worker with
 *    nodejs_compat. We therefore set `denyPrivateRanges: false`; the request then goes straight to `_fetch`.
 *  - Consequence: just-bash itself no longer rejects private/loopback literal hosts or resolves DNS. SSRF defence is
 *    entirely the `egress` function's job (Naelao's guarded egress must resolve/validate host and redirects). Redirects
 *    are still followed by just-bash hop by hop, each hop going through `egress` again (we pass `redirect: "manual"`).
 */
import type { NetworkConfig } from "just-bash/browser";

export const CURL_MAX_REDIRECTS = 5;
export const CURL_TIMEOUT_MS = 30_000;
export const CURL_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export function createCurlNetwork(egress: (request: Request) => Promise<Response>): NetworkConfig {
  const guardedFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, { ...init, redirect: "manual" });
    return egress(request);
  }) as typeof fetch;
  return {
    dangerouslyAllowFullInternetAccess: true,
    denyPrivateRanges: false,
    maxRedirects: CURL_MAX_REDIRECTS,
    timeoutMs: CURL_TIMEOUT_MS,
    maxResponseSize: CURL_MAX_RESPONSE_BYTES,
    _fetch: guardedFetch,
  };
}
