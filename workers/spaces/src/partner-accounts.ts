import type { Context, Hono } from "hono";

/**
 * Partner approval (master spec Part 33, 33.3 and P33.04). A Space applies, a Naelao operator decides, and only an
 * approved partner's releases can be submitted or installed. Mounted by partner-releases, behind the same flag.
 */
export const PARTNER_FIELDS = ["accounting", "agency", "marketing", "sales", "operations", "software", "other",
  "law", "finance", "health"] as const;
/** Whop prohibits professional legal advice, medical and unlicensed financial services; none is approved until it
 * confirms in writing what is allowed (33.10). */
const REGULATED = new Set<string>(["law", "finance", "health"]);

/** Which review may follow which state. "left" is the partner's own choice and is not a review. */
const NEXT: Record<string, readonly string[]> = {
  applied: ["approved", "rejected"], approved: ["suspended"], suspended: ["approved"], rejected: [], left: [],
};

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;

type Env = { PLATFORM_DB: D1Database };

export function registerPartnerAccountRoutes<T extends Env>(app: Hono<{ Bindings: T }>, options: {
  adminSpace(c: Context<{ Bindings: T }>, spaceId: string): Promise<{ tenantId: string } | null>;
  operator(c: Context<{ Bindings: T }>): boolean;
}): void {
  const account = "/spaces/:spaceId/partner-account";
  const userId = (c: Context<{ Bindings: T }>) => c.req.header("x-naelao-user-id") ?? "";
  const read = (db: D1Database, tenantId: string, spaceId: string) => db.prepare(`SELECT name, country, field, offering, experience,
    status, applied_at FROM partner_accounts WHERE space_id=? AND tenant_id=?`).bind(spaceId, tenantId).first<{ status: string }>();

  app.get(account, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await options.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    return c.json({ account: await read(c.env.PLATFORM_DB, space.tenantId, spaceId) });
  });

  app.post(account, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await options.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
    const name = text(body.name, 80), offering = text(body.offering, 1_000), experience = text(body.experience, 2_000);
    const country = typeof body.country === "string" && /^[A-Z]{2}$/.test(body.country) ? body.country : null;
    const field = PARTNER_FIELDS.find(item => item === body.field);
    if (!name || !offering || !experience || !country || !field) return c.json({ error_code: "partner_application_invalid" }, 400);
    // A new application replaces only one that is still waiting, was refused, or belonged to a partner who left.
    const saved = await c.env.PLATFORM_DB.prepare(`INSERT INTO partner_accounts (space_id,tenant_id,name,country,field,offering,experience,applied_by)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(space_id) DO UPDATE SET name=excluded.name, country=excluded.country, field=excluded.field,
      offering=excluded.offering, experience=excluded.experience, status='applied', applied_by=excluded.applied_by,
      applied_at=datetime('now'), reviewed_by=NULL, reviewed_at=NULL
      WHERE partner_accounts.status IN ('applied','rejected','left') AND partner_accounts.tenant_id=excluded.tenant_id`)
      .bind(spaceId, space.tenantId, name, country, field, offering, experience, userId(c)).run();
    return saved.meta.changes ? c.json({ status: "applied" }, 201) : c.json({ error_code: "partner_account_state_conflict" }, 409);
  });

  app.post(`${account}/leave`, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await options.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const left = await c.env.PLATFORM_DB.prepare(`UPDATE partner_accounts SET status='left'
      WHERE space_id=? AND tenant_id=? AND status IN ('applied','approved')`).bind(spaceId, space.tenantId).run();
    if (!left.meta.changes) return c.json({ error_code: "partner_account_state_conflict" }, 409);
    // Clients accepted this partner as it was then; coming back later needs their yes again.
    await c.env.PLATFORM_DB.prepare("UPDATE partner_clients SET status='ended' WHERE partner_space_id=? AND partner_tenant_id=?")
      .bind(spaceId, space.tenantId).run();
    return c.json({ status: "left" });
  });

  app.get("/platform/partners", async c => {
    if (!options.operator(c)) return c.json({ error_code: "forbidden" }, 403);
    const rows = await c.env.PLATFORM_DB.prepare(`SELECT space_id, name, country, field, offering, experience, status, applied_at
      FROM partner_accounts ORDER BY status='applied' DESC, applied_at DESC LIMIT 200`).all();
    return c.json({ partners: rows.results ?? [] });
  });

  app.patch("/platform/partners/:partnerSpaceId", async c => {
    if (!options.operator(c)) return c.json({ error_code: "forbidden" }, 403);
    const body = await c.req.json<{ status?: unknown }>().catch(() => ({} as { status?: unknown }));
    const status = typeof body.status === "string" ? body.status : "";
    const spaceId = c.req.param("partnerSpaceId");
    const row = await c.env.PLATFORM_DB.prepare("SELECT status, field FROM partner_accounts WHERE space_id=?").bind(spaceId)
      .first<{ status: string; field: string }>();
    if (!row) return c.json({ error_code: "not_found" }, 404);
    if (!NEXT[row.status]?.includes(status)) return c.json({ error_code: "partner_account_state_conflict" }, 409);
    if (status === "approved" && REGULATED.has(row.field)) return c.json({ error_code: "partner_regulated_field_closed" }, 409);
    const changed = await c.env.PLATFORM_DB.prepare(`UPDATE partner_accounts SET status=?, reviewed_by=?, reviewed_at=datetime('now')
      WHERE space_id=? AND status=?`).bind(status, userId(c), spaceId, row.status).run();
    return changed.meta.changes ? c.json({ status }) : c.json({ error_code: "partner_account_state_conflict" }, 409);
  });
}
