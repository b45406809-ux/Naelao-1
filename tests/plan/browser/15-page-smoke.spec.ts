import { expect, test, type Page } from "@playwright/test";
import { DASHBOARD, MARKET, PORTAL, SHELL, SLUG, signInDashboard, stubApi } from "../support/stub-api";

// D22.M3.1: one load-and-see smoke test for every page that no journey spec covers. API calls made by the
// page are answered here, so each test exercises the route's own rendering and nothing behind it.

async function heading(page: Page, url: string, name: string | RegExp) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name, exact: typeof name === "string" }).first()).toBeVisible({ timeout: 60_000 });
}

test.beforeEach(async ({ page }) => { await stubApi(page); });

test.describe("shell", () => {
  for (const [path, title] of [
    ["/", "Naelao"],
    ["/auth/google/callback", "You're not signed in"],
    [`/p/${SLUG}/login`, "Your crew is waiting"],
    [`/p/${SLUG}/docs`, "Naelao help"],
    [`/p/${SLUG}/signup`, "Hire your first bot"],
    [`/p/${SLUG}/forgot-password`, "Reset your password"],
    [`/p/${SLUG}/reset-password#token=smoke`, "Set a new password"],
    [`/p/${SLUG}/verify-email`, "Confirm your email"],
    [`/p/${SLUG}/accept-invitation`, "This invite doesn't work"],
  ] as const) {
    test(`D22.M3.1 shell ${path}`, async ({ page }) => { await heading(page, `${SHELL}${path}`, title); });
  }
});

test.describe("shell public pages", () => {
  test("D22.M3.1 shell /status shows the checked components", async ({ page }) => {
    await page.route("**/api/naelao/v1/status", (route) => route.fulfill({ json: { generated_at: "2026-12-31T10:00:00.000Z", overall: "operational", incidents: [], components: [{ id: "chat", name: "Chat", status: "operational", uptime_pct: 100, days: [] }] } }));
    await heading(page, `${SHELL}/status`, "Naelao status");
    await expect(page.getByText("Everything is working")).toBeVisible();
  });
  test("D22.M3.1 shell /p/[slug]/accessibility is in the chosen language", async ({ page, context }) => {
    await heading(page, `${SHELL}/p/${SLUG}/accessibility`, /accessibility/i);
    await context.addCookies([{ name: "naelao_locale", value: "ar", url: SHELL }]);
    await heading(page, `${SHELL}/p/${SLUG}/accessibility`, /[\u0600-\u06FF]/);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  });
});

test.describe("dashboard", () => {
  test("D22.M3.1 dashboard / sends a signed-out visitor to sign in", async ({ page }) => {
    await page.goto(`${DASHBOARD}/`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(`${DASHBOARD}/login`, { timeout: 60_000 });
  });
  test("D22.M3.1 dashboard /login", async ({ page }) => { await heading(page, `${DASHBOARD}/login`, "Naelao"); });
  test("D22.M3.1 dashboard /reset-password", async ({ page }) => { await heading(page, `${DASHBOARD}/reset-password`, "Reset your password"); });
  test("D22.M3.1 dashboard /dashboard/spaces redirects to the overview", async ({ page }) => {
    await signInDashboard(page);
    await heading(page, `${DASHBOARD}/dashboard/spaces`, "Launchpad overview");
    await expect(page).toHaveURL(`${DASHBOARD}/dashboard`);
  });
  for (const [path, title] of [
    ["/dashboard", "Launchpad overview"],
    ["/dashboard/api-keys", "API Keys"],
    ["/dashboard/incidents", "Incidents"],
    ["/dashboard/notifications", "Notifications"],
    ["/dashboard/partners", "Partners"],
    ["/dashboard/plan-classes", "Plan classes"],
    ["/dashboard/settings", "Settings"],
    ["/dashboard/templates", "Private Space Templates"],
    ["/dashboard/spaces/smoke", "Space operations"],
    ["/dashboard/spaces/smoke/activity", "Assistant run traces"],
    ["/dashboard/spaces/smoke/connectors", "Connectors"],
    ["/dashboard/spaces/smoke/credentials", "Credentials"],
    ["/dashboard/spaces/smoke/eval", "Eval Suites"],
    ["/dashboard/spaces/smoke/kb", "Knowledge Base"],
    ["/dashboard/spaces/smoke/sessions", "Live Sessions"],
    ["/dashboard/spaces/smoke/webhooks", "Webhooks"],
  ] as const) {
    test(`D22.M3.1 dashboard ${path}`, async ({ page }) => {
      await signInDashboard(page);
      await heading(page, `${DASHBOARD}${path}`, title);
    });
  }
});

test.describe("portal", () => {
  for (const [path, title] of [
    ["/", "Naelao Spaces"],
    ["/catalog", "This business catalog has moved"],
    ["/smoke/auth", /sign in/i],
  ] as const) {
    test(`D22.M3.1 portal ${path}`, async ({ page }) => { await heading(page, `${PORTAL}${path}`, title); });
  }
  test("D22.M3.1 portal /login", async ({ page }) => {
    await page.goto(`${PORTAL}/login`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: 60_000 });
  });
  test("D22.M3.1 portal /launch sends a signed-out visitor to sign in", async ({ page }) => {
    await page.goto(`${PORTAL}/launch`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(`${PORTAL}/login`, { timeout: 60_000 });
  });
  for (const path of ["/smoke", "/embed/smoke"]) {
    test(`D22.M3.1 portal ${path} shows the message box`, async ({ page }) => {
      await page.goto(`${PORTAL}${path}`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("textarea, input[type=text]").first()).toBeVisible({ timeout: 60_000 });
    });
  }
});

test.describe("marketplace", () => {
  for (const [path, title] of [
    ["/", "Discover AI Agent Templates"],
    ["/login", "Sign in to Naelao"],
    ["/categories/sales", "Sales"],
    ["/listing/smoke-listing", "Smoke listing"],
  ] as const) {
    test(`D22.M3.1 marketplace ${path}`, async ({ page }) => { await heading(page, `${MARKET}${path}`, title); });
  }
});
