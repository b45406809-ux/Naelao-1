import type { Hono } from "hono";
import { requireInternalHmac } from "@naelao/http";
import type { Env } from "../index.js";
import { reconcileStuckSpaces } from "../space-reconciler.js";
import { reconcileProductAuthEmailOutbox } from "../product-auth-email-reconciler.js";

interface ReconcileBody {
  dry_run?: unknown;
  older_than_minutes?: unknown;
  stale_hours?: unknown;
  limit?: unknown;
  all_tenants?: unknown;
}

/**
 * Operator reconcilers (NQA06, D-021/D-022). Same guard as the other /internal routes: a per-tenant
 * HMAC minted from PLATFORM_SECRET. The scope is the header tenant; `all_tenants:true` is honoured
 * only for the platform (dashboard) tenant. Dry-run is the default; only `dry_run:false` mutates.
 */
export function registerInternalReconcileRoutes(app: Hono<{ Bindings: Env }>) {
  app.use("/internal/reconcile/*", requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET));

  async function scope(c: { req: { header(n: string): string | undefined; json(): Promise<unknown> }; env: Env }) {
    const body = await c.req.json().catch(() => ({})) as ReconcileBody;
    const tenant = c.req.header("x-naelao-tenant-id") ?? "";
    const platform = !!c.env.NAELAO_DASHBOARD_TENANT_ID && tenant === c.env.NAELAO_DASHBOARD_TENANT_ID;
    const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
    return {
      dryRun: body.dry_run !== false,
      tenantId: body.all_tenants === true && platform ? null : tenant,
      olderThanMinutes: num(body.older_than_minutes),
      staleHours: num(body.stale_hours),
      limit: num(body.limit),
      allTenantsDenied: body.all_tenants === true && !platform,
    };
  }

  app.post("/internal/reconcile/spaces", async (c) => {
    const s = await scope(c);
    if (s.allTenantsDenied) return c.json({ error_code: "all_tenants_forbidden" }, 403);
    if (!s.dryRun && !c.env.PROVISION_QUEUE) return c.json({ error_code: "provisioning_unavailable" }, 503);
    const report = await reconcileStuckSpaces(c.env.PLATFORM_DB, c.env.PROVISION_QUEUE, {
      dryRun: s.dryRun, tenantId: s.tenantId, olderThanMinutes: s.olderThanMinutes, limit: s.limit,
    });
    return c.json({ report }, 200, { "cache-control": "no-store" });
  });

  app.post("/internal/reconcile/auth-email-outbox", async (c) => {
    const s = await scope(c);
    if (s.allTenantsDenied) return c.json({ error_code: "all_tenants_forbidden" }, 403);
    const report = await reconcileProductAuthEmailOutbox(c.env.PLATFORM_DB, {
      dryRun: s.dryRun, tenantId: s.tenantId, staleHours: s.staleHours, limit: s.limit,
    });
    return c.json({ report }, 200, { "cache-control": "no-store" });
  });
}
