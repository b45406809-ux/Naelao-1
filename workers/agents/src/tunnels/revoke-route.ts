import type { Context } from "hono";
import { upgradeInternalRequest, verifyInternalRequest, mintInternalToken } from "@naelao/http";
import { namedTunnelStub } from "./host.js";
import type { AgentsEnv } from "../index.js";
import { traced } from "@naelao/tracing";

/** D16.M7: the spaces worker tells us a machine was revoked, and its open connection closes now. */
export async function revokeTunnelRoute(c: Context<{ Bindings: AgentsEnv }>): Promise<Response> {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId || !await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET)) return c.json({ error_code: "forbidden" }, 403);
  const body = await c.req.json<{ spaceId?: unknown; machineId?: unknown }>().catch(() => ({} as { spaceId?: unknown; machineId?: unknown }));
  if (typeof body.spaceId !== "string" || typeof body.machineId !== "string") return c.json({ error_code: "bad_request" }, 400);
  const stub = await namedTunnelStub(c.env, { tenantId, spaceId: body.spaceId, machineId: body.machineId });
  const response = await traced(stub).fetch(await upgradeInternalRequest(new Request("https://tunnel/revoke", {
    method: "POST", headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
  }), c.env.PLATFORM_SECRET));
  // A machine that never connected has nothing to close.
  return c.json({ closed: response.ok });
}
