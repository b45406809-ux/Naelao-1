import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveWhop } from "./sync-whop-staging.mjs";

const env = { WHOP_API_KEY: "key-1", WHOP_PLATFORM_PLAN_WEBHOOK_SECRET: "ws_abc", WHOP_GROWTH_PLAN_ID: "https://sandbox.whop.com/naelao/growth-page", WHOP_BUSINESS_PLAN_ID: "plan_B1" };
const fake = async (url) => new Response(JSON.stringify(String(url).includes("/accounts") ? { data: [{ id: "biz_1" }] }
  : String(url).includes("/products") ? { data: [{ id: "prod_1", route: "growth-page" }] }
    : { data: [{ id: "plan_G1", title: null, product: { id: "prod_1", title: "Monthly" } }, { id: "plan_B1", title: "Business", product: { id: "prod_2", title: "Business plan" } }] }));

test("keeps plan ids, looks up anything else, and never puts a value in a note", async () => {
  const { secrets, notes } = await resolveWhop(env, fake);
  assert.equal(secrets.WHOP_GROWTH_PLAN_ID, "plan_G1");
  assert.equal(secrets.WHOP_CUSTOMER_GROWTH_PLAN_ID, "plan_G1");
  assert.equal(secrets.WHOP_CUSTOMER_BUSINESS_PLAN_ID, "plan_B1");
  for (const value of Object.values(env)) assert.ok(!notes.join("\n").includes(value), "a note leaked a value");
});

test("loads nothing without a key, and skips a plan it cannot resolve", async () => {
  assert.deepEqual((await resolveWhop({}, fake)).secrets, {});
  const { secrets } = await resolveWhop(env, async () => new Response("{}", { status: 401 }));
  assert.equal(secrets.WHOP_GROWTH_PLAN_ID, undefined);
  assert.equal(secrets.WHOP_BUSINESS_PLAN_ID, "plan_B1");
});
