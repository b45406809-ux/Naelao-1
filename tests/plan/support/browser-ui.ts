import { expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// The steps every journey through the shell shares. They say what a person does, so a new look changes one file.

export type StoredSession = { end_user_id: string; session_token: string; expires_at?: string };

export async function expectNoSeriousAccessibilityViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map((node) => node.target) }));
  expect(serious).toEqual([]);
}

export async function fillLogin(page: Page, email: string, password: string) {
  // The form is drawn by the server first; its fields open once the page can handle them.
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Someone without a Space lands on the page that makes the first one. */
export async function expectFirstSpacePage(page: Page, productSlug: string) {
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));
  await expect(page.getByRole("button", { name: "Create Space", exact: true })).toBeVisible();
}

export async function nameNewSpace(page: Page, name: string) {
  const field = page.getByRole("textbox", { name: /^(What is your business called\?|Name)$/ });
  // Someone who has Spaces already finds the form behind "New Space".
  const more = page.getByText("New Space", { exact: true });
  await expect(field.or(more).first()).toBeVisible();
  if (!(await field.isVisible())) await more.click();
  await field.fill(name);
}

/** Makes a Space from the page and returns what the server answered. */
export async function createSpaceFromPage(page: Page, productSpaceId: string, name: string): Promise<{ id: string; name: string; status: "active" | "provisioning" }> {
  await nameNewSpace(page, name);
  // The page opens the new Space with a full load, which drops the answer, so it is read on its way in.
  const path = new RegExp(`/v1/spaces/${productSpaceId}/spaces$`);
  let answered!: (answer: { status: number; body: unknown }) => void;
  const answer = new Promise<{ status: number; body: unknown }>((resolve) => { answered = resolve; });
  await page.route(path, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    answered({ status: response.status(), body: await response.json() });
    return route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  const { status, body } = await answer;
  await page.unroute(path);
  expect(status).toBe(201);
  return body as { id: string; name: string; status: "active" | "provisioning" };
}

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 900;

/** The list of bots, projects and Spaces. A phone shows it as a screen of its own. */
export async function openSidebar(page: Page) {
  const sidebar = page.getByRole("navigation", { name: "Naelao" });
  if (isPhone(page) && !(await sidebar.isVisible())) await page.getByRole("button", { name: /^(Back|All bots)$/ }).click();
  const unfold = page.getByRole("button", { name: "Open the sidebar" });
  if (await unfold.isVisible()) await unfold.click();
  await expect(sidebar).toBeVisible();
  return sidebar;
}

/** The open Space is named at the foot of the sidebar. The sidebar stays in the page on a phone too. */
export const openSpaceName = (page: Page) => page.locator(".n-side-space strong");

export async function switchSpace(page: Page, name: string) {
  const sidebar = await openSidebar(page);
  const card = sidebar.locator(".n-side-space");
  await card.click();
  await expect(card).toHaveAttribute("aria-expanded", "true");
  const option = sidebar.getByRole("menuitemradio", { name });
  await option.scrollIntoViewIfNeeded();
  await expect(option).toBeInViewport();
  await option.click();
  await expect(openSpaceName(page)).toHaveText(name);
}

/** Hires a bot by name and returns its id. The page of the new bot is open afterwards. */
export async function hireBot(page: Page, productSlug: string, spaceId: string, name: string): Promise<string> {
  await page.goto(`/p/${productSlug}/agents/new`, { waitUntil: "domcontentloaded" });
  const panel = page.getByRole("region", { name: "Hire a bot" });
  await panel.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  const responsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${spaceId}/projects`));
  await panel.getByRole("button", { name: `Hire ${name}`, exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(201);
  const bot = await response.json() as { id: string };
  expect(bot.id).toMatch(/^[0-9a-f-]{36}$/i);
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/bots/${bot.id}`));
  return bot.id;
}

/** On a phone a session opens on its chat or its canvas; on a desktop both show. */
export async function showCanvas(page: Page) {
  if (!isPhone(page)) return;
  const button = page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name: "Canvas" });
  // Someone without a Space sees one page, without a chat beside it.
  await expect(button.or(page.getByRole("button", { name: "Sign out" })).first()).toBeVisible();
  if (await button.isVisible()) await button.click();
}

/** Puts a panel on the canvas of the open session, as a person does with "Tabs". */
export async function addPanel(page: Page, label: string) {
  const canvasButton = isPhone(page) ? page.getByRole("button", { name: "Add to the canvas" }) : page.getByRole("button", { name: "Tabs", exact: true });
  await canvasButton.click();
  await page.getByRole("dialog", { name: "Add to the canvas" }).getByRole("button", { name: new RegExp(`^${label}`) }).click();
  if (!isPhone(page)) await page.keyboard.press("Escape");
  const panel = page.getByRole("region", { name: label, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}
