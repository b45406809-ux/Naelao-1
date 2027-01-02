// Staging deploy check, Whop SANDBOX only: can our key make a seller account, open its identity checks, and take our
// fee on a one-time and on a monthly payment? Prints statuses and Whop's error words, never a key, link or token.
// No email address is sent, so Whop writes to nobody. It reuses one test seller and never fails the deploy.
// Remove this script and its deploy step once the answers are written in master spec Part 37.
const API = "https://sandbox-api.whop.com/api/v1";
const key = (process.env.WHOP_API_KEY ?? "").trim();
const say = (line) => console.log(`::notice::whop sellers (sandbox): ${line}`);

async function ask(method, path, body) {
  // Sandbox only, whatever else changes.
  if (new URL(`${API}${path}`).hostname !== "sandbox-api.whop.com") throw new Error("not_sandbox");
  const response = await fetch(`${API}${path}`, { method, signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const answer = await response.json().catch(() => ({}));
  say(`${method} ${path.split("?")[0]} ${response.status}${response.ok ? "" : ` ${String(answer?.error?.message ?? "").slice(0, 300).replaceAll(key, "***")}`}`);
  return response.ok ? answer : null;
}

try {
  if (!key) say("not tried: WHOP_API_KEY is not set");
  else {
    const held = await ask("GET", "/accounts?first=50");
    const seller = held?.data?.find((account) => account.external_id === "naelao-probe-seller" || account.title === "Naelao test seller")
      ?? await ask("POST", "/accounts", { title: "Naelao test seller", external_id: "naelao-probe-seller" });
    if (seller?.id) {
      await ask("POST", "/account_links", { account_id: seller.id, use_case: "account_onboarding", return_url: "https://naelao-shell-staging.pages.dev", refresh_url: "https://naelao-shell-staging.pages.dev" });
      for (const plan of [{ plan_type: "one_time", initial_price: 20 }, { plan_type: "renewal", initial_price: 0, renewal_price: 20, billing_period: 30 }]) {
        say(`checkout with our fee, ${plan.plan_type}:`);
        await ask("POST", "/checkout_configurations", { mode: "payment", metadata: { naelao_site: "probe" }, plan: { company_id: seller.id, currency: "usd", application_fee_amount: 2, ...plan } });
      }
    }
  }
} catch (error) { say(`not finished: ${error instanceof Error ? error.name : "unknown"}`); }
