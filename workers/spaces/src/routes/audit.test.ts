// 11.G12: one Space-scoped activity log, visible only to Space owners and admins.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { signInternalRequest } from "@naelao/http";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { writeAudit } from "../../../../packages/security/src/audit.js";
import { planChangeAuditStatement, registerSpaceAuditRoutes, type SpaceAuditEnv } from "./audit.js";

const migration = (name: string) => readFileSync(join(__dirname, "../../../../infra/migrations", name), "utf8");
const SCHEMA = `
CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, product_id TEXT);
CREATE TABLE space_members (space_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT);
CREATE TABLE connector_alias_audit (id TEXT PRIMARY KEY, tenant_id TEXT, space_id TEXT, alias_id TEXT, alias TEXT, action TEXT, actor_id TEXT, project_id TEXT, created_at TEXT);
CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT, tenant_id TEXT, project_id TEXT, name TEXT);
CREATE TABLE scheduled_job_runs (id TEXT PRIMARY KEY, job_id TEXT, space_id TEXT, tenant_id TEXT, project_id TEXT, fired_at INTEGER, ok INTEGER, error TEXT, skipped_busy INTEGER DEFAULT 0);
CREATE TABLE scheduled_job_revisions (id TEXT PRIMARY KEY, job_id TEXT, revision_no INTEGER, author_kind TEXT, author_user_id TEXT, created_at INTEGER);
`;
const ms = (iso: string) => Date.parse(iso);

const closedBots = new Set<string>();
function fixture(approvals: unknown = [
  { id: "ap-1", event_type: "approval_requested", agent_id: "bot-a", project_id: "p1", summary: "SECRET TOOL INPUT", created_at: "2026-12-16 10:03:00" },
]) {
  const db = createFakeD1([SCHEMA, migration("0005_audit.sql"), migration("0355_audit_log_writer_columns.sql"),
    migration("0278_space_member_invitations.sql"), migration("0318_bot_app_grants.sql")]);
  db.db.exec(`
    INSERT INTO spaces VALUES ('space-a','tenant-a','active',NULL), ('space-b','tenant-a','active',NULL), ('space-z','tenant-z','active',NULL);
    INSERT INTO space_members VALUES ('space-a','owner-1','owner',NULL), ('space-a','admin-1','admin',NULL),
      ('space-a','member-1','member',NULL), ('space-a','viewer-1','viewer',NULL), ('space-a','admin-out','admin','2026-12-01'),
      ('space-b','owner-b','owner',NULL), ('space-z','owner-z','owner',NULL);
    INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at) VALUES
      ('m1','tenant-a','owner-1','product_end_user','space_member_removed','space_member','space-a:x','{"space_id":"space-a","end_user_id":"x","role":"member","private":"no"}','2026-12-16T10:00:00.000Z'),
      ('o1','tenant-a','owner-1','product_end_user','space_ownership_offered','space','space-a','{}','2026-12-16 10:01:00'),
      ('other','tenant-a','owner-b','product_end_user','space_member_removed','space_member','space-b:y','{"space_id":"space-b"}','2026-12-16T10:00:00.000Z'),
      ('tenantwide','tenant-a','u','user','member_added','org','tenant-a','not json','2026-12-16T10:00:00.000Z'),
      ('foreign','tenant-z','owner-z','user','space_member_removed','space_member','space-a:q','{"space_id":"space-a"}','2026-12-16T10:00:00.000Z');
    INSERT INTO space_member_invitations (id,tenant_id,space_id,product_id,inviter_user_id,recipient_email_hash,token_hash,role,status,created_at,expires_at,redeemed_by,redeemed_at)
      VALUES ('inv','tenant-a','space-a','prod','admin-1','hash','tok','member','accepted','2026-12-16 09:00:00','2027-01-01','new-1','2026-12-16 09:30:00');
    INSERT INTO bot_app_grant_audit (id,tenant_id,space_id,app_key,owner_user_id,project_id,previous_level,level,actor_id,created_at) VALUES
      ('g1','tenant-a','space-a','notion','','p1',NULL,'read','admin-1','2026-12-16T10:02:00.000Z'),
      ('g-personal','tenant-a','space-a','gmail','member-1','p1',NULL,'read','member-1','2026-12-16T10:02:00.000Z');
    INSERT INTO connector_alias_audit VALUES ('c1','tenant-a','space-a','al','crm','created','owner-1',NULL,'2026-12-16 10:02:30'),
      ('c-call','tenant-a','space-a','al','crm','called','owner-1',NULL,'2026-12-16 10:02:31');
    INSERT INTO scheduled_jobs VALUES ('j1','space-a','tenant-a','p1','Daily digest'), ('j2','space-b','tenant-a','p2','Other');
    INSERT INTO scheduled_job_runs VALUES ('r1','j1','space-a','tenant-a','p1',${ms("2026-12-16T10:04:00Z")},0,'secret error',0),
      ('r2','j2','space-b','tenant-a','p2',${ms("2026-12-16T10:04:00Z")},1,NULL,0);
    INSERT INTO scheduled_job_revisions VALUES ('v1','j1',1,'owner','owner-1',${ms("2026-12-16T09:45:00Z")});
  `);
  const app = new Hono<{ Bindings: SpaceAuditEnv }>();
  registerSpaceAuditRoutes(app, async (_c, _space, _tenant, type) => approvals === null
    ? new Response("down", { status: 503 })
    : Response.json({ data: (approvals as Array<{ event_type: string }>).filter((row) => row.event_type === type) }),
    async (_c, _space, _tenant, projectId) => Response.json({ closed: closedBots.has(projectId) }));
  const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: "secret" };
  const call = async (user: string, query = "", { space = "space-a", tenant = "tenant-a", role = "product_end_user", signed = true } = {}) => {
    const request = new Request(`http://spaces/spaces/${space}/audit-log${query}`, {
      headers: { "x-naelao-tenant-id": tenant, "x-naelao-user-id": user, "x-naelao-role": role },
    });
    return app.fetch(signed ? await signInternalRequest(request, "secret") : request, env);
  };
  return { db, call };
}
type Page = { events: Array<{ id: string; category: string; event_type: string; actor_id: string | null; at: string; detail: Record<string, unknown> }>; next_cursor: string | null; unavailable: string[] };
const ALL = ["r1", "ap-1", "c1:created", "g1", "o1", "m1", "v1", "inv:accepted", "inv:invited"];

