import { test, expect } from "@playwright/test";

const summary = {
  period: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-14T00:00:00.000Z" },
  totals: { cost_credits: 12, events: 3, unpriced_events: 0 },
  by_category: {}, by_model: [], by_day: {}, by_payer_kind: {}, by_payer_id: {}, by_chat: {},
  by_project: { "bot-alpha": { cost_credits: 8, events: 2, unpriced_events: 0 }, "bot-beta": { cost_credits: 4, events: 1, unpriced_events: 0 } },
  truncated: false,
  window_usage: { as_of: "2026-12-14T12:00:00.000Z", windows: [
    { window: "5h", status: "available", used_micros: 100000, held_micros: 20000, limit_micros: 500000, resets_at: "2026-12-14T15:00:00.000Z" },
    { window: "day", status: "available", used_micros: 200000, held_micros: 0, limit_micros: 1000000, resets_at: "2026-12-15T00:00:00.000Z" },
    { window: "week", status: "partial", used_micros: 300000, held_micros: 0, limit_micros: null, resets_at: "2026-12-15T00:00:00.000Z" },
    { window: "cycle", status: "unavailable", used_micros: null, held_micros: null, limit_micros: null, resets_at: null, reason: "cycle_attribution_unavailable" },
  ] },
};

test("Usage route renders synthetic windows and bot rows on phone and exports CSV", async ({ page }) => {
  const fixtureResponse = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(fixtureResponse.ok()).toBeTruthy();
  const { spaceId, productSlug } = await fixtureResponse.json() as { spaceId: string; productSlug: string };
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email: `usage-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Usage QA" },
  });
  expect(signup.status()).toBe(201);
  const session = await signup.json() as { end_user_id: string; session_token: string; expires_at: string };
  const verificationEmail = await page.request.get(`http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(session.end_user_id)}`);
  expect(verificationEmail.ok()).toBeTruthy();
  const { token } = await verificationEmail.json() as { token: string };
  const verified = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/verify-email`, { data: { token } });
  expect(verified.status()).toBe(200);
  const auth = { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id };
  const child = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/spaces`, { headers: auth, data: { name: "Usage QA" } });
  expect(child.status()).toBe(201);
  const { id: activeSpaceId } = await child.json() as { id: string };
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return route.continue();
    return route.abort("blockedbyclient");
  });
  await page.addInitScript(({ id, credentials, active }) => {
    localStorage.setItem(`naelao_product_session:${id}`, JSON.stringify(credentials));
    sessionStorage.setItem(`naelao:active-space:${id}`, JSON.stringify({ id: active, name: "Usage QA" }));
  }, { id: spaceId, credentials: session, active: activeSpaceId });
  await page.route(`**/v1/spaces/${activeSpaceId}/usage?**`, route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(summary) }));
  await page.route(`**/v1/spaces/${activeSpaceId}/plan`, route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ plan: null }) }));
  await page.goto(`/p/${productSlug}/usage`);
  await expect(page.getByRole("heading", { name: "Usage", exact: true })).toBeVisible();
  await expect(page.getByText("5-hour window", { exact: true })).toBeVisible();
  await expect(page.getByText(/Next usage expiry or reset: Dec 14, 2026, 3:00 PM UTC\./)).toBeVisible();
  await expect(page.getByText(/Next usage expiry or reset: Dec 15, 2026, 12:00 AM UTC\./).first()).toBeVisible();
  await expect(page.getByText("Usage data is unavailable for this window.")).toBeVisible();
  const botDisclosure = page.locator("details").filter({ has: page.getByText("Usage by bot", { exact: true }) });
  await expect(botDisclosure).toHaveCount(1);
  await expect(botDisclosure).not.toHaveAttribute("open", "");
  await expect(botDisclosure.getByText("bot-alpha")).toBeHidden();
  const beforeOpen = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  console.log("usage mobile width before bot disclosure", beforeOpen);
  expect(beforeOpen.scroll).toBeLessThanOrEqual(beforeOpen.client);
  await botDisclosure.locator("summary").click();
  await expect(botDisclosure).toHaveAttribute("open", "");
  await expect(botDisclosure.getByText("bot-alpha")).toBeVisible();
  await expect(botDisclosure.getByText("8", { exact: true })).toBeVisible();
  await expect(botDisclosure.getByText("bot-beta")).toBeVisible();
  await expect(botDisclosure.getByText("4", { exact: true })).toBeVisible();
  const afterOpen = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  console.log("usage mobile width after bot disclosure", afterOpen);
  expect(afterOpen.scroll).toBeLessThanOrEqual(afterOpen.client);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^space-usage-.*\.csv$/);
  const csv = await download.createReadStream();
  let contents = "";
  for await (const chunk of csv!) contents += chunk.toString();
  expect(contents).toContain('"total","all","3"');
  expect(contents).toContain('"bot","bot-alpha","2","","8","0"');
  expect(contents).toContain('"bot","bot-beta","1","","4","0"');
});
