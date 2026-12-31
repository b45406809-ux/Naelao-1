import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1, type FakeD1 } from "../../../tests/stubs/d1-sqlite";
import { getUsageSummary, llmReservationAdmission, type QuotaLimits } from "./quota.js";

// D10.8.5 T0: the LLM meter shown to a builder (getUsageSummary) counts exactly the usage the
// admission gate counts. Two checks: an oracle with hand-computed values, and a boundary equality
// per plan and window (admission admits `limit - shown` and refuses one more token).

const ORG = "org-display-admission";
const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");
const USAGE_EVENTS = "CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 0,recorded_at TEXT NOT NULL,event_hash TEXT,schema_version INTEGER NOT NULL DEFAULT 1,payer_kind TEXT)";

interface Row { type: string; qty: number; schema: number; payer: string | null; at: string }

const STATES: Record<string, Row[]> = {
  empty: [],
  mixed_v2: [
    { type: "llm_tokens", qty: 7, schema: 2, payer: "plan_quota", at: "+0 seconds" },
    { type: "decision_tokens", qty: 3, schema: 2, payer: "plan_quota", at: "-2 days" },
    { type: "llm_tokens", qty: 100, schema: 2, payer: "byok", at: "+0 seconds" },
    { type: "llm_tokens", qty: 50, schema: 2, payer: "platform", at: "-9 days" },
    { type: "infra_credits", qty: 60, schema: 2, payer: "plan_quota", at: "+0 seconds" },
  ],
  legacy: [
    { type: "llm_tokens", qty: 40, schema: 1, payer: null, at: "-1 days" },
    { type: "llm_tokens", qty: 11, schema: 1, payer: "byok", at: "-30 days" },
    { type: "decision_tokens", qty: 5, schema: 1, payer: null, at: "+0 seconds" },
  ],
  older_plan_rows: [
    { type: "llm_tokens", qty: 9, schema: 2, payer: "plan_quota", at: "-40 days" },
    { type: "llm_tokens", qty: 4, schema: 2, payer: "plan_quota", at: "-3 days" },
  ],
};

function freshDb(rows: Row[]): FakeD1 {
  const db = createFakeD1([USAGE_EVENTS, migration("0098_llm_token_reservations.sql"), migration("0152_decision_call_reservations.sql")]);
  rows.forEach((row, index) => {
    db.prepare("INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,event_hash,schema_version,payer_kind) VALUES(?,?,?,?,?,datetime('now',?),?,?,?)")
      .bind(`e${index}`, ORG, "space-a", row.type, row.qty, row.at, `h${index}`, row.schema, row.payer).run();
  });
  return db;
}

/** Admission with exactly one window set, so the check isolates that window. */
async function admits(db: FakeD1, window: "daily" | "weekly" | "monthly", limit: number, estimate: number): Promise<boolean> {
  const base = { maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 0, maxMonthlyInfraCredits: 0,
    maxSttSecondsPerHour: 0, maxSttSecondsPerDay: 0, maxSttSecondsPerWeek: 0 };
  const limits = { ...base, ...(window === "daily" ? { maxDailyTokens: limit } : window === "weekly" ? { maxWeeklyTokens: limit } : { maxMonthlyTokens: limit }) } as QuotaLimits;
  const admission = llmReservationAdmission(ORG, estimate, limits, false);
  return (await db.prepare(`SELECT 1 AS ok WHERE ${admission.predicate}`).bind(...admission.bindings).first()) !== null;
}

describe("D10.8.5 display predicate equals admission predicate", () => {
  it("oracle: the shown LLM meter counts plan-charged and legacy rows only, never BYOK, platform-overflow or infra rows", async () => {
    const mixed = await getUsageSummary(freshDb(STATES.mixed_v2!) as unknown as D1Database, ORG, "llm_tokens", "growth");
    expect(mixed.daily.used).toBe(7);
    expect(mixed.weekly.used).toBe(10);
    const legacy = await getUsageSummary(freshDb(STATES.legacy!) as unknown as D1Database, ORG, "llm_tokens", "growth");
    expect(legacy.daily.used).toBe(5);
    expect(legacy.weekly.used).toBe(45);
  });

  it("boundary equality: for every state, plan and window, admission admits exactly the room the meter shows", async () => {
    for (const [name, rows] of Object.entries(STATES)) {
      for (const plan of ["free", "growth", "business"]) {
        const db = freshDb(rows);
        const summary = await getUsageSummary(db as unknown as D1Database, ORG, "llm_tokens", plan);
        for (const window of ["daily", "weekly", "monthly"] as const) {
          const { used, limit } = summary[window];
          if (!(limit > 0)) {
            // No ceiling on either side: admission builds no window for it, so it admits anything.
            expect(await admits(db, window, limit, 1), `${name}/${plan}/${window} has no ceiling`).toBe(true);
            continue;
          }
          expect(used, `${name}/${plan}/${window} within limit`).toBeLessThanOrEqual(limit);
          const room = limit - used;
          expect(await admits(db, window, limit, room), `${name}/${plan}/${window} admits its room`).toBe(true);
          expect(await admits(db, window, limit, room + 1), `${name}/${plan}/${window} refuses one more`).toBe(false);
        }
      }
    }
  });
});
