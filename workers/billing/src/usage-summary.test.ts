import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";
import { aggregateUsage, usageCategory } from "./usage-summary.js";

const SECRET = "usage-summary-secret";
const USAGE_EVENTS = `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,recorded_at TEXT NOT NULL,
  cost_credits INTEGER,charge_micros INTEGER,model_id TEXT,payer_kind TEXT,price_status TEXT,project_id TEXT,chat_id TEXT,payer_id TEXT)`;
const WINDOW_RESERVATIONS = `CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,max_charge_micros INTEGER,created_at TEXT NOT NULL,expires_at TEXT NOT NULL);
  CREATE TABLE decision_call_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,max_credits INTEGER NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE workflow_budget_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,credits INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL);
  CREATE TABLE managed_service_credit_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,credits INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT)`;
async function get(db: unknown, query: string, tenant = "org-a", signed = true, SPACES_WORKER?: Fetcher) {
  const response = await billing.fetch(new Request(`http://billing/internal/usage/summary?${query}`, {
    headers: { "x-naelao-tenant-id": tenant, "x-naelao-internal-token": signed ? await mintInternalToken(SECRET, tenant) : "bad" },
  }), { PLATFORM_DB: db, PLATFORM_SECRET: SECRET, ...(SPACES_WORKER ? { SPACES_WORKER } : {}) } as never, { waitUntil() {} } as never);
  return { status: response.status, body: await response.json() as any };
}

