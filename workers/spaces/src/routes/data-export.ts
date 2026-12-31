// 11.G2: a signed-in person's data exports and account deletion, under /spaces/:spaceId/product-users/me.
// The person is always the router-verified caller; a job is only ever found by its owner.
import { requireInternalHmac } from "@naelao/http";
import type { Context, Hono } from "hono";
import { DELETION_GRACE_MS, soleOwnedSpaces } from "../account-deletion.js";
import { type DataExportDeps, type DataExportEnv, type ExportJob } from "../data-export-job.js";
import { resolveEndUserSpaceRole } from "../space-auth.js";

export interface DataExportRouteDeps<E> extends DataExportDeps<E> {
  resolveProduct: (env: E, spaceId: string) => Promise<{ id: string; tenant_id: string } | null>;
}

export function registerDataExportRoutes<E extends DataExportEnv>(app: Hono<{ Bindings: E }>, deps: DataExportRouteDeps<E>): void {
  const base = "/spaces/:spaceId/product-users/me";
  for (const path of [`${base}/data-exports`, `${base}/data-exports/*`, `${base}/deletion`])
    app.use(path, requireInternalHmac((c) => (c as unknown as { env: E }).env.PLATFORM_SECRET));

  /** The verified person, or the refusal to send. */
  const caller = async (c: Context<{ Bindings: E }>) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const userId = c.req.header("x-naelao-user-id") ?? "";
    if (c.req.header("x-naelao-role") !== "product_end_user" || !tenantId || !userId) return c.json({ error_code: "not_an_end_user" }, 404);
    const root = await deps.resolveProduct(c.env, spaceId);
    if (!root || root.tenant_id !== tenantId) return c.json({ error_code: "not_found" }, 404);
    const account = await c.env.PLATFORM_DB.prepare(
      "SELECT deleted_at, erasure_started_at FROM product_end_users WHERE product_space_id = ? AND end_user_id = ?",
    ).bind(root.id, userId).first<{ deleted_at: string | null; erasure_started_at: string | null }>();
    if (!account) return c.json({ error_code: "not_found" }, 404);
    if (account.deleted_at || account.erasure_started_at) return c.json({ error_code: "product_user_erasure_started" }, 410);
    return { spaceId, tenantId, userId, productId: root.id };
  };
  const role = (c: Context<{ Bindings: E }>, spaceId: string, userId: string, tenantId: string) =>
    resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, userId, tenantId);
  const shown = (job: ExportJob) => ({ id: job.id, scope: job.scope, space_id: job.space_id, status: job.status,
    size_bytes: job.size_bytes, created_at: job.created_at, expires_at: job.expires_at });

  app.post(`${base}/data-exports`, async (c) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    const body = await c.req.json<{ scope?: unknown }>().catch(() => ({} as { scope?: unknown }));
    const scope = body.scope ?? "user";
    if (scope !== "user" && scope !== "space") return c.json({ error_code: "bad_request" }, 400);
    const held = await role(c, who.spaceId, who.userId, who.tenantId);
    if (scope === "space" && held !== "admin" && held !== "owner") return c.json({ error_code: "forbidden", message: "Only a Space admin can export the Space" }, 403);
    // A personal export hangs off the Product root, so it does not depend on the Space it was asked from.
    const spaceId = scope === "space" ? who.spaceId : who.productId;
    const recent = await c.env.PLATFORM_DB.prepare("SELECT COUNT(*) AS n FROM data_export_jobs WHERE tenant_id = ? AND end_user_id = ? AND created_at > ?")
      .bind(who.tenantId, who.userId, new Date(Date.now() - 86_400_000).toISOString()).first<{ n: number }>();
    if ((recent?.n ?? 0) >= 5) return c.json({ error_code: "export_limit_reached", message: "Five exports a day is the limit" }, 429);
    const id = crypto.randomUUID();
    const made = await c.env.PLATFORM_DB.prepare(
      `INSERT OR IGNORE INTO data_export_jobs (id, tenant_id, product_space_id, space_id, end_user_id, scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, who.tenantId, who.productId, spaceId, who.userId, scope, new Date().toISOString()).run();
    if (!made.meta.changes) return c.json({ error_code: "export_already_running" }, 409);
    // Built by the cron (sweepDataExports): a large export outlives the time a request may keep running.
    return c.json({ id, status: "queued" }, 202);
  });

  app.get(`${base}/data-exports`, async (c) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    const { results } = await c.env.PLATFORM_DB.prepare(
      "SELECT * FROM data_export_jobs WHERE tenant_id = ? AND product_space_id = ? AND end_user_id = ? ORDER BY created_at DESC LIMIT 10",
    ).bind(who.tenantId, who.productId, who.userId).all<ExportJob>();
    return c.json({ data: results.map(shown) }, 200, { "cache-control": "private, no-store" });
  });

  app.get(`${base}/data-exports/:exportId/download`, async (c) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    const job = await c.env.PLATFORM_DB.prepare(
      "SELECT * FROM data_export_jobs WHERE id = ? AND tenant_id = ? AND product_space_id = ? AND end_user_id = ?",
    ).bind(c.req.param("exportId") ?? "", who.tenantId, who.productId, who.userId).first<ExportJob>();
    if (!job) return c.json({ error_code: "not_found" }, 404);
    if (job.status === "expired" || (job.expires_at && Date.parse(job.expires_at) <= Date.now())) return c.json({ error_code: "export_expired" }, 410);
    if (job.status !== "ready" || !job.r2_key) return c.json({ error_code: "export_not_ready" }, 409);
    if (job.scope === "space") {
      const held = await role(c, job.space_id, who.userId, who.tenantId);
      if (held !== "admin" && held !== "owner") return c.json({ error_code: "forbidden" }, 403);
    }
    const object = await c.env.EXPORTS_BUCKET.get(job.r2_key);
    if (!object) return c.json({ error_code: "export_expired" }, 410);
    return new Response(object.body, { headers: {
      "content-type": "application/zip", "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="naelao-export-${job.created_at.slice(0, 10)}.zip"`,
    } });
  });

  const deletion = (c: Context<{ Bindings: E }>, tenantId: string, productId: string, userId: string) => c.env.PLATFORM_DB.prepare(
    "SELECT status, requested_at, execute_after FROM account_deletions WHERE tenant_id = ? AND product_space_id = ? AND end_user_id = ?",
  ).bind(tenantId, productId, userId).first<{ status: string; requested_at: string; execute_after: string }>();

  app.get(`${base}/deletion`, async (c) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    return c.json((await deletion(c, who.tenantId, who.productId, who.userId)) ?? { status: "none" }, 200, { "cache-control": "private, no-store" });
  });

  app.post(`${base}/deletion`, async (c) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    const sole = await soleOwnedSpaces(c.env.PLATFORM_DB, who.tenantId, who.userId);
    if (sole.length) return c.json({ error_code: "sole_space_owner", spaces: sole,
      message: "You are the only owner of a Space that has other members. Make someone else an owner first." }, 409);
    const now = Date.now();
    // Asking again never moves the date of a deletion that is already waiting.
    await c.env.PLATFORM_DB.prepare(
      `INSERT INTO account_deletions (product_space_id, end_user_id, tenant_id, status, requested_at, execute_after) VALUES (?, ?, ?, 'scheduled', ?, ?)
       ON CONFLICT (product_space_id, end_user_id) DO UPDATE SET status = 'scheduled', requested_at = excluded.requested_at,
         execute_after = excluded.execute_after, next_attempt_at = NULL, attempts = 0, completed_at = NULL
       WHERE account_deletions.status IN ('cancelled','completed')`,
    ).bind(who.productId, who.userId, who.tenantId, new Date(now).toISOString(), new Date(now + DELETION_GRACE_MS).toISOString()).run();
    return c.json(await deletion(c, who.tenantId, who.productId, who.userId), 202);
  });

  app.delete(`${base}/deletion`, async (c) => {
    const who = await caller(c);
    if (who instanceof Response) return who;
    const result = await c.env.PLATFORM_DB.prepare(
      "UPDATE account_deletions SET status = 'cancelled' WHERE tenant_id = ? AND product_space_id = ? AND end_user_id = ? AND status = 'scheduled'",
    ).bind(who.tenantId, who.productId, who.userId).run();
    return result.meta.changes ? c.json({ status: "cancelled" }) : c.json({ error_code: "deletion_not_cancellable" }, 409);
  });
}