describe("11.G12 Space activity log", () => {
  it("gives owners and admins one newest-first timeline of this Space only", async () => {
    const { call } = fixture();
    for (const user of ["owner-1", "admin-1"]) {
      const response = await call(user);
      expect(response.status).toBe(200);
      const body = await response.json() as Page;
      expect(body.events.map((event) => event.id)).toEqual(ALL);
      expect(body.next_cursor).toBeNull();
      expect(body.unavailable).toEqual([]);
      expect(new Set(body.events.map((event) => event.category))).toEqual(new Set(["membership", "permissions", "approvals", "jobs"]));
      const text = JSON.stringify(body);
      for (const hidden of ["SECRET TOOL INPUT", "secret error", "private", "hash", "gmail"]) expect(text).not.toContain(hidden);
    }
  });

  it("gives suspended admins and outsiders nothing", async () => {
    const { call } = fixture();
    for (const user of ["admin-out", "owner-b", "owner-z", "stranger"]) {
      const response = await call(user);
      expect(response.status, user).toBe(403);
      expect(await response.json()).not.toHaveProperty("events");
    }
    expect((await call("owner-z", "", { tenant: "tenant-z" })).status).toBe(403);
    expect((await call("x", "", { role: "member" })).status).toBe(403);
    expect((await call("x", "", { role: "owner", tenant: "tenant-z" })).status).toBe(403);
    expect((await call("owner-1", "", { signed: false })).status).toBeGreaterThanOrEqual(400);
  });

  it("never mixes Spaces", async () => {
    const { call } = fixture([]);
    const body = await (await call("owner-b", "", { space: "space-b" })).json() as Page;
    expect(body.events.map((event) => event.id)).toEqual(["r2", "other"]);
  });

  it("filters by category and pages across sources without gaps or repeats", async () => {
    const { call } = fixture();
    const jobs = await (await call("owner-1", "?category=jobs")).json() as Page;
    expect(jobs.events.map((event) => event.id)).toEqual(["r1", "v1"]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const body = await (await call("owner-1", `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).json() as Page;
      seen.push(...body.events.map((event) => event.id));
      cursor = body.next_cursor;
    } while (cursor);
    expect(seen).toEqual(ALL);
    expect((await call("owner-1", "?category=secrets")).status).toBe(400);
    expect((await call("owner-1", "?limit=0")).status).toBe(400);
    expect((await call("owner-1", "?cursor=nope")).status).toBe(400);
  });

  it("says when approvals could not be read", async () => {
    const { call } = fixture(null);
    const body = await (await call("owner-1")).json() as Page;
    expect(body.unavailable).toEqual(["approvals"]);
    expect(body.events.map((event) => event.id)).toEqual(ALL.filter((id) => id !== "ap-1"));
  });

  it("shows a recorded plan change as a billing event", async () => {
    const { call, db } = fixture([]);
    await planChangeAuditStatement(db as unknown as D1Database, { tenantId: "tenant-a", actorId: "owner-1", spaceId: "space-a", from: "starter", to: "pro" }).run();
    const body = await (await call("owner-1", "?category=billing")).json() as Page;
    expect(body.events).toEqual([expect.objectContaining({ category: "billing", event_type: "space_billing_plan_changed", actor_id: "owner-1", detail: { from: "starter", to: "pro" } })]);
  });
});

describe("11.G12 billing and approval events", () => {
  const insert = (db: ReturnType<typeof fixture>["db"]) => db.db.exec(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at) VALUES
    ('dec','tenant-a','admin-1','user','approval_approved','approval','a1','{"space_id":"space-a"}','2026-12-16T11:00:00.000Z'),
    ('sub','tenant-a',NULL,'system','billing_payment_failed','product_user','owner-1','{"plan":"growth","provider":"whop"}','2026-12-16T11:01:00.000Z'),
    ('sub-member','tenant-a',NULL,'system','billing_payment_succeeded','product_user','member-1','{}','2026-12-16T11:01:00.000Z'),
    ('org','tenant-a','platform-owner','user','billing_checkout_started','org','tenant-a','{"plan":"business"}','2026-12-16T11:02:00.000Z'),
    ('org-z','tenant-z',NULL,'system','billing_payment_failed','org','tenant-z','{}','2026-12-16T11:02:00.000Z')`);

  it("names the approver, and shows the Space owner's subscription events but no member's or the platform's", async () => {
    const { db, call } = fixture();
    insert(db);
    const body = await (await call("admin-1")).json() as Page;
    expect(body.events.find((event) => event.id === "dec")).toMatchObject({ category: "approvals", actor_id: "admin-1" });
    const billing = body.events.filter((event) => event.category === "billing");
    expect(billing.map((event) => event.id)).toEqual(["sub"]);
    expect(billing[0]!.detail).toEqual({ plan: "growth" });
  });

  it("shows the organisation's billing events to the platform owner only", async () => {
    const { db, call } = fixture();
    insert(db);
    const body = await (await call("platform-owner", "?category=billing", { role: "owner" })).json() as Page;
    expect(body.events.map((event) => event.id)).toEqual(["org", "sub"]);
  });
});

describe("11.G12 approvers", () => {
  it("says who approved, refused or answered, from the rows the approval routes write", async () => {
    const { db, call } = fixture([]);
    for (const [action, actorId] of [["approve", "admin-1"], ["reject", "owner-1"], ["answer", "admin-1"], ["request", "bot-a"], ["consume", "bot-a"]] as const) {
      await writeAudit(db as unknown as D1Database, { tenantId: "tenant-a", eventType: "approval", actorId,
        resourceType: "approval", resourceId: `ap-${action}`, action, metadata: { space_id: "space-a" } });
    }
    const body = await (await call("owner-1", "?category=approvals")).json() as Page;
    expect(Object.fromEntries(body.events.map((event) => [event.event_type, event.actor_id]))).toEqual({
      approval_approved: "admin-1", approval_rejected: "owner-1", approval_answered: "admin-1",
      // A bot's own steps are not attributed to a person.
      approval_requested: null, approval_used: null,
    });
  });
});

describe("P30.07 bot actions in the Space log", () => {
  it("does not show an admin what a bot did in someone's private chat or closed bot", async () => {
    const { call, db } = fixture();
    const add = (id: string, data: object) => db.db.prepare(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,action,event_data,created_at)
      VALUES (?, 'tenant-a', 'bot-1', 'bot', 'bot_action', 'bot_action', ?, 'mail.send', ?, '2026-12-16 12:00:00')`).run(id, id, JSON.stringify({ space_id: "space-a", outcome: "done", action: "mail.send", ...data }));
    add("shared", { for_user: "member-1" });
    add("private", { for_user: "member-1", private_to: "member-1", project_id: "member-bot", chat_id: "c1" });
    for (const admin of ["owner-1", "admin-1"]) {
      const body = await (await call(admin, "?category=actions")).json() as Page;
      expect(body.events.map((event) => event.id)).toEqual(["shared"]);
      expect(JSON.stringify(body)).not.toContain("member-bot");
    }
  });
});

describe("P30.05 search and export", () => {
  it("exports exactly what the filtered screen shows, and records that it did", async () => {
    const { call, db } = fixture();
    const screen = await (await call("owner-1", "?q=job&from=2026-12-01T00:00:00Z")).json() as Page;
    expect(screen.events.length).toBeGreaterThan(0);
    const json = await (await call("owner-1", "?q=job&from=2026-12-01T00:00:00Z&export=json")).json() as { content: string; count: number };
    expect((JSON.parse(json.content) as Page["events"]).map((event) => event.id)).toEqual(screen.events.map((event) => event.id));
    const csv = await (await call("owner-1", "?q=job&export=csv")).json() as { content: string; count: number };
    expect(csv.content.split("\r\n")).toHaveLength(csv.count + 1);
    expect(db.db.prepare("SELECT action FROM audit_log WHERE event_type = 'audit_log_exported'").all()).toHaveLength(2);
  });

  it("refuses outsiders and bad filters, and keeps a spreadsheet from running a cell", async () => {
    const { call, db } = fixture();
    expect((await call("stranger", "?export=csv")).status).toBe(403);
    expect((await call("owner-1", "?from=soon")).status).toBe(400);
    expect((await call("owner-1", "?export=xml")).status).toBe(400);
    db.db.prepare(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,action,event_data,created_at)
      VALUES ('f', 'tenant-a', 'bot-1', 'bot', 'bot_action', 'bot_action', 'f', 'x', ?, '2026-12-16 12:00:00')`).run(JSON.stringify({ space_id: "space-a", action: "=HYPERLINK(1)", outcome: "done" }));
    const csv = await (await call("owner-1", "?category=actions&export=csv")).json() as { content: string };
    expect(csv.content).toContain(`"'=HYPERLINK(1)"`);
  });
});

describe("closed bots in the Space log", () => {
  it("shows an admin nothing about a bot closed to them, on screen or in an export", async () => {
    const { call } = fixture();
    const before = await (await call("owner-1", "?category=approvals")).json() as Page;
    expect(before.events.map((event) => event.id)).toContain("ap-1");
    closedBots.add("p1");
    try {
      const after = await (await call("owner-1", "?category=approvals")).json() as Page;
      expect(after.events.map((event) => event.id)).not.toContain("ap-1");
      const exported = await (await call("admin-1", "?export=json")).json() as { content: string };
      expect(exported.content).not.toContain('"p1"');
    } finally { closedBots.delete("p1"); }
  });
});

describe("a member's own log (P30.07)", () => {
  it("shows a member only what they did or a bot did for them, on screen and in an export", async () => {
    const { call, db } = fixture();
    const action = (id: string, person: string) => db.db.exec(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
      VALUES ('${id}','tenant-a','naelao-agent','user','bot_action','bot_action','${id}','{"space_id":"space-a","action":"mail.send","outcome":"done","for_user":"${person}"}','2026-12-16T12:00:00.000Z')`);
    action("mine", "member-1");
    action("theirs", "owner-1");
    for (const user of ["member-1", "viewer-1"]) {
      const page = await (await call(user)).json() as Page;
      expect(page.events.every((event) => event.actor_id === user), user).toBe(true);
    }
    const page = await (await call("member-1")).json() as Page;
    expect(page.events.map((event) => event.id)).toContain("mine");
    const exported = await (await call("member-1", "?export=json&person=owner-1")).json() as { content: string };
    expect(JSON.parse(exported.content)).toEqual([]);
    expect((await call("member-1", "?verify=1")).status).toBe(403);
  });
});

