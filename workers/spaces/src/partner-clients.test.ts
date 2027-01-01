import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registerPartnerClientRoutes, runPartnerClientAlerts, type PartnerAlert } from "./partner-clients.js";

const HOUR = 3_600_000;

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
    CREATE TABLE scheduled_jobs (id TEXT, space_id TEXT, tenant_id TEXT, name TEXT, enabled INTEGER, cron_expression TEXT, tz TEXT,
      last_run_at INTEGER, created_at TEXT, consecutive_failures INTEGER DEFAULT 0, params TEXT DEFAULT '{}', quiet_hours_start TEXT);
    CREATE TABLE scheduled_job_runs (job_id TEXT, space_id TEXT, tenant_id TEXT, fired_at INTEGER, ok INTEGER, error TEXT, skipped_busy INTEGER DEFAULT 0);
    CREATE TABLE usage_events (org_id TEXT, space_id TEXT, recorded_at TEXT, charge_micros INTEGER, cost_credits REAL);`);
  db.exec(readFileSync(new URL("../../../infra/migrations/0389_partner_releases.sql", import.meta.url), "utf8"));
  const platform = { prepare(sql: string) {
    let values: never[] = [];
    const statement = {
      bind(...bound: never[]) { values = bound; return statement; },
      async first() { return db.prepare(sql).get(...values) ?? null; },
      async all() { return { results: db.prepare(sql).all(...values) }; },
      async run() { return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } }; },
    };
    return statement;
  } } as unknown as D1Database;
  for (const space of ["agency", "bakery", "clinic"]) db.prepare("INSERT INTO spaces VALUES (?, ?, 'active')").run(space, `org-${space}`);
  db.prepare("INSERT INTO partner_accounts (space_id,tenant_id,name,country,field,offering,experience,status,applied_by) VALUES ('agency','org-agency','Bright Agency','US','agency','x','y','approved','o')").run();

  const app = new Hono<{ Bindings: { PLATFORM_DB: D1Database } }>();
  registerPartnerClientRoutes(app, { adminSpace: async (c, spaceId) => c.req.header("x-test-admin-of") === spaceId ? { tenantId: `org-${spaceId}` } : null });
  const call = async (method: string, space: string, path: string, body?: unknown, as = space) => {
    const response = await app.request(`/spaces/${space}/${path}`, { method, headers: { "x-test-admin-of": as, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, { PLATFORM_DB: platform });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const link = async (client = "bakery", label = "Bakery") => {
    const { body } = await call("POST", "agency", "partner-clients", { label });
    await call("POST", client, "partner-links", { code: body.code, confirm: true });
    return body as { id: string; code: string };
  };
  const job = (space: string, values: { id?: string; enabled?: number; last?: number; failures?: number } = {}) =>
    db.prepare("INSERT INTO scheduled_jobs (id,space_id,tenant_id,name,enabled,cron_expression,tz,last_run_at,created_at,consecutive_failures) VALUES (?,?,?,'Secret payroll',?,'0 * * * *','UTC',?,?,?)")
      .run(values.id ?? "job-1", space, `org-${space}`, values.enabled ?? 1, values.last ?? Date.now(), new Date(Date.now() - 30 * 24 * HOUR).toISOString(), values.failures ?? 0);
  const run = (space: string, ok: number, at = Date.now() + 1_000) =>
    db.prepare("INSERT INTO scheduled_job_runs (job_id,space_id,tenant_id,fired_at,ok,error) VALUES ('job-1',?,?,?,?,'customer Jane Doe not found')").run(space, `org-${space}`, at, ok);
  const alerts = async (now: number) => {
    const sent: Array<PartnerAlert & { to: string }> = [];
    await runPartnerClientAlerts(platform, now, async (partner, alert) => { sent.push({ ...alert, to: partner.spaceId }); return true; });
    return sent;
  };
  return { db, platform, call, link, job, run, alerts };
}

describe("partner clients (P33.04a)", () => {
  it("shows nothing about a client until the client's admin confirms", async () => {
    const t = setup();
    const { body } = await t.call("POST", "agency", "partner-clients", { label: "Bakery" });
    expect((await t.call("POST", "bakery", "partner-links", { code: body.code })).body).toMatchObject({ partner: "Bright Agency" });
    expect((await t.call("GET", "agency", "partner-clients")).body.clients).toEqual([{ id: body.id, label: "Bakery", state: "invited" }]);
    expect((await t.call("POST", "bakery", "partner-links", { code: body.code, confirm: true }, "someone-else")).status).toBe(403);
    expect((await t.call("POST", "bakery", "partner-links", { code: body.code, confirm: true })).status).toBe(201);
    expect((await t.call("POST", "clinic", "partner-links", { code: body.code, confirm: true })).status).toBe(404);
  });

  it("lists every client's state, problems and credits with no names or error text", async () => {
    const t = setup();
    await t.link("bakery", "Bakery");
    await t.link("clinic", "Clinic");
    t.job("bakery"); t.run("bakery", 0);
    t.db.prepare("INSERT INTO usage_events VALUES ('org-bakery','bakery',?,120000,NULL)").run(new Date().toISOString());
    const { body } = await t.call("GET", "agency", "partner-clients");
    expect(body.clients).toMatchObject([
      { label: "Bakery", state: "needs_attention", credits_this_month: 12, problems: [{ kind: "run_failed" }] },
      { label: "Clinic", state: "working", problems: [] },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/Jane|payroll|org-bakery|job-1/);
  });

  it("does not pass the client's job ids to the partner", async () => {
    const t = setup();
    await t.link();
    t.job("bakery"); t.run("bakery", 0);
    expect(JSON.stringify(await t.alerts(Date.now() + 2_000))).not.toContain("job-1");
  });

  it("alerts once for a failed run, a run that never happened and a stopped schedule", async () => {
    const t = setup();
    await t.link();
    t.job("bakery"); t.run("bakery", 0);
    const now = Date.now() + 2_000;
    expect(await t.alerts(now)).toMatchObject([{ to: "agency", title: "Bakery: a scheduled run failed" }]);
    expect(await t.alerts(now)).toEqual([]);
    expect((await t.alerts(now + 3 * HOUR)).map(a => a.title)).toEqual(["Bakery: a scheduled run did not happen"]);
    t.db.exec("UPDATE scheduled_jobs SET enabled=0, consecutive_failures=5");
    expect((await t.alerts(now + 3 * HOUR)).map(a => a.title)).toEqual(["Bakery: a schedule stopped after repeated failures"]);
  });

  it("does not alert for a schedule the client switched off, or for trouble from before the link", async () => {
    const t = setup();
    t.job("bakery", { enabled: 0 }); t.run("bakery", 0, Date.now() - HOUR);
    await t.link();
    expect(await t.alerts(Date.now() + 2 * HOUR)).toEqual([]);
  });

  it("gives the partner's triggers the client, the fixed problem and the project, and nothing the client wrote", async () => {
    const t = setup();
    const { body } = await t.call("POST", "agency", "partner-clients", { label: "Bakery", project_id: "project-bakery" });
    await t.call("POST", "bakery", "partner-links", { code: body.code, confirm: true });
    t.job("bakery"); t.run("bakery", 0);
    const [alert] = await t.alerts(Date.now() + 2_000);
    expect(alert!.event).toEqual({ project_id: "project-bakery", client_id: body.id, client: "Bakery", kind: "run_failed", at: expect.any(String) });
    expect(JSON.stringify(alert)).not.toMatch(/job-1|payroll|Jane/);
  });

  it("tries an alert again if it could not be delivered", async () => {
    const t = setup();
    await t.link();
    t.job("bakery"); t.run("bakery", 0);
    await runPartnerClientAlerts(t.platform, Date.now() + 2_000, async () => false);
    expect(await t.alerts(Date.now() + 2_000)).toHaveLength(1);
  });

  it("lets the partner set a limit, warns both at 80% and at the limit, and shows it to the client", async () => {
    const t = setup();
    const { id } = await t.link();
    expect((await t.call("PUT", "agency", `partner-clients/${id}/limit`, { credits: 0 })).status).toBe(400);
    expect((await t.call("PUT", "agency", `partner-clients/${id}/limit`, { credits: 100 })).status).toBe(200);
    expect((await t.call("GET", "bakery", "partner-links")).body.partners).toMatchObject([{ cap_credits: 100 }]);
    const use = (credits: number) => t.db.prepare("INSERT INTO usage_events VALUES ('org-bakery','bakery',?,?,NULL)").run(new Date().toISOString(), credits * 10_000);
    use(85);
    expect((await t.alerts(Date.now())).map(a => a.to)).toEqual(["agency", "bakery"]);
    use(15);
    expect((await t.alerts(Date.now())).map(a => a.title)).toEqual(["Bakery: the monthly limit is used up", "This month's limit from your partner is used up"]);
    expect((await t.call("GET", "agency", "partner-clients")).body.clients).toMatchObject([{ state: "stopped", cap_credits: 100, problems: [{ kind: "limit_reached" }] }]);
    expect(await t.alerts(Date.now())).toEqual([]);
  });

  it("stops when the client ends the link or the partner is suspended", async () => {
    const t = setup();
    const { id } = await t.link();
    t.job("bakery"); t.run("bakery", 0);
    t.db.exec("UPDATE partner_accounts SET status='suspended'");
    expect(await t.alerts(Date.now() + 2_000)).toEqual([]);
    expect((await t.call("GET", "agency", "partner-clients")).status).toBe(403);
    t.db.exec("UPDATE partner_accounts SET status='approved'");
    expect((await t.call("DELETE", "bakery", `partner-links/${id}`)).status).toBe(200);
    expect(await t.alerts(Date.now() + 2_000)).toEqual([]);
    expect((await t.call("GET", "agency", "partner-clients")).body.clients).toEqual([]);
  });
});
