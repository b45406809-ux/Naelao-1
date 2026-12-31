// 11.G1: copy the owner's Whop SANDBOX secrets from GitHub into the staging billing Worker. Runs in the staging
// deploy. Never prints a value. A plan value that is not a `plan_` id (a product link, say) is looked up with the key.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const API = "https://sandbox-api.whop.com/api/v1";
// The one-time credit packs (billing-core CREDIT_TOPUP_PACKS) and the shared plans' monthly prices.
const PACKS = [[1000, 12], [5000, 55], [20000, 200]];
const PRICES = { growth: 29, business: 99 };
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
    const found = { variants: [], products: [], accounts: [] };
    for (const account of await all("/accounts?first=50")) {
      found.accounts.push(account.id);
      const id = encodeURIComponent(account.id);
      found.variants.push(...await all(`/variants?account_id=${id}&first=50`));
      // Only needed to match a product page link; a key without that permission can still match by name.
      found.products.push(...await all(`/products?account_id=${id}&first=50`).catch(() => []));
    }
    // Kept only when complete, so a half-read list never leads to a duplicate being created.
    return (listed = found);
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
        let found = variants.filter((plan) => page ? plan.product?.id === page.id
          : [plan.title, plan.product?.title].some((text) => String(text ?? "").toLowerCase().includes(tier)));
        // A price changed by making a new plan leaves the old one behind: the one at the right price is meant.
        const priced = found.filter((plan) => Number(plan.renewal_price) === PRICES[tier]);
        if (found.length > 1 && priced.length === 1) found = priced;
        if (found.length !== 1) { notes.push(`${name}: not a plan_ id, and ${found.length} sandbox plans match it (of ${variants.length})`); continue; }
        id = found[0].id;
        notes.push(`${name}: not a plan_ id, found the plan in the sandbox account`);
      } catch (error) { notes.push(`${name}: not a plan_ id, and the lookup failed (${error.message})`); continue; }
    }
    secrets[name] = id; secrets[customer] = id;
  }
  // The shared plans' prices are only checked here, never changed.
  try {
    const { variants } = await list();
    for (const [name, , tier] of PLANS) {
      const plan = variants.find((item) => item.id === secrets[name]);
      const price = Number(plan?.renewal_price);
      if (plan) notes.push(price === PRICES[tier] ? `${tier}: priced at $${PRICES[tier]}` : `${tier}: WRONG PRICE, the sandbox plan renews at $${price}, expected $${PRICES[tier]}`);
    }
  } catch (error) { notes.push(`plan prices not checked (${error.message})`); }

  // Credit top-up packs: an id set in GitHub wins; else find the pack in the sandbox account, else create it.
  const post = async (path, body, once) => {
    const response = await fetcher(`${API}${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": once } });
    if (!response.ok) throw new Error(`Whop sandbox answered ${response.status} for ${path}`);
    return response.json();
  };
  let shelf = null;
  for (const [credits, usd] of PACKS) {
    const name = `WHOP_TOPUP_${credits}_PLAN_ID`;
    if (/^plan_[A-Za-z0-9]+$/.test(value(name))) { secrets[name] = value(name); continue; }
    try {
      const { variants, products, accounts } = await list();
      const found = variants.find((plan) => plan.metadata?.naelao_topup === String(credits) && plan.billing_type === "one_time" && Number(plan.initial_price) === usd);
      if (found) { secrets[name] = found.id; notes.push(`${name}: found the $${usd} pack in the sandbox account`); continue; }
      // Sell the packs from the account that sells the plans.
      const account = variants.find((plan) => plan.id === secrets.WHOP_GROWTH_PLAN_ID)?.account?.id ?? accounts[0];
      if (!account) throw new Error("no sandbox account");
      shelf ??= products.find((product) => product.title === "Naelao credits")?.id
        ?? (await post("/products", { account_id: account, title: "Naelao credits" }, "naelao-credits-product")).id;
      const made = await post("/variants", { account_id: account, product_id: shelf, title: `${credits} credits`, billing_type: "one_time",
        initial_price: usd, currency: "usd", release_method: "buy_now", visibility: "quick_link", unlimited_stock: true,
        metadata: { naelao_topup: String(credits) } }, `naelao-topup-${credits}-${usd}`);
      if (!/^plan_[A-Za-z0-9]+$/.test(made.id ?? "")) throw new Error("Whop sandbox returned no plan id");
      secrets[name] = made.id;
      notes.push(`${name}: created the $${usd} pack in the sandbox account`);
    } catch (error) { notes.push(`${name}: not set up (${error.message})`); }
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
