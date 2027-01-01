// Staging deploy check, Whop SANDBOX only: can our key make a seller account, open its identity checks, and take our
// fee on a one-time and on a monthly payment? Prints what Whop answered, never a key. It never fails the deploy.
const API = "https://sandbox-api.whop.com/api/v1";
const key = (process.env.WHOP_API_KEY ?? "").trim();
const say = (line) => console.log(`::notice::whop sellers (sandbox): ${line}`);

async function post(path, body) {
  const response = await fetch(`${API}${path}`, { method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = await response.json().catch(() => ({}));
  say(`${path} ${response.status}${response.ok ? "" : ` ${String(answer?.error?.message ?? "").slice(0, 300).replaceAll(key, "***")}`}`);
  return response.ok ? answer : null;
}

try {
  if (!key) say("not tried: WHOP_API_KEY is not set");
  else {
    const seller = await post("/accounts", { title: "Naelao test seller", external_id: "naelao-probe-seller" });
    if (seller?.id) {
      await post("/account_links", { account_id: seller.id, use_case: "account_onboarding", return_url: "https://naelao-shell-staging.pages.dev", refresh_url: "https://naelao-shell-staging.pages.dev" });
      for (const plan of [{ plan_type: "one_time", initial_price: 20 }, { plan_type: "renewal", initial_price: 0, renewal_price: 20, billing_period: 30 }]) {
        say(`checkout with our fee, ${plan.plan_type}:`);
        await post("/checkout_configurations", { mode: "payment", metadata: { naelao_site: "probe" }, plan: { company_id: seller.id, currency: "usd", application_fee_amount: 2, ...plan } });
      }
    }
  }
} catch (error) { say(`not finished: ${error instanceof Error ? error.name : "unknown"}`); }
