// 11.G1: an in-app notice when a Space's plan credits cross 50/80/100%, once per threshold per cycle.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { runSpaceCreditAlerts } from "./space-credit-alerts.js";

const migration = readFileSync(new URL("../../../infra/migrations/0374_space_credit_alerts.sql", import.meta.url), "utf8");
const now = new Date("2026-11-20T12:00:00Z");

function setup(thresholds: number[] | undefined = undefined) {
  const d1 = createFakeD1([`CREATE TABLE usage_events(org_id TEXT,space_id TEXT,recorded_at TEXT,cost_credits INTEGER,charge_micros INTEGER)`, migration]);
  const posted: Array<{ kind: string; title: string; severity: string; space_id: string }> = [];
  let fail = false;
  const spaces = { fetch: vi.fn(async (request: Request) => {
    if (request.url.endsWith("/plan")) return Response.json({ plan: { cycle_start: "2026-11-01T00:00:00Z", cycle_end: "2026-12-01T00:00:00Z", included_credits: 100 }, ...(thresholds ? { alert_thresholds: thresholds } : {}) });
    if (fail) return new Response("no", { status: 500 });
    posted.push(await request.json()); return Response.json({ ok: true }, { status: 201 });
  }) } as unknown as Fetcher;
  const spend = (credits: number, at = "2026-11-20 11:00:00") => d1.db.exec(`INSERT INTO usage_events VALUES('org-a','s1','${at}',${credits},NULL)`);
  const run = () => runSpaceCreditAlerts({ PLATFORM_DB: d1 as unknown as D1Database, PLATFORM_SECRET: "secret", SPACES_WORKER: spaces }, now);
  return { posted, spend, run, failing: (value: boolean) => { fail = value; } };
}

describe("space credit alerts", () => {
  it("alerts at 80% and 100% by default, once each", async () => {
    const h = setup();
    h.spend(60); await h.run();
    expect(h.posted).toHaveLength(0);
    h.spend(25); await h.run(); await h.run();
    expect(h.posted).toEqual([expect.objectContaining({ kind: "usage_alert", space_id: "s1", severity: "warning", title: "85% of this month's credits are used" })]);
    h.spend(20); await h.run();
    expect(h.posted[1]).toMatchObject({ severity: "critical", title: "This month's credits are used up" });
  });
  it("sends one notice when several thresholds are crossed at once", async () => {
    const h = setup([50, 80, 100]);
    h.spend(120); await h.run(); await h.run();
    expect(h.posted).toHaveLength(1);
  });
  it("ignores spending before the cycle and tries again after a failed delivery", async () => {
    const h = setup([50]);
    h.spend(90, "2026-10-30 10:00:00"); h.spend(10); await h.run();
    expect(h.posted).toHaveLength(0);
    h.spend(45); h.failing(true); await h.run();
    h.failing(false); await h.run();
    expect(h.posted).toHaveLength(1);
  });
});
