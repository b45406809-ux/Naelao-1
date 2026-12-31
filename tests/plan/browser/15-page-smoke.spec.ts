import { expect, test, type Page } from "@playwright/test";

// D22.M3.1: one load-and-see smoke test for every page that no journey spec covers. API calls made by the
// page are answered here, so each test exercises the route's own rendering and nothing behind it.

const SLUG = "launchpad-e2e";
const SHELL = process.env.NAELAO_SHELL_URL ?? "http://127.0.0.1:3100";
const DASHBOARD = "http://127.0.0.1:3000";
const PORTAL = "http://127.0.0.1:3001";
const MARKET = "http://127.0.0.1:3002";
const API = /^http:\/\/(127\.0\.0\.1|localhost):8787\//;

const listing = {
  id: "smoke-listing", space_type_id: "t", name: "Smoke listing", description: "d", category: "sales",
  pricing: "free", pricing_model: "fixed_license", price_cents: 0, tags: [], author_name: "A",
  install_count: 0, avg_rating: 0, rating_count: 0, published_at: "2026-01-01T00:00:00Z",
};

async function stubApi(page: Page) {
  await page.route(API, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/v1/, "");
    let body: unknown = { data: [] };
    if (path === "/health/dependencies") body = { ok: true, services: [] };
    else if (path === "/platform/plan-classes") body = { classes: [], can_edit: false };
    else if (path === "/billing/subscription") body = { plan_tier: "free", status: "active", current_period_end: null };
    else if (path === "/auth/2fa/status") body = { enabled: false };
    else if (/^\/spaces\/[^/]+\/credentials$/.test(path)) body = { credentials: [] };
    else if (/^\/spaces\/[^/]+\/llm-byok(\/models)?$/.test(path)) body = { providers: [], models: [] };
    else if (path === "/marketplace") body = { data: [listing], meta: { total: 1, page: 1, per_page: 12 } };
    else if (/^\/marketplace\/[^/]+$/.test(path)) body = listing;
    await route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }, json: body });
  });
}

async function signInDashboard(page: Page) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const token = `${part({ alg: "HS256" })}.${part({ sub: "u", tid: "qa-smoke", email: "smoke@example.test", role: "owner", scopes: [], iat: now, exp: now + 3600, jti: "j" })}.sig`;
  await page.addInitScript((value) => localStorage.setItem("naelao_token", value), token);
}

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
    ["/dashboard/notifications", "Notifications"],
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
