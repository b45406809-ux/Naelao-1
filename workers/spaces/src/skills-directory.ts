import { upgradeInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
/** H3: forward a Space's skills-directory read to the agents worker, which resolves the template and
 *  the installed badges. The caller (index.ts) has already passed requireSpaceMembership for this
 *  Space; the tenant comes from the verified internal identity, never from the query. */
export async function forwardSkillsDirectory(input: {
  agents: { fetch(request: Request): Promise<Response> } | undefined;
  platformSecret: string;
  tenantId: string;
  spaceId: string;
  mint: (secret: string, tenantId: string) => Promise<string>;
}): Promise<Response> {
  if (!input.agents) return Response.json({ error_code: "unavailable", message: "Agents worker not bound" }, { status: 503 });
  const url = `http://agents/skills/directory?space_id=${encodeURIComponent(input.spaceId)}`;
  return traced(input.agents).fetch(await upgradeInternalRequest(new Request(url, {
    method: "GET",
    headers: {
      "x-naelao-tenant-id": input.tenantId,
      "x-naelao-internal-token": await input.mint(input.platformSecret, input.tenantId),
    },
  }), input.platformSecret));
}
