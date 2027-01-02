/**
 * The owner's switch between two add-ons in one Project (master spec Part 37). Off stops the reading add-on's screens
 * from reading the other's tables, and takes its pages off the other's members' site. Both stay added and keep their
 * rows. Sharing is on until turned off, because adding the reader is what approved it.
 */
import type { Context, Hono } from "hono";
import { requireInternalHmac } from "@naelao/http";
import { writeAudit } from "@naelao/security";
import type { Env } from "../index.js";
import { projectExtensions, type ProjectExtension } from "../project-extensions.js";
import { requireSpaceMembership } from "../space-auth.js";

type Ctx = Context<{ Bindings: Env }>;
type ProjectGate = (c: Ctx, spaceId: string, projectId: string) => Promise<Response | null>;

const EXTENSION_ID = /^[a-z][a-z0-9._-]{1,63}$/;
// Under the installation's own folder, so removing the add-on or the Space removes it.
const offPath = (tenantId: string, spaceId: string, installationId: string, source: string) =>
  `public-sites-data/${tenantId}/${spaceId}/${installationId}/sharing-off/${source}`;

export const sharingIsOff = async (env: Env, tenantId: string, spaceId: string, installationId: string, source: string) =>
  Boolean(await env.SCRIPTS_R2?.get(offPath(tenantId, spaceId, installationId, source)));

/** The add-ons this one shares data with: those its screens read from, and any whose members' site it adds pages to. */
function sourcesOf(item: ProjectExtension, all: ProjectExtension[]): string[] {
  const sources = new Set(item.reads);
  if (item.capabilities.includes("extension.member.pages"))
    for (const other of all) if (other.capabilities.includes("extension.member.site")) sources.add(other.extensionId);
  sources.delete(item.extensionId);
  return [...sources].sort();
}

export function registerExtensionSharingRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  const path = "/spaces/:spaceId/projects/:projectId/extensions/:installationId/sharing";
  app.use(path, requireInternalHmac(c => (c as unknown as Ctx).env.PLATFORM_SECRET ?? ""));
  app.use(path, requireSpaceMembership({ GET: "admin", PUT: "admin" }));
  const open = async (c: Ctx) => {
    const spaceId = c.req.param("spaceId") ?? "", projectId = c.req.param("projectId") ?? "", installationId = c.req.param("installationId") ?? "";
    const denied = await manageable(c, spaceId, projectId);
    if (denied) return denied;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!c.env.SCRIPTS_R2 || !tenantId) return c.json({ error_code: "extension_sharing_unavailable" }, 503);
    const all = await projectExtensions(c.env, tenantId, spaceId, projectId);
    const item = all.find(entry => entry.installationId === installationId);
    // A paused add-on shares nothing, so it has no switches until it is on again.
    return { tenantId, spaceId, installationId, sources: item ? sourcesOf(item, all) : [] };
  };

  app.get(path, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId } = here;
    c.header("cache-control", "no-store");
    return c.json({ sources: await Promise.all(here.sources.map(async source => ({ source, on: !await sharingIsOff(c.env, tenantId, spaceId, installationId, source) }))) });
  });

  app.put(path, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId } = here;
    const body = await c.req.json<{ source?: unknown; on?: unknown }>().catch(() => ({} as { source?: unknown; on?: unknown }));
    const source = String(body.source ?? "");
    if (!EXTENSION_ID.test(source) || !here.sources.includes(source) || typeof body.on !== "boolean")
      return c.json({ error_code: "extension_sharing_not_found" }, 404);
    const key = offPath(tenantId, spaceId, installationId, source);
    if (body.on) await c.env.SCRIPTS_R2!.delete(key);
    else await c.env.SCRIPTS_R2!.put(key, "off");
    await writeAudit(c.env.PLATFORM_DB, { tenantId, eventType: "extension_sharing_changed", actorId: c.req.header("x-naelao-user-id") || "unknown",
      resourceType: "extension_installation", resourceId: installationId, action: body.on ? "sharing_on" : "sharing_off", metadata: { source } });
    return c.json({ source, on: body.on });
  });
}
