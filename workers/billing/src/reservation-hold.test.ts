/** Replay of a staging run (2027-01-01): a new Free account was refused after about one credit of real use, because
 *  each hold counted a token as a millionth of a dollar. The sizes are that run's refused and admitted calls. */
import { describe, expect, it } from "vitest";
import { tokenChargeMicrosAtPrice } from "@naelao/billing-core";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import { llmReservationAdmission, planQuotaLimits } from "./quota.js";

const OUTPUT_CAP = 8_000;
/** z-ai/glm-5.3-flash on OpenRouter. */
const PRICE = [0.000000075, 0.00000025] as const;

/** How many worker calls of `input` tokens can be held at once in Free's 5-hour window of 15 credits. */
function heldAtOnce(input: number, priced: boolean, computerCredits = 0): number {
  const storage = createDOStorage();
  storage.sql.exec(`CREATE TABLE usage_events(org_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,schema_version INTEGER,payer_kind TEXT,charge_micros INTEGER,credit_micros INTEGER,originator_user_id TEXT);
    CREATE TABLE llm_token_reservations(org_id TEXT,run_id TEXT,status TEXT,expires_at TEXT,estimated_tokens INTEGER,max_charge_micros INTEGER,hold_micros INTEGER,originator_user_id TEXT,created_at TEXT DEFAULT(datetime('now')));
    CREATE TABLE decision_call_reservations(org_id TEXT,status TEXT,created_at TEXT,max_tokens INTEGER,max_credits INTEGER,originator_user_id TEXT);
    CREATE TABLE workflow_budget_reservations(org_id TEXT,status TEXT,expires_at TEXT,credits REAL,originator_user_id TEXT);
    CREATE TABLE managed_service_credit_reservations(org_id TEXT,status TEXT,expires_at TEXT,credits REAL,originator_user_id TEXT);`);
  const limits = { ...planQuotaLimits("free", true, true), windows: [{ kind: "5h" as const, start: new Date(Date.now() - 60_000).toISOString(), resetsAt: "", limitMicros: 150_000 }] };
  if (computerCredits) storage.sql.exec("INSERT INTO workflow_budget_reservations(org_id,status,expires_at,credits) VALUES('org','held',datetime('now','+10 minutes'),?)", computerCredits);
  const hold = priced ? tokenChargeMicrosAtPrice(input, OUTPUT_CAP, ...PRICE) : null;
  for (let admitted = 0; admitted < 1_000; admitted += 1) {
    const gate = llmReservationAdmission("org", input + OUTPUT_CAP, limits, false, true, undefined, hold ?? input + OUTPUT_CAP);
    if (!storage.sql.exec(`SELECT 1 WHERE ${gate.predicate}`, ...gate.bindings).toArray().length) return admitted;
    storage.sql.exec("INSERT INTO llm_token_reservations(org_id,run_id,status,expires_at,estimated_tokens,hold_micros) VALUES('org','r','held',datetime('now','+10 minutes'),?,?)", input + OUTPUT_CAP, hold);
  }
  return 1_000;
}

describe("what a new Free account can hold in 5 hours", () => {
  it("fits one 90k-token worker when tokens are counted as money, and thirteen at the model's price", () => {
    expect([heldAtOnce(90_224, false), heldAtOnce(90_224, true)]).toEqual([1, 13]);
    expect([heldAtOnce(42_892, false), heldAtOnce(42_892, true)]).toEqual([2, 22]);
  });

  it("still counts a running cloud computer's hold in full credits", () => {
    // 13 calls fit the window alone; half of it held by a computer leaves room for fewer.
    expect(heldAtOnce(90_224, true, 7.5)).toBeLessThan(heldAtOnce(90_224, true));
  });
});
