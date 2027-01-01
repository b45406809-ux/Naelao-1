/**
 * partner — an approved partner's view of the clients who accepted them (master spec Part 33, 33.15). The same routes
 * any extension or API caller uses; Spaces checks that the person is this Space's owner or admin and that the Space
 * is an approved partner. A client's chats, files, memory and accounts are not readable by any of these.
 */
import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";

async function call(ctx: PrebuiltOpContext, method: string, path: string, body?: Record<string, unknown>): Promise<unknown> {
  const { spacesWorker, platformSecret, tenantId, spaceId, userId, callerRole } = ctx.env;
  if (!spacesWorker || !platformSecret) throw new Error("partner unavailable: spaces worker binding not configured");
  if (!userId) throw new Error("partner needs an acting person: ask the Space's owner or an admin");
  const response = await traced(spacesWorker).fetch(await signInternalRequest(new Request(`http://spaces-worker/spaces/${encodeURIComponent(spaceId)}/${path}`, {
    method,
    headers: {
      "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId,
      // Spaces reads a product user's real role from its own records, never from this header.
      "x-naelao-role": callerRole ?? "product_end_user",
      "x-naelao-internal-token": await mintInternalToken(platformSecret, tenantId),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), platformSecret));
  const result = await readBoundedResponseJson<{ error_code?: string }>(response, 512 * 1024).catch((): { error_code?: string } => ({}));
  if (!response.ok) throw new Error(`partner: ${result.error_code ?? `HTTP ${response.status}`}`);
  return result;
}

const linkPath = (args: Record<string, unknown>) => {
  const id = typeof args["client_id"] === "string" ? args["client_id"] : "";
  if (!/^pcl_[a-f0-9]{32}$/.test(id)) throw new Error("partner requires client_id from partner.clients");
  return `partner-clients/${id}`;
};

export const partner: PrebuiltScript = {
  name: "partner",
  description: "For an approved Naelao partner: see whether each client's scheduled work is running and what they have used, invite or remove a client, and set a client's monthly credit limit.",
  domain: "api",
  requires_tier: 2,
  operations: {
    "partner.clients": (_args, c) => call(c, "GET", "partner-clients"),
    "partner.invite": (args, c) => {
      const label = String(args["label"] ?? "").trim();
      if (!label) throw new Error("partner.invite requires label");
      // The client's problems are raised in this Project, so its event triggers hear them.
      const projectId = typeof args["project_id"] === "string" && args["project_id"] ? args["project_id"] : c.env.projectId;
      return call(c, "POST", "partner-clients", { label, ...(projectId ? { project_id: projectId } : {}) });
    },
    "partner.set_limit": (args, c) => {
      const credits = args["credits"] === null ? null : Number(args["credits"]);
      if (credits !== null && !(Number.isSafeInteger(credits) && credits > 0)) throw new Error("partner.set_limit requires credits: a whole number above 0, or null to remove it");
      return call(c, "PUT", `${linkPath(args)}/limit`, { credits });
    },
    "partner.remove": (args, c) => call(c, "DELETE", linkPath(args)),
  },
  paramHints: {
    "partner.clients": "no parameters. Each client's id, name, state, last good run, credits this month, limit and recent problems.",
    "partner.invite": "label (string, REQUIRED: the client's name). project_id (optional; this Project by default). Returns a code the client enters to accept.",
    "partner.remove": "client_id (REQUIRED). Ends the link: you stop seeing this client.",
    "partner.set_limit": "client_id (REQUIRED). credits (whole number, or null to remove the limit).",
  },
};
