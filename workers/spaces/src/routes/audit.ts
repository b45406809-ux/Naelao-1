// 11.G12: GET /spaces/:spaceId/audit-log, one newest-first timeline of a Space's membership, permission,
// approval, job and billing events, for that Space's owners and admins only. Events are read from where they
// already live: D1 audit_log, invitations, permission audits, scheduled jobs, and the SpaceDO activity log
// (approvals). Metadata only (D14.7): no tool inputs, error text, email addresses or personal connections.
import { requireInternalHmac } from "@naelao/http";
import { writeAudit } from "@naelao/security";
import type { Context, Hono } from "hono";
import {
  AUDIT_VIEW_CATEGORIES, auditCategoryFor, buildUnifiedAuditQuery, type AuditViewCategory,
} from "../../../auth/src/audit-view.js";
import { checkAuditChain } from "../audit-chain.js";
import { resolveEndUserSpaceRole } from "../space-auth.js";

export interface SpaceAuditEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  AUDIT_CHAIN_R2?: R2Bucket;
}

export const SPACE_AUDIT_PATH = "/spaces/:spaceId/audit-log";

/** P30.05: the most entries one search or export reads from each source. */
const SEARCH_LIMIT = 5000;
const FILTERS = ["q", "person", "project", "chat", "outcome", "from", "to"] as const;
type Filters = Partial<Record<(typeof FILTERS)[number], string>>;

function matches(event: SpaceAuditEvent, filters: Filters): boolean {
  const { q, person, project, chat, outcome, from, to } = filters;
  return (!q || `${event.event_type} ${Object.values(event.detail).join(" ")}`.toLowerCase().includes(q.toLowerCase()))
    && (!person || event.actor_id === person) && (!project || event.detail.project_id === project)
    && (!chat || event.detail.chat_id === chat) && (!outcome || event.detail.outcome === outcome)
    && (!from || Date.parse(event.at) >= Date.parse(from)) && (!to || Date.parse(event.at) <= Date.parse(to));
}

const CSV_COLUMNS = ["at", "category", "event", "person", "action", "target", "outcome", "project", "chat"] as const;
function csvOf(events: SpaceAuditEvent[]): string {
  // A leading =, +, - or @ would be run as a formula by a spreadsheet.
  const cell = (value: unknown) => {
    const text = String(value ?? "");
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  };
  const rows = events.map((event) => [event.at, event.category, event.event_type, event.actor_id, event.detail.action ?? "",
    event.detail.target ?? event.detail.app ?? "", event.detail.outcome ?? "", event.detail.project_id ?? "", event.detail.chat_id ?? ""].map(cell).join(","));
  return [CSV_COLUMNS.join(","), ...rows].join("\r\n");
}

type ApprovalEvent = "approval_requested" | "approval_resolved";
/** Reads the SpaceDO's `GET /agent-activity?event_type=…&limit=200`. */
export type ApprovalLoader<T extends SpaceAuditEnv> =
  (c: Context<{ Bindings: T }>, spaceId: string, tenantId: string, eventType: ApprovalEvent) => Promise<Response>;

export interface SpaceAuditEvent {
  id: string;
  category: AuditViewCategory;
  event_type: string;
  actor_id: string | null;
  /** ISO 8601 UTC. */
  at: string;
  detail: Record<string, string | number>;
}

interface Cursor { createdAt: string; id: string }

const DETAIL_KEYS = ["end_user_id", "to_end_user_id", "from_end_user_id", "lead_end_user_id", "role", "from", "to",
  "retention_days", "app", "job", "project_id", "plan", "action", "target", "outcome", "for_user", "chat_id", "run_id"] as const;

function detailOf(value: unknown): Record<string, string | number> {
  let data = value;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { return {}; } }
  if (!data || typeof data !== "object") return {};
  const out: Record<string, string | number> = {};
  for (const key of DETAIL_KEYS) {
    const item = (data as Record<string, unknown>)[key];
    if (typeof item === "string" || typeof item === "number") out[key] = item;
  }
  return out;
}

