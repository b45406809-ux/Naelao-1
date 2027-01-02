/**
 * What an installed extension may send or change (spec Part 36 B): an owner or admin sees each declared action, what it
 * asked lately, and may let it go without asking up to a number a day. Requests themselves are answered in Approvals.
 */
import type { Context, Hono } from "hono";
import { readBoundedRequestBytes, requireInternalHmac } from "@naelao/http";
import type { Env } from "../index.js";
import { requireSpaceMembership } from "../space-auth.js";
import { installation } from "./extension-forms.js";

type Ctx = Context<{ Bindings: Env }>;
type ProjectGate = (c: Ctx, spaceId: string, projectId: string) => Promise<Response | null | undefined>;
interface Entry { id: string; app: string; purpose: string; changes?: string[] }

export function registerExtensionChangeRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  const base = "/spaces/:spaceId/projects/:projectId/extensions/:installationId/changes";
  app.use(base, requireInternalHmac(c => (c as unknown as Ctx).env.PLATFORM_SECRET ?? ""));
  app.use(base, requireSpaceMembership({ GET: "admin", PUT: "admin" }));

  const open = async (c: Ctx) => {
    if (c.env.EXTENSION_APPS_ENABLED !== "true") return c.json({ error_code: "extension_apps_unavailable" }, 404);
    const spaceId = c.req.param("spaceId") ?? "", projectId = c.req.param("projectId") ?? "", installationId = c.req.param("installationId") ?? "";
    const denied = await manageable(c, spaceId, projectId);
    if (denied) return denied;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId || !/^[A-Za-z0-9._:-]{1,768}$/.test(installationId)) return c.json({ error_code: "space_not_found" }, 404);
    const response = await installation(c.env, tenantId, spaceId, installationId);
    const value = response.ok ? await response.json<{ instance?: { tenant_id?: string; space_id?: string; project_id?: string | null; status?: string };
      manifest?: { bundle?: { apps?: Entry[] } } }>() : null;
    if (value?.instance?.tenant_id !== tenantId || value.instance.space_id !== spaceId || value.instance.project_id !== projectId
      || value.instance.status !== "active") return c.json({ error_code: "extension_installation_unavailable" }, 404);
    const declared = (value.manifest?.bundle?.apps ?? []).flatMap(entry => (entry.changes ?? []).map(action => ({ entry_id: entry.id, app: entry.app, purpose: entry.purpose, action })));
    return { tenantId, spaceId, installationId, declared };
  };

  app.get(base, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, declared } = here;
    const [allowances, recent] = await Promise.all([
      c.env.PLATFORM_DB.prepare("SELECT entry_id, action, per_day FROM extension_app_allowances WHERE tenant_id=? AND space_id=? AND installation_id=?")
        .bind(tenantId, spaceId, installationId).all<{ entry_id: string; action: string; per_day: number }>(),
      c.env.PLATFORM_DB.prepare(`SELECT request_id, action, summary, status, created_at FROM extension_app_changes
        WHERE tenant_id=? AND space_id=? AND installation_id=? ORDER BY created_at DESC LIMIT 10`).bind(tenantId, spaceId, installationId).all(),
    ]);
    c.header("cache-control", "no-store");
    return c.json({ actions: declared.map(item => ({ ...item,
      per_day: allowances.results?.find(row => row.entry_id === item.entry_id && row.action === item.action)?.per_day ?? 0 })),
      recent: recent.results ?? [] });
  });

  app.put(base, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, declared } = here;
    let body: { entry_id?: unknown; action?: unknown; per_day?: unknown } = {};
    try { body = JSON.parse(new TextDecoder().decode(await readBoundedRequestBytes(c.req.raw, 2 * 1024))); } catch { /* refused below */ }
    const found = declared.find(item => item.entry_id === body.entry_id && item.action === body.action);
    const perDay = body.per_day;
    if (!found || !Number.isSafeInteger(perDay) || (perDay as number) < 0 || (perDay as number) > 100)
      return c.json({ error_code: "extension_change_allowance_invalid" }, 400);
    const userId = c.req.header("x-naelao-user-id") ?? "";
    if (perDay === 0) await c.env.PLATFORM_DB.prepare("DELETE FROM extension_app_allowances WHERE tenant_id=? AND space_id=? AND installation_id=? AND entry_id=? AND action=?")
      .bind(tenantId, spaceId, installationId, found.entry_id, found.action).run();
    else await c.env.PLATFORM_DB.prepare(`INSERT INTO extension_app_allowances (tenant_id,space_id,installation_id,entry_id,action,per_day,set_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,space_id,installation_id,entry_id,action) DO UPDATE SET per_day=excluded.per_day,set_by=excluded.set_by,updated_at=excluded.updated_at`)
      .bind(tenantId, spaceId, installationId, found.entry_id, found.action, perDay, userId, new Date().toISOString()).run();
    return c.json({ entry_id: found.entry_id, action: found.action, per_day: perDay });
  });
}
