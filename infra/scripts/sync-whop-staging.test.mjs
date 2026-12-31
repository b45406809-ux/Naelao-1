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

function sandbox(variants) {
  const posts = [];
  const fetcher = async (url, init) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    if (init?.method === "POST") {
      const body = JSON.parse(init.body);
      posts.push([path, body]);
      return new Response(JSON.stringify({ id: path === "/products" ? "prod_c" : `plan_new${body.initial_price}` }));
    }
    return new Response(JSON.stringify({ data: path === "/accounts" ? [{ id: "biz_1" }] : path === "/variants" ? variants : [] }));
  };
  return { fetcher, posts };
}

test("creates the missing top-up packs once and reports a wrong plan price", async () => {
  const { fetcher, posts } = sandbox([{ id: "plan_G1", renewal_price: 49, account: { id: "biz_1" } }, { id: "plan_B1", renewal_price: 99 },
    { id: "plan_T1", billing_type: "one_time", initial_price: 12, metadata: { naelao_topup: "1000" } }]);
  const { secrets, notes } = await resolveWhop({ ...env, WHOP_GROWTH_PLAN_ID: "plan_G1" }, fetcher);
  assert.deepEqual([secrets.WHOP_TOPUP_1000_PLAN_ID, secrets.WHOP_TOPUP_5000_PLAN_ID, secrets.WHOP_TOPUP_20000_PLAN_ID], ["plan_T1", "plan_new55", "plan_new200"]);
  assert.deepEqual(posts.map(([path]) => path), ["/products", "/variants", "/variants"]);
  assert.ok(notes.some((note) => note.startsWith("growth: WRONG PRICE")));
  assert.ok(notes.includes("business: priced at $99"));
});

test("creates nothing when the account cannot be read", async () => {
  let posted = 0;
  const { secrets } = await resolveWhop(env, async (_url, init) => { if (init?.method === "POST") posted++; return new Response("{}", { status: 403 }); });
  assert.equal(posted, 0);
  assert.equal(secrets.WHOP_TOPUP_1000_PLAN_ID, undefined);
});

test("takes the plan at the right price when an older one with the same name is still there", async () => {
  const { fetcher } = sandbox([{ id: "plan_old", title: "Growth", renewal_price: 10 }, { id: "plan_new", title: "Growth", renewal_price: 29 }]);
  const { secrets, notes } = await resolveWhop({ ...env, WHOP_GROWTH_PLAN_ID: "https://sandbox.whop.com/x/growth" }, fetcher);
  assert.equal(secrets.WHOP_GROWTH_PLAN_ID, "plan_new");
  assert.ok(notes.includes("growth: priced at $29"));
});
