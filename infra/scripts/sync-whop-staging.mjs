// 11.G1: copy the owner's Whop SANDBOX secrets from GitHub into the staging billing Worker. Runs in the staging
// deploy. Never prints a value. A plan value that is not a `plan_` id (a product link, say) is looked up with the key.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const API = "https://sandbox-api.whop.com/api/v1";
const PLANS = [["WHOP_GROWTH_PLAN_ID", "WHOP_CUSTOMER_GROWTH_PLAN_ID", "growth"], ["WHOP_BUSINESS_PLAN_ID", "WHOP_CUSTOMER_BUSINESS_PLAN_ID", "business"]];

/** Returns { secrets, notes }. `secrets` holds only what is safe to store; `notes` never holds a value. */
export async function resolveWhop(env, fetcher = fetch) {
  const notes = [], secrets = {};
  const value = (name) => (env[name] ?? "").trim();
  const key = value("WHOP_API_KEY");
  for (const name of ["WHOP_API_KEY", "WHOP_PLATFORM_PLAN_WEBHOOK_SECRET", "WHOP_GROWTH_PLAN_ID", "WHOP_BUSINESS_PLAN_ID"]) if (!value(name)) notes.push(`${name}: not set in GitHub`);
  if (!key) return { secrets, notes };
  const get = async (path) => {
    const response = await fetcher(`${API}${path}`, { headers: { authorization: `Bearer ${key}` } });
    if (!response.ok) throw new Error(`Whop sandbox answered ${response.status} for ${path.split("?")[0]}`);
    return response.json();
  };
  secrets.WHOP_API_KEY = key;
  const hook = value("WHOP_PLATFORM_PLAN_WEBHOOK_SECRET");
  if (hook) { secrets.WHOP_PLATFORM_PLAN_WEBHOOK_SECRET = hook; if (!hook.startsWith("ws_")) notes.push("WHOP_PLATFORM_PLAN_WEBHOOK_SECRET: does not start with ws_"); }
  // Whop calls a plan a "variant" (ids still start `plan_`). Variants and products are listed per account.
  const all = async (path) => {
    const rows = [];
    for (let after = "", page = 0; page < 10; page++) {
      const body = await get(`${path}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
      rows.push(...(body.data ?? []));
      if (!body.page_info?.has_next_page) break;
      after = body.page_info.end_cursor;
    }
    return rows;
  };
  let listed = null;
  const list = async () => {
    if (listed) return listed;
    listed = { variants: [], products: [] };
    for (const account of await all("/accounts?first=50")) {
      const id = encodeURIComponent(account.id);
      listed.variants.push(...await all(`/variants?account_id=${id}&first=50`));
      // Only needed to match a product page link; a key without that permission can still match by name.
      listed.products.push(...await all(`/products?account_id=${id}&first=50`).catch(() => []));
    }
    return listed;
  };
  for (const [name, customer, tier] of PLANS) {
    let id = value(name);
    if (!id) continue;
    const given = /plan_[A-Za-z0-9]+/.exec(id)?.[0];
    if (given) { id = given; notes.push(`${name}: holds a plan id`); }
    else {
      try {
        const { variants, products } = await list();
        const slug = id.split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop().toLowerCase();
        const page = products.find((product) => String(product.route ?? "").toLowerCase() === slug);
        const found = variants.filter((plan) => page ? plan.product?.id === page.id
          : [plan.title, plan.product?.title].some((text) => String(text ?? "").toLowerCase().includes(tier)));
        if (found.length !== 1) { notes.push(`${name}: not a plan_ id, and ${found.length} sandbox plans match it (of ${variants.length})`); continue; }
        id = found[0].id;
        notes.push(`${name}: not a plan_ id, found the plan in the sandbox account`);
      } catch (error) { notes.push(`${name}: not a plan_ id, and the lookup failed (${error.message})`); continue; }
    }
    secrets[name] = id; secrets[customer] = id;
  }
  // Credit top-up packs: plan ids only, no lookup.
  for (const credits of [1000, 5000, 20000]) {
    const name = `WHOP_TOPUP_${credits}_PLAN_ID`;
    if (/^plan_[A-Za-z0-9]+$/.test(value(name))) secrets[name] = value(name);
    else if (value(name)) notes.push(`${name}: not a plan_ id`);
  }
  return { secrets, notes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { secrets, notes } = await resolveWhop(process.env);
  for (const note of notes) console.log(`whop: ${note}`);
  if (!Object.keys(secrets).length) { console.log("whop: nothing to load"); process.exit(0); }
  const put = spawnSync("npx", ["wrangler", "secret", "bulk", "--name", "naelao-billing-staging"], { input: JSON.stringify(secrets), stdio: ["pipe", "ignore", "inherit"] });
  if (put.status !== 0) process.exit(put.status ?? 1);
  console.log(`whop: loaded ${Object.keys(secrets).join(", ")}`);
}
