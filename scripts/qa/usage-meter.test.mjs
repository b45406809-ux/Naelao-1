import { test } from "node:test";
import assert from "node:assert/strict";
import { meterReading, meterDelta, runUsageMeter } from "./usage-meter.mjs";

const summary = (used) => ({ totals: { events: 2, cost_credits: 5 },
  window_usage: { windows: [{ window: "5h", used_micros: 1 }, { window: "day", status: "partial", used_micros: used }] } });

test("reads the day window and the event totals", () => {
  assert.deepEqual(meterReading(summary(50800)), { used_micros: 50800, window_status: "partial", events: 2, cost_credits: 5 });
  assert.deepEqual(meterReading({}), { used_micros: null, window_status: "missing", events: 0, cost_credits: 0 });
});

test("settles the delta in dollars and refuses an unavailable meter", () => {
  assert.deepEqual(meterDelta(50800, { used_micros: 101600 }), { actual_usd: 0.0508, used_micros_delta: 50800 });
  assert.deepEqual(meterDelta(100, { used_micros: 50 }), { actual_usd: 0, used_micros_delta: 0 });
  assert.equal(meterDelta(100, { used_micros: null }).reason, "meter_unavailable");
  assert.equal(meterDelta(Number.NaN, { used_micros: 5 }).reason, "meter_unavailable");
});

test("logs in with the product session and reads the Space usage route", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push([init.method, new URL(url).pathname, init.headers.get("authorization") ? "auth" : "anon"]);
    if (new URL(url).pathname.endsWith("/end-users/login")) {
      return new Response(JSON.stringify({ end_user_id: "u1", session_token: "nps_x" }), { status: 200 });
    }
    return new Response(JSON.stringify(summary(2000)), { status: 200 });
  };
  const env = { QA_ACCOUNT_1_EMAIL: "a@example.com", QA_ACCOUNT_1_PASSWORD: "pw" };
  const result = await runUsageMeter(["delta", "--space", "space-1", "--before", "1000"], { env, fetcher });
  assert.equal(result.actual_usd, 0.001);
  assert.deepEqual(calls[1], ["GET", "/v1/spaces/space-1/usage", "auth"]);
  await assert.rejects(runUsageMeter(["read"], { env, fetcher }), /usage_meter_usage/);
});
