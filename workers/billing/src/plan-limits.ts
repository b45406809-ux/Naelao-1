/** D10.M11.8 and M11.9: the per-plan counts that "Upgrade" refuses. Numbers are a first draft. Only something new
 *  is ever refused: what an account already has over a limit stays, and keeps working. */
import { PRODUCT_PEOPLE_SQL } from "./quota.js";

export type PlanLimitKind = "schedules" | "people" | "phone_numbers" | "browsers" | "mail_daily" | "mail_inboxes" | "api_calls" | "runs" | "workflows" | "computers" | "calls" | "sites";

const LIMITS: Record<PlanLimitKind, { free: number; growth: number; business: number; one: string; many: string }> = {
  schedules: { free: 2, growth: 20, business: 100, one: "active schedule", many: "active schedules" },
  people: { free: 1, growth: 5, business: 25, one: "person in a Space", many: "people in a Space" },
  phone_numbers: { free: 0, growth: 1, business: 3, one: "phone number", many: "phone numbers" },
  browsers: { free: 1, growth: 2, business: 5, one: "cloud browser at once", many: "cloud browsers at once" },
  runs: { free: 1, growth: 3, business: 10, one: "run at once", many: "runs at once" },
  workflows: { free: 2, growth: 10, business: 50, one: "workflow running at once", many: "workflows running at once" },
  calls: { free: 0, growth: 1, business: 3, one: "voice call at a time", many: "voice calls at a time" },
  sites: { free: 1, growth: 5, business: 20, one: "published site", many: "published sites" },
  computers: { free: 1, growth: 3, business: 10, one: "connected computer", many: "connected computers" },
  mail_daily: { free: 50, growth: 500, business: 2_000, one: "email a day", many: "emails a day" },
  api_calls: { free: 1_000, growth: 10_000, business: 100_000, one: "public API call a day", many: "public API calls a day" },
  mail_inboxes: { free: 1, growth: 3, business: 10, one: "mail inbox", many: "mail inboxes" },
};

export const isPlanLimitKind = (value: string): value is PlanLimitKind => Object.hasOwn(LIMITS, value);

export function planLimit(kind: PlanLimitKind, planTier: string): number {
  const row = LIMITS[kind];
  return planTier === "growth" || planTier === "starter" ? row.growth : planTier === "business" || planTier === "pro" ? row.business
    : planTier === "enterprise" ? Math.max(1_000, row.business * 5) : row.free;
}

export function planLimitMessage(kind: PlanLimitKind, planTier: string): string {
  const row = LIMITS[kind];
  const limit = planLimit(kind, planTier);
  const next = limit < row.growth ? `Growth allows ${row.growth}.` : limit < row.business ? `Business allows ${row.business}.` : "";
  return [`Your plan allows ${limit} ${limit === 1 ? row.one : row.many}.`, next].filter(Boolean).join(" ");
}

/** How many the account (or, for people, the Space) has now. */
export async function planLimitUsed(db: D1Database, kind: PlanLimitKind, orgId: string, person: string | null, spaceId: string): Promise<number> {
  const mine = (column: string) => person ? { sql: `${column}=?`, bindings: [person] }
    : { sql: `(${column} IS NULL OR ${column} NOT IN (${PRODUCT_PEOPLE_SQL}))`, bindings: [orgId] };
  let sql: string;
  let bindings: string[];
  if (kind === "people") {
    sql = "SELECT COUNT(*) AS n FROM space_members WHERE space_id=? AND tenant_id=? AND suspended_at IS NULL";
    bindings = [spaceId, orgId];
  } else if (kind === "schedules") {
    const owner = mine("COALESCE(owner_user_id,created_by_user_id)");
    sql = `SELECT COUNT(*) AS n FROM scheduled_jobs WHERE tenant_id=? AND enabled=1 AND status='active' AND ${owner.sql}`;
    bindings = [orgId, ...owner.bindings];
  } else if (kind === "phone_numbers") {
    const owner = mine("s.created_by");
    sql = `SELECT COUNT(*) AS n FROM assistant_phone_bindings b JOIN assistant_communication_identities i ON i.id=b.identity_id
      JOIN spaces s ON s.id=i.space_id AND s.tenant_id=i.tenant_id WHERE i.tenant_id=? AND b.status NOT IN ('released','detached') AND ${owner.sql}`;
    bindings = [orgId, ...owner.bindings];
  } else if (kind === "api_calls") {
    // A key counts against the account that owns its Space; a key with no Space counts against the organization.
    const owner = mine("s.created_by");
    sql = `SELECT COALESCE(SUM(u.request_count),0) AS n FROM public_api_key_usage u JOIN public_api_keys k ON k.id=u.key_id
      LEFT JOIN spaces s ON s.id=k.space_id AND s.tenant_id=k.tenant_id WHERE u.tenant_id=? AND u.usage_date=date('now') AND ${owner.sql}`;
    bindings = [orgId, ...owner.bindings];
  } else if (kind === "sites") {
    const owner = mine("s.created_by");
    sql = `SELECT COUNT(*) AS n FROM published_pages p JOIN spaces s ON s.id=p.space_id AND s.tenant_id=p.tenant_id
      WHERE p.tenant_id=? AND s.status!='deleted' AND ${owner.sql}`;
    bindings = [orgId, ...owner.bindings];
  } else if (kind === "mail_inboxes") {
    sql = `SELECT COUNT(*) AS n FROM nemail_inboxes i JOIN nemail_tenants t ON t.id=i.nemail_tenant_id WHERE t.org_id=? AND i.status!='deleted'`;
    bindings = [orgId];
  } else {
    return 0; // browsers, runs, workflows, connected computers and sent mail are counted where they happen
  }
  return (await db.prepare(sql).bind(...bindings).first<{ n: number }>())?.n ?? 0;
}
