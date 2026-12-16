// D14-04: shell curl egress goes through the unified guardedFetch (purpose "shell"): URL authorization, pinned DNS,
// redirect re-authorization, DLP on the outbound URL and body, and size and time limits. A request with a body or
// credentials needs a Space grant (R-D14-2). Spec: docs/specs/naelao-master-spec.md lines 5695-5696 (D14-04).
import { guardedFetch, type SocketConnector, type SpaceEgressPolicy } from "@naelao/security";

/** Default Space policy for shell curl: public GET is open; a body or credentials need a grant (none by default). */
export const SHELL_EGRESS_POLICY: SpaceEgressPolicy = { allowedHosts: [] };

export interface ShellEgressDeps {
  /** Pinned socket factory (Cloudflare `connect` in a worker, a fake in tests). */
  connector: SocketConnector;
  policy?: SpaceEgressPolicy;
  dnsFetch?: typeof fetch;
}

export function createShellEgress(deps: ShellEgressDeps): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const sendsBody = request.method !== "GET" && request.method !== "HEAD";
    const body = sendsBody ? await request.arrayBuffer() : undefined;
    return guardedFetch(
      request.url,
      { method: request.method, headers: request.headers, ...(body && body.byteLength ? { body } : {}) },
      {
        purpose: "shell",
        policy: deps.policy ?? SHELL_EGRESS_POLICY,
        connector: deps.connector,
        ...(deps.dnsFetch ? { dnsFetch: deps.dnsFetch } : {}),
      }
    );
  };
}
