import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function getQaFixture(page: import("@playwright/test").Page) {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<{ spaceId: string; productSlug: string }>;
}

async function expectNoSeriousAccessibilityViolations(page: import("@playwright/test").Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map((node) => node.target) }));
  expect(serious).toEqual([]);
}

test("J1.3: signs in, reloads, and retains the Product session", async ({ page }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `shell-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Shell Test User" },
  });
  expect(signup.status()).toBe(201);

  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Sign in to continue")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));
  await expect(page.getByRole("button", { name: "New Space" })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));
  await expect(page.getByRole("button", { name: "New Space" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
});

test("J2.1: create the first Space and show provisioning status", async ({ page }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `first-space-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "First Space Test User" },
  });
  expect(signup.status()).toBe(201);

  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));
  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill(`QA First Space ${testInfo.project.name}`);
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces/[0-9a-f-]+$`));
  await expect(page.locator(".space-name")).toContainText(`QA First Space ${testInfo.project.name}`);
  await expectNoSeriousAccessibilityViolations(page);
});
