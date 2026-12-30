import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { showCanvas } from "../support/browser-ui";

// D11.8.15: the Connected apps page. The app list is served by fixture routes, so no provider is called.
const SPACE_ID = "space-bot-e2e";
const PRODUCT_SLUG = "launchpad-e2e";

test("D11.8.15: connected apps lists apps and has no serious accessibility problem", async ({ page }, testInfo) => {
  const signup = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${SPACE_ID}/end-users/signup`, {
    data: { email: `connectors-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Connectors Test Owner" },
  });
  expect(signup.status()).toBe(201);
  const session = (await signup.json()) as { end_user_id: string; session_token: string };

  // A person only reaches these pages inside a Space of their own, so make one first.
  const space = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${SPACE_ID}/spaces`, {
    headers: { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id },
    data: { name: "Settings Test Space" },
  });
  expect(space.status()).toBe(201);
  await page.addInitScript(({ spaceId, credentials }) => {
    localStorage.setItem(`naelao_product_session:${spaceId}`, JSON.stringify(credentials));
  }, { spaceId: SPACE_ID, credentials: session });
  await page.route(`**/v1/spaces/*/connectors/status*`, (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ custom_needs_reconnect: ["port_edi"], connectors: [
      { id: "github", name: "GitHub", category: "dev", status: "available", summary: "GitHub test app.", connected: true },
      { id: "linear", name: "Linear", category: "dev", status: "available", summary: "Linear test app.", connected: false },
      { id: "google", name: "Google", category: "docs", status: "available", summary: "Google test app.", connected: true, needs_reconnect: true },
    ] }),
  }));
  await page.route(`**/v1/spaces/*/connectors/directory*`, (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ apps: [], next_cursor: null, providers: [] }),
  }));

  await page.goto(`/p/${PRODUCT_SLUG}/connectors`, { waitUntil: "domcontentloaded" });
  await showCanvas(page);
  const apps = page.getByRole("region", { name: "Apps", exact: true });
  await expect(apps.getByText("GitHub", { exact: true })).toBeVisible();
  await expect(apps.getByText("Linear", { exact: true })).toBeVisible();
  await expect(apps.getByRole("searchbox", { name: "Find an app" })).toBeVisible();
  // D11.M4.2: an app whose sign-in the provider refused asks to be reconnected.
  await expect(apps.getByRole("button", { name: "Sign in again to Google" })).toBeVisible();
  await expect(apps.getByRole("button", { name: "Sign in again to Port edi" })).toBeVisible();

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }))).toEqual([]);
});