describe("usage summary", () => {
  it("maps event types to categories", () => {
    expect(["llm_tokens", "project_llm_tokens", "infra_credits", "container_seconds", "workflow_run", "telnyx_sms", "stt_seconds", "storage_bytes_day", "api_call"].map(usageCategory))
      .toEqual(["models", "models", "compute", "compute", "workflows", "phone", "transcription", "storage", "other"]);
  });
  it("aggregates rows", () => {
    const s = aggregateUsage([
      { event_type: "llm_tokens", model_id: "m1", payer_kind: "plan_quota", project_id: "bot-1", chat_id: "chat-1", payer_id: "user-1", day: "2026-11-01", quantity: 100, cost_credits: 5, events: 2 },
      { event_type: "llm_tokens", model_id: "m2", payer_kind: null, day: "2026-11-02", quantity: 900, cost_credits: 9, events: 1 },
      { event_type: "stt_seconds", model_id: "stt", payer_kind: "plan_quota", day: "2026-11-02", quantity: 30, cost_credits: 1, events: 1 },
      { event_type: "storage_bytes_written", model_id: null, payer_kind: "unknown", day: "2026-11-02", quantity: 30, cost_credits: 0, events: 1, unpriced_events: 1 },
    ], { tenant_id: "t", space_id: "s", from: "a", to: "b" });
    expect(s.totals).toEqual({ cost_credits: 15, events: 5, unpriced_events: 1 });
    expect(s.by_category.models).toEqual({ cost_credits: 14, events: 3, unpriced_events: 0 });
    expect(s.by_model.map((m) => m.model_id)).toEqual(["m2", "m1"]);
    expect(s.by_day).toEqual({ "2026-11-01": 5, "2026-11-02": 10 });
    expect(s.by_payer_kind.unknown!.cost_credits).toBe(9);
    expect(s.by_project["bot-1"]?.cost_credits).toBe(5);
    expect(s.by_chat["chat-1"]?.events).toBe(2);
    expect(s.by_payer_id["user-1"]?.cost_credits).toBe(5);
    expect(s.truncated).toBe(false);
  });
  it("scopes by tenant and space, bounds the range, requires HMAC", async () => {
    const d1 = createFakeD1([USAGE_EVENTS]);
    d1.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,cost_credits,charge_micros,model_id,payer_kind,price_status) VALUES
      ('1','org-a','s1','llm_tokens',10,'2026-11-05 10:00:00',3,NULL,'m1','plan_quota',NULL),
      ('2','org-a','s2','llm_tokens',10,'2026-11-05 10:00:00',100,NULL,'m1','plan_quota',NULL),
      ('3','org-b','s1','llm_tokens',10,'2026-11-05 10:00:00',100,NULL,'m1','plan_quota',NULL),
      ('4','org-a','s1','llm_tokens',10,'2026-09-05 10:00:00',100,NULL,'m1','plan_quota',NULL),
      ('5','org-a','s1','llm_tokens',10,'2026-11-06 10:00:00',NULL,5750,'m1','plan_quota','priced'),
      ('6','org-a','s1','storage_bytes_written',512,'2026-11-07 10:00:00',NULL,0,NULL,'unknown','unpriced')`);
    const ok = await get(d1, "tenant_id=org-a&space_id=s1&from=2026-11-01&to=2026-11-30");
    expect(ok.status).toBe(200);
    expect(ok.body.totals).toEqual({ cost_credits: 3.575, events: 3, unpriced_events: 1 });
    expect(ok.body.window_usage.windows.every((row: { status: string; used_micros: number | null; limit_micros: number | null }) =>
      row.status === "unavailable" && row.used_micros === null && row.limit_micros === null)).toBe(true);
    expect((await get(d1, "tenant_id=org-b&space_id=s1&from=2026-11-01&to=2026-11-30")).status).toBe(400);
    expect((await get(d1, "space_id=s1&from=2026-01-01&to=2026-11-30")).status).toBe(400);
    expect((await get(d1, "space_id=s1", "org-a", false)).status).toBe(403);
  });

  it("counts ISO-stamped rows on the last day of the range (billing writers store toISOString)", async () => {
    const d1 = createFakeD1([USAGE_EVENTS]);
    d1.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,model_id,payer_kind,price_status) VALUES
      ('iso-today','org-a','s1','llm_tokens',10,'2026-11-30T19:48:54.202Z',50800,'m1','plan_quota','priced'),
      ('iso-first','org-a','s1','llm_tokens',10,'2026-11-01T00:00:01.000Z',10000,'m1','plan_quota','priced'),
      ('sql-first','org-a','s1','llm_tokens',10,'2026-11-01 00:00:02',10000,'m1','plan_quota','priced'),
      ('iso-before','org-a','s1','llm_tokens',10,'2026-10-31T23:59:59.000Z',10000,'m1','plan_quota','priced'),
      ('iso-after','org-a','s1','llm_tokens',10,'2026-11-30T21:00:00.000Z',10000,'m1','plan_quota','priced')`);
    const ok = await get(d1, "space_id=s1&from=2026-11-01T00:00:00Z&to=2026-11-30T20:00:00Z");
    expect(ok.status).toBe(200);
    expect(ok.body.totals.events).toBe(3);
    expect(ok.body.by_day).toEqual({ "2026-11-01": 2, "2026-11-30": 5.08 });
  });

  it("adds read-only window counters from the signed Space plan projection", async () => {
    const d1 = createFakeD1([USAGE_EVENTS, WINDOW_RESERVATIONS]);
    const now = new Date();
    d1.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,payer_kind,price_status)
      VALUES('window-1','org-a','s1','llm_tokens',10,?,70000,'plan_quota','priced')`).run(now.toISOString());
    const SPACES_WORKER = { fetch: vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe("/spaces/s1/plan");
      expect(request.headers.get("x-naelao-tenant-id")).toBe("org-a");
      expect(request.headers.get("x-naelao-internal-token")).toBeTruthy();
      return Response.json({ plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z",
        included_credits: 1_000, window_credits: { per5h: 50, perDay: 100, perWeek: 300 } } });
    }) } as unknown as Fetcher;
    const result = await get(d1, "space_id=s1", "org-a", true, SPACES_WORKER);
    expect(result.status).toBe(200);
    expect(result.body.window_usage.windows.find((row: { window: string }) => row.window === "day")).toMatchObject({
      status: "available", used_micros: 70_000, held_micros: 0, limit_micros: 1_000_000,
    });
    expect(result.body.window_usage.windows.find((row: { window: string }) => row.window === "cycle")).toMatchObject({
      status: "unavailable", used_micros: null, limit_micros: null,
    });
  });

  it("returns the first 5,000 aggregate rows and explicitly marks truncation", async () => {
    const d1 = createFakeD1([USAGE_EVENTS]);
    const insert = d1.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,cost_credits)
      VALUES(?, 'org-a','s1',?,1,'2026-11-05 10:00:00',1)`);
    for (let i = 0; i < 5_001; i++) insert.run(`row-${i}`, `meter-${i}`);
    const result = await get(d1, "space_id=s1&from=2026-11-01&to=2026-11-30");
    expect(result.status).toBe(200);
    expect(result.body.truncated).toBe(true);
    expect(result.body.totals.events).toBe(5_000);
  });

  it("summarizes a synthetic 100k-row Space ledger within the local 2s query budget", async () => {
    const d1 = createFakeD1([USAGE_EVENTS, "CREATE INDEX usage_summary_scope_time ON usage_events(org_id,space_id,recorded_at)"]);
    d1.db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<100000)
      INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,cost_credits,model_id,payer_kind,project_id,chat_id,payer_id)
      SELECT 'perf-'||n,'org-a','s1','llm_tokens',100,'2026-11-05 10:00:00',1,'model-'||(n%10),'plan_quota',
        'bot-'||(n%20),'chat-'||(n%50),'payer-'||(n%5) FROM seq`);
    const started = performance.now();
    const result = await get(d1, "space_id=s1&from=2026-11-01&to=2026-11-30");
    const elapsedMs = performance.now() - started;
    expect(result.status).toBe(200);
    expect(result.body.totals.events).toBe(100_000);
    expect(result.body.by_model.reduce((sum: number, row: { tokens: number }) => sum + row.tokens, 0)).toBe(10_000_000);
    expect(elapsedMs).toBeLessThan(2_000);
  });
});
