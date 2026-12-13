import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";

const secret = "usage-summary-micro-precedence-test-secret";
const schema = [
  `CREATE TABLE usage_events(
    id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,
    recorded_at TEXT NOT NULL,cost_credits INTEGER,charge_micros INTEGER,model_id TEXT,payer_kind TEXT,price_status TEXT,
    project_id TEXT,chat_id TEXT,payer_id TEXT)`,
  `CREATE TABLE llm_token_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,
    max_charge_micros INTEGER,created_at TEXT NOT NULL,expires_at TEXT NOT NULL)`,
  `CREATE TABLE decision_call_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,
    max_credits INTEGER NOT NULL,created_at TEXT NOT NULL)`,
  `CREATE TABLE workflow_budget_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,
    credits INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL)`,
  `CREATE TABLE managed_service_credit_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,
    credits INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT)`,
];

describe("usage summary micro-USD precedence", () => {
  it("uses charge_micros when present, reads legacy credits only when absent, and preserves attribution/history", async () => {
    const d1 = createFakeD1(schema);
    d1.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,cost_credits,charge_micros,model_id,payer_kind,price_status,project_id,chat_id,payer_id) VALUES
      ('priced','org-a','space-a','project_llm_tokens',12,'2026-12-01 10:00:00',999,5750,'model-a','plan_quota','priced','project-a','chat-a','user-a'),
      ('legacy','org-a','space-a','project_llm_tokens',4,'2026-12-02 10:00:00',3,NULL,'model-a','plan_quota',NULL,'project-b','chat-b','user-b')`);

    const response = await billing.fetch(
      new Request(
        "http://billing/internal/usage/summary?space_id=space-a&from=2026-12-01&to=2026-12-03",
        {
          headers: {
            "x-naelao-tenant-id": "org-a",
            "x-naelao-internal-token": await mintInternalToken(secret, "org-a"),
          },
        }
      ),
      { PLATFORM_DB: d1, PLATFORM_SECRET: secret } as never,
      { waitUntil() {} } as never
    );
    const body = (await response.json()) as {
      totals: { cost_credits: number; events: number };
      by_project: Record<string, { cost_credits: number; events: number }>;
      by_chat: Record<string, { cost_credits: number; events: number }>;
      by_payer_id: Record<string, { cost_credits: number; events: number }>;
    };

    expect(response.status).toBe(200);
    expect(body.totals).toEqual({
      cost_credits: 3.575,
      events: 2,
      unpriced_events: 0,
    });
    expect(body.by_project).toMatchObject({
      "project-a": { cost_credits: 0.575, events: 1 },
      "project-b": { cost_credits: 3, events: 1 },
    });
    expect(body.by_chat["chat-a"]).toMatchObject({
      cost_credits: 0.575,
      events: 1,
    });
    expect(body.by_payer_id["user-a"]).toMatchObject({
      cost_credits: 0.575,
      events: 1,
    });
    expect(
      d1.db
        .prepare(
          "SELECT cost_credits,charge_micros FROM usage_events WHERE id='priced'"
        )
        .get()
    ).toEqual({ cost_credits: 999, charge_micros: 5750 });
  });
});
