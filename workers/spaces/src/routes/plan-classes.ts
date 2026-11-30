// Platform plan-class operator API (usage billing model v3). Reached as /v1/platform/plan-classes* through the router
// (builder/dashboard JWT; a team API key may read and preview only). Reading and previewing are open to any
// authenticated caller; editing needs the caller's tenant in PLATFORM_OPERATOR_ORG_IDS AND role owner/admin.
// POST sub-routes (archive, unarchive, preview) share one wildcard handler so the route table keeps a single POST
// pattern here (see the Hono note on /internal/space-types-record-install in index.ts).
import { requireInternalHmac } from "@naelao/http";
import { templatePlanOffers, validatePlanClass, validateTemplateBilling, type PlanClass } from "@naelao/billing-core";
import type { Context, Hono } from "hono";
import { invalidatePlanCatalogCache, loadStoredPlanClassRows, mergePlanCatalog, type StoredPlanClassRow } from "../plan-catalog.js";

export interface PlanClassRoutesEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  PLATFORM_OPERATOR_ORG_IDS?: string;
}

const MAX_BODY_BYTES = 64 * 1024;
const EDIT_ROLES = new Set(["owner", "admin"]);

export function canEditPlanClasses(env: Pick<PlanClassRoutesEnv, "PLATFORM_OPERATOR_ORG_IDS">, tenantId: string, role: string): boolean {
  const orgs = (env.PLATFORM_OPERATOR_ORG_IDS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  return !!tenantId && orgs.includes(tenantId) && EDIT_ROLES.has(role);
}

export type PlanClassEntry = PlanClass & { archived: boolean; revision: number; source: "seed" | "stored" };

async function readEntries(env: PlanClassRoutesEnv): Promise<{ classes: PlanClassEntry[]; rejected: { id: string; errors: string[] }[]; rows: StoredPlanClassRow[] }> {
  const rows = await loadStoredPlanClassRows(env);
  const merged = mergePlanCatalog(rows);
  const classes = Object.values(merged.catalog).map((cls): PlanClassEntry => {
    const stored = merged.storedIds.includes(cls.id);
    const row = rows.find((r) => r.id === cls.id);
    return { ...cls, archived: merged.archivedIds.includes(cls.id), revision: stored ? row?.revision ?? 1 : 0, source: stored ? "stored" : "seed" };
  });
  return { classes, rejected: merged.rejected, rows };
}

export function registerPlanClassRoutes<T extends PlanClassRoutesEnv>(app: Hono<{ Bindings: T }>): void {
  const base = "/platform/plan-classes";
  app.use(base, requireInternalHmac((c) => (c as unknown as { env: T }).env.PLATFORM_SECRET));
  app.use(`${base}/*`, requireInternalHmac((c) => (c as unknown as { env: T }).env.PLATFORM_SECRET));

  const identity = (c: Context<{ Bindings: T }>) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const role = c.req.header("x-naelao-role") ?? "";
    const userId = c.req.header("x-naelao-user-id") ?? "";
    return { tenantId, role, userId, canEdit: canEditPlanClasses(c.env, tenantId, role) };
  };
  const forbidden = (c: Context<{ Bindings: T }>) => c.json({ error_code: "forbidden", message: "Only platform operator owners and admins may edit plan classes" }, 403);
  const readJson = async (c: Context<{ Bindings: T }>): Promise<unknown | undefined> => {
    const text = await c.req.text().catch(() => "");
    if (!text || text.length > MAX_BODY_BYTES) return undefined;
    try { return JSON.parse(text); } catch { return undefined; }
  };

  app.get(base, async (c) => {
    const who = identity(c);
    try {
      const { classes, rejected } = await readEntries(c.env);
      return c.json({ classes, can_edit: who.canEdit, ...(rejected.length ? { rejected } : {}) });
    } catch { return c.json({ error_code: "plan_classes_unavailable" }, 503); }
  });

  app.get(`${base}/:classId/revisions`, async (c) => {
    const classId = c.req.param("classId");
    const rows = await c.env.PLATFORM_DB.prepare("SELECT revision, body_json, updated_by, updated_at FROM plan_class_revisions WHERE id = ? ORDER BY revision DESC LIMIT 100")
      .bind(classId).all<{ revision: number; body_json: string; updated_by: string | null; updated_at: string }>();
    return c.json({ class_id: classId, revisions: (rows.results ?? []).map((r) => {
      let body: unknown = null;
      try { body = JSON.parse(r.body_json); } catch { /* keep null */ }
      return { revision: r.revision, updated_by: r.updated_by, updated_at: r.updated_at, body };
    }) });
  });

  app.put(`${base}/:classId`, async (c) => {
    const who = identity(c);
    if (!who.canEdit) return forbidden(c);
    const classId = c.req.param("classId");
    const raw = await readJson(c);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error_code: "bad_request", message: "A plan class JSON body is required" }, 400);
    const body = raw as Record<string, unknown>;
    if (body.id !== undefined && body.id !== classId) return c.json({ error_code: "plan_class_invalid", errors: ["class id in the body must match the URL"] }, 400);
    const checked = validatePlanClass({ ...body, id: classId });
    if (!checked.ok) return c.json({ error_code: "plan_class_invalid", errors: checked.errors }, 400);
    const existing = await c.env.PLATFORM_DB.prepare("SELECT revision, archived FROM plan_classes WHERE id = ?").bind(classId).first<{ revision: number; archived: number }>();
    const revision = (existing?.revision ?? 0) + 1;
    const now = new Date().toISOString();
    const json = JSON.stringify(checked.planClass);
    await c.env.PLATFORM_DB.batch([
      c.env.PLATFORM_DB.prepare(
        "INSERT INTO plan_classes (id, revision, body_json, archived, updated_by, updated_at) VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, body_json = excluded.body_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
      ).bind(classId, revision, json, who.userId || null, now),
      c.env.PLATFORM_DB.prepare("INSERT INTO plan_class_revisions (id, revision, body_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)")
        .bind(classId, revision, json, who.userId || null, now),
    ]);
    invalidatePlanCatalogCache(c.env);
    return c.json({ ...checked.planClass, archived: existing?.archived === 1, revision, source: "stored" as const });
  });

  // POST /platform/plan-classes/preview | /:classId/archive | /:classId/unarchive
  app.post(`${base}/*`, async (c) => {
    const parts = new URL(c.req.url).pathname.split("/").filter(Boolean);
    const at = parts.indexOf("plan-classes");
    const rest = parts.slice(at + 1).map((p) => decodeURIComponent(p));
    if (rest.length === 1 && rest[0] === "preview") {
      const input = await readJson(c);
      const { classes } = await readEntries(c.env).catch(() => ({ classes: null }));
      if (!classes) return c.json({ error_code: "plan_classes_unavailable" }, 503);
      const offerable = Object.fromEntries(classes.filter((cls) => !cls.archived).map((cls) => [cls.id, cls]));
      const checked = validateTemplateBilling(input, offerable);
      if (!checked.ok) return c.json({ error_code: "template_billing_invalid", errors: checked.errors }, 400);
      const cls = offerable[checked.config.classId]!;
      return c.json({ billing: checked.config, plan_class: { id: cls.id, name: cls.name, description: cls.description }, offers: templatePlanOffers(checked.config, offerable) });
    }
    if (rest.length === 2 && (rest[1] === "archive" || rest[1] === "unarchive")) {
      const who = identity(c);
      if (!who.canEdit) return forbidden(c);
      const classId = rest[0]!;
      const archive = rest[1] === "archive";
      const { classes } = await readEntries(c.env).catch(() => ({ classes: null }));
      if (!classes) return c.json({ error_code: "plan_classes_unavailable" }, 503);
      const current = classes.find((cls) => cls.id === classId);
      if (!current) return c.json({ error_code: "not_found", message: "Plan class not found" }, 404);
      if (current.archived === archive) return c.json({ ...current });
      const { archived: _a, revision: _r, source: _s, ...body } = current;
      const revision = current.revision + 1;
      const now = new Date().toISOString();
      const json = JSON.stringify(body);
      await c.env.PLATFORM_DB.batch([
        c.env.PLATFORM_DB.prepare(
          "INSERT INTO plan_classes (id, revision, body_json, archived, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, archived = excluded.archived, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
        ).bind(classId, revision, json, archive ? 1 : 0, who.userId || null, now),
        c.env.PLATFORM_DB.prepare("INSERT INTO plan_class_revisions (id, revision, body_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)")
          .bind(classId, revision, json, who.userId || null, now),
      ]);
      invalidatePlanCatalogCache(c.env);
      return c.json({ ...body, archived: archive, revision, source: "stored" as const });
    }
    return c.json({ error_code: "not_found" }, 404);
  });
}