const isoText = (column: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;
const isoMillis = (column: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column} / 1000.0, 'unixepoch')`;

/** Every D1 source besides audit_log. Each takes (tenant_id, space_id) and yields id, at, event_type, actor_id, data. */
const SOURCES: ReadonlyArray<{ category: AuditViewCategory; sql: string }> = [
  { category: "membership", sql: `SELECT id || ':invited' AS id, ${isoText("created_at")} AS at, 'member_invited' AS event_type,
      inviter_user_id AS actor_id, json_object('role', role) AS data FROM space_member_invitations WHERE tenant_id = ? AND space_id = ?` },
  { category: "membership", sql: `SELECT id || ':accepted' AS id, ${isoText("redeemed_at")} AS at, 'member_invitation_accepted' AS event_type,
      redeemed_by AS actor_id, json_object('role', role) AS data FROM space_member_invitations
      WHERE tenant_id = ? AND space_id = ? AND redeemed_at IS NOT NULL` },
  { category: "membership", sql: `SELECT id || ':revoked' AS id, ${isoText("revoked_at")} AS at, 'member_invitation_revoked' AS event_type,
      revoked_by AS actor_id, json_object('role', role) AS data FROM space_member_invitations
      WHERE tenant_id = ? AND space_id = ? AND revoked_at IS NOT NULL` },
  // Business rows only: a member's personal connection is theirs alone.
  { category: "permissions", sql: `SELECT id, ${isoText("created_at")} AS at, 'bot_app_permission_changed' AS event_type, actor_id,
      json_object('app', app_key, 'project_id', project_id, 'from', previous_level, 'to', level) AS data
      FROM bot_app_grant_audit WHERE tenant_id = ? AND space_id = ? AND owner_user_id = ''` },
  // 'called' is ordinary use, not a change or a refusal.
  { category: "permissions", sql: `SELECT id || ':' || action AS id, ${isoText("created_at")} AS at, 'connector_permission_' || action AS event_type,
      actor_id, json_object('app', alias, 'project_id', project_id) AS data
      FROM connector_alias_audit WHERE tenant_id = ? AND space_id = ? AND action != 'called'` },
  { category: "jobs", sql: `SELECT r.id AS id, ${isoMillis("r.fired_at")} AS at,
      CASE WHEN r.skipped_busy = 1 THEN 'job_run_skipped' WHEN r.ok = 1 THEN 'job_run_completed' ELSE 'job_run_failed' END AS event_type,
      NULL AS actor_id, json_object('job', j.name, 'project_id', r.project_id) AS data
      FROM scheduled_job_runs r LEFT JOIN scheduled_jobs j ON j.id = r.job_id WHERE r.tenant_id = ? AND r.space_id = ?` },
  { category: "jobs", sql: `SELECT r.id AS id, ${isoMillis("r.created_at")} AS at,
      CASE WHEN r.revision_no = 1 THEN 'job_schedule_created' ELSE 'job_schedule_changed' END AS event_type,
      r.author_user_id AS actor_id, json_object('job', j.name, 'project_id', j.project_id) AS data
      FROM scheduled_job_revisions r JOIN scheduled_jobs j ON j.id = r.job_id WHERE j.tenant_id = ? AND j.space_id = ?` },
  // Plan events of this Space's owner (billing worker, billing-audit.ts).
  { category: "billing", sql: `SELECT id, ${isoText("created_at")} AS at, event_type, actor_id, event_data AS data FROM audit_log
      WHERE tenant_id = ? AND resource_type = 'product_user'
        AND resource_id IN (SELECT end_user_id FROM space_members WHERE space_id = ? AND role = 'owner')` },
];

/** The organisation's own plan events: for the platform's owners and admins, never a product user. */
const ORG_BILLING = { category: "billing" as const, sql: `SELECT id, ${isoText("created_at")} AS at, event_type, actor_id, event_data AS data FROM audit_log
    WHERE tenant_id = ? AND ? != '' AND resource_type = 'org' AND resource_id = tenant_id AND event_type LIKE 'billing%'` };

interface SourceRow { id: string; at: string | null; event_type: string; actor_id: string | null; data: string }

// The approval routes log every step as `approval`, with the step in `action` and the person in `actor_id`.
const APPROVAL_STEPS: Record<string, string> = { approve: "approval_approved", reject: "approval_rejected",
  answer: "approval_answered", request: "approval_requested", consume: "approval_used" };
/** `request` and `consume` are a bot's own steps, so no person is named for them. */
const BOT_STEPS = new Set(["approval_requested", "approval_used"]);

async function nameApprovalSteps(db: D1Database, tenantId: string, events: SpaceAuditEvent[]): Promise<SpaceAuditEvent[]> {
  const ids = events.filter((event) => event.event_type === "approval").map((event) => event.id);
  if (!ids.length) return events;
  const { results } = await db.prepare("SELECT id, action FROM audit_log WHERE tenant_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(tenantId, JSON.stringify(ids)).all<{ id: string; action: string }>();
  const steps = new Map((results ?? []).map((row) => [row.id, APPROVAL_STEPS[row.action]]));
  return events.map((event) => {
    const step = steps.get(event.id);
    return step ? { ...event, event_type: step, actor_id: BOT_STEPS.has(step) ? null : event.actor_id } : event;
  });
}

const newestFirst = (a: SpaceAuditEvent, b: SpaceAuditEvent) =>
  a.at === b.at ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.at < b.at ? 1 : -1;
const before = (event: SpaceAuditEvent, cursor: Cursor) =>
  event.at < cursor.createdAt || (event.at === cursor.createdAt && event.id < cursor.id);

/** A statement that records a Space plan change, for the plan route to run beside its update. */
export function planChangeAuditStatement(db: D1Database, input: { tenantId: string; actorId: string; spaceId: string; from: string; to: string }) {
  return db.prepare(
    `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
     VALUES (?,?,?,'user','space_billing_plan_changed','space',?,?,?)`,
  ).bind(crypto.randomUUID(), input.tenantId, input.actorId, input.spaceId,
    JSON.stringify({ space_id: input.spaceId, from: input.from, to: input.to }), new Date().toISOString());
}

/** "all" for a Space owner or admin, or the owner or admin of the tenant that holds the Space; "own" for any
 *  other member of the Space, who reads what was done by or for them (P30.07). */
async function mayRead(db: D1Database, spaceId: string, tenantId: string, userId: string, callerRole: string): Promise<"all" | "own" | false> {
  if (!spaceId || !tenantId) return false;
  if (callerRole === "product_end_user") {
    const role = await resolveEndUserSpaceRole(db, spaceId, userId, tenantId);
    if (!role) return false;
    return role === "owner" || role === "admin" ? "all" : "own";
  }
  if (callerRole !== "owner" && callerRole !== "admin") return false;
  return await db.prepare("SELECT id FROM spaces WHERE id = ? AND tenant_id = ? AND status != 'deleted'")
    .bind(spaceId, tenantId).first() ? "all" : false;
}

async function approvalEvents(load: (type: ApprovalEvent) => Promise<Response>): Promise<SpaceAuditEvent[]> {
  const types: ApprovalEvent[] = ["approval_requested", "approval_resolved"];
  const lists = await Promise.all(types.map(async (type) => {
    const response = await load(type);
    if (!response.ok) throw new Error("approval_activity_unavailable");
    const body = await response.json() as { data?: Array<{ id: string; project_id?: string | null; created_at: string }> };
    return (body.data ?? []).map((row): SpaceAuditEvent => {
      // The DO stores SQLite's "YYYY-MM-DD HH:MM:SS", which is UTC.
      const stamp = row.created_at.includes("T") ? row.created_at : `${row.created_at.replace(" ", "T")}Z`;
      return { id: row.id, category: "approvals", event_type: type, actor_id: null, at: new Date(stamp).toISOString(),
        detail: detailOf({ project_id: row.project_id }) };
    });
  }));
  return lists.flat();
}

/** Part 28: is this bot closed to this person? A member's own bot is open to that member only. */
export type ClosedLoader<T extends SpaceAuditEnv> =
  (c: Context<{ Bindings: T }>, spaceId: string, tenantId: string, projectId: string, userId: string) => Promise<Response>;

/** Leaves out entries about bots closed to the reader. A bot that cannot be checked is left out too. */
async function openOnly(events: SpaceAuditEvent[], isClosed: (projectId: string) => Promise<Response>): Promise<SpaceAuditEvent[]> {
  const ids = [...new Set(events.flatMap((event) => typeof event.detail.project_id === "string" ? [event.detail.project_id] : []))];
  const open = new Set<string>();
  await Promise.all(ids.map(async (id) => {
    const response = await isClosed(id).catch(() => null);
    if (response?.ok && (await response.json() as { closed?: boolean }).closed === false) open.add(id);
  }));
  return events.filter((event) => typeof event.detail.project_id !== "string" || open.has(event.detail.project_id));
}

export function registerSpaceAuditRoutes<T extends SpaceAuditEnv>(app: Hono<{ Bindings: T }>, loadApprovals: ApprovalLoader<T>, loadClosed: ClosedLoader<T>): void {
  app.use(SPACE_AUDIT_PATH, requireInternalHmac((c) => (c as unknown as { env: SpaceAuditEnv }).env.PLATFORM_SECRET));
  app.get(SPACE_AUDIT_PATH, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const db = c.env.PLATFORM_DB;
    const userId = c.req.header("x-naelao-user-id") ?? "";
    const reads = await mayRead(db, spaceId, tenantId, userId, c.req.header("x-naelao-role") ?? "");
    if (!reads || (reads === "own" && (!userId || c.req.query("verify"))))
      return c.json({ error_code: "forbidden", message: "You can't see this activity log" }, 403);

    // P30.06: has anything recorded for this Space been changed since it was written?
    if (c.req.query("verify")) {
      c.header("cache-control", "private, no-store");
      return c.json(await checkAuditChain(c.env, tenantId, spaceId));
    }
    const rawCategory = c.req.query("category");
    const categories = rawCategory ? rawCategory.split(",") as AuditViewCategory[] : [...AUDIT_VIEW_CATEGORIES];
    if (!categories.every((value) => AUDIT_VIEW_CATEGORIES.includes(value))) return c.json({ error_code: "invalid_category" }, 400);
    const limit = Number(c.req.query("limit") ?? "50");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return c.json({ error_code: "invalid_limit" }, 400);
    let cursor: Cursor | null = null;
    const rawCursor = c.req.query("cursor");
    if (rawCursor) {
      const [createdAt, ...rest] = rawCursor.split("|");
      if (!createdAt || !Number.isFinite(Date.parse(createdAt)) || !rest.join("|")) return c.json({ error_code: "invalid_cursor" }, 400);
      cursor = { createdAt, id: rest.join("|") };
    }

    const filters: Filters = {};
    for (const key of FILTERS) {
      const value = c.req.query(key)?.trim();
      if (!value) continue;
      if (value.length > 200 || ((key === "from" || key === "to") && !Number.isFinite(Date.parse(value)))) return c.json({ error_code: "invalid_filter", field: key }, 400);
      filters[key] = value;
    }
    const format = c.req.query("export");
    if (format && format !== "csv" && format !== "json") return c.json({ error_code: "invalid_export" }, 400);
    const searching = Boolean(format) || reads === "own" || Object.keys(filters).length > 0;

    try {
      // One more than a page from every source tells whether an older page exists. A search has to read
      // further, since it keeps only what matches.
      const take = searching ? SEARCH_LIMIT + 1 : limit + 1;
      const main = buildUnifiedAuditQuery({ tenantId, spaceId, categories, limit: take, cursor, viewerId: userId, ...(reads === "own" ? { onlyPerson: userId } : {}) });
      const mainRows = db.prepare(main.sql).bind(...main.params)
        .all<{ id: string; actor_id: string | null; event_type: string; event_data: string; created_at: string }>()
        .then(({ results }) => (results ?? []).flatMap((row): SpaceAuditEvent[] => {
          const category = auditCategoryFor(row.event_type);
          if (!category || !categories.includes(category)) return [];
          const detail = detailOf(row.event_data);
          // For a bot's own action, the person named is the one it acted for.
          const actor = category === "actions" ? typeof detail.for_user === "string" ? detail.for_user : null : row.actor_id;
          return [{ id: row.id, category, event_type: row.event_type, actor_id: actor, at: row.created_at, detail }];
        }))
        .then((events) => nameApprovalSteps(db, tenantId, events));
      const sources = c.req.header("x-naelao-role") === "product_end_user" ? SOURCES : [...SOURCES, ORG_BILLING];
      const otherRows = sources.filter((source) => categories.includes(source.category)).map(async (source) => {
        const where = cursor ? "WHERE at < ? OR (at = ? AND id < ?)" : "";
        const binds = cursor ? [cursor.createdAt, cursor.createdAt, cursor.id] : [];
        const { results } = await db.prepare(`SELECT * FROM (${source.sql}) ${where} ORDER BY at DESC, id DESC LIMIT ?`)
          .bind(tenantId, spaceId, ...binds, take).all<SourceRow>();
        return (results ?? []).flatMap((row): SpaceAuditEvent[] => row.at
          ? [{ id: row.id, category: source.category, event_type: row.event_type, actor_id: row.actor_id, at: row.at, detail: detailOf(row.data) }]
          : []);
      });
      const unavailable: AuditViewCategory[] = [];
      const approvals = categories.includes("approvals")
        ? approvalEvents((type) => loadApprovals(c, spaceId, tenantId, type))
          .then((events) => cursor ? events.filter((event) => before(event, cursor)) : events)
          .catch(() => { unavailable.push("approvals"); return [] as SpaceAuditEvent[]; })
        : Promise.resolve([] as SpaceAuditEvent[]);
      const lists = await Promise.all([mainRows, approvals, ...otherRows]);
      const truncated = searching && lists.some((list) => list.length > SEARCH_LIMIT);
      const all = lists.flat().filter((event) => matches(event, filters) && (reads === "all" || event.actor_id === userId)).sort(newestFirst);
      const readable = (events: SpaceAuditEvent[]) =>
        openOnly(events, (projectId) => loadClosed(c, spaceId, tenantId, projectId, c.req.header("x-naelao-user-id") ?? ""));
      if (format) {
        const exported = await readable(all.slice(0, SEARCH_LIMIT));
        // The export is itself an entry; if it cannot be written, nothing is handed out.
        await writeAudit(db, { tenantId, eventType: "audit_log_exported", actorId: c.req.header("x-naelao-user-id") ?? "",
          resourceType: "space", resourceId: spaceId, action: "export", metadata: { space_id: spaceId, format, outcome: "done", count: exported.length } });
        c.header("cache-control", "private, no-store");
        return c.json({ format, content: format === "csv" ? csvOf(exported) : JSON.stringify(exported, null, 2),
          count: exported.length, truncated: truncated || all.length > SEARCH_LIMIT, unavailable });
      }
      const page = all.slice(0, limit);
      const last = page[page.length - 1];
      const events = await readable(page);
      c.header("cache-control", "private, no-store");
      return c.json({ events, next_cursor: all.length > limit && last ? `${last.at}|${last.id}` : null, unavailable, ...(truncated ? { truncated } : {}) });
    } catch {
      return c.json({ error_code: "audit_log_unavailable" }, 503);
    }
  });
}
