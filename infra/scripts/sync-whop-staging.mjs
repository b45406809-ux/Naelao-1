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
  let listed = null;
  const list = async () => {
    if (listed) return listed;
    const companies = (await get("/companies")).data ?? [];
    listed = [];
    for (const company of companies) listed.push(...((await get(`/plans?company_id=${encodeURIComponent(company.id)}`)).data ?? []));
    return listed;
  };
  for (const [name, customer, tier] of PLANS) {
    let id = value(name);
    if (!id) continue;
    if (!/^plan_[A-Za-z0-9]+$/.test(id)) {
      try {
        const found = (await list()).filter((plan) => [plan.title, plan.product?.title, plan.product?.route, plan.purchase_url].some((text) => String(text ?? "").toLowerCase().includes(tier)));
        if (found.length !== 1) { notes.push(`${name}: not a plan_ id, and ${found.length} sandbox plans match "${tier}"`); continue; }
        id = found[0].id;
        notes.push(`${name}: not a plan_ id, used the one sandbox plan matching "${tier}"`);
      } catch (error) { notes.push(`${name}: not a plan_ id, and the lookup failed (${error.message})`); continue; }
    } else notes.push(`${name}: looks like a plan id`);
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
