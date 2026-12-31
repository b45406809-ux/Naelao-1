import { expect, test, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import path from "node:path";
import { HASH_SESSIONS } from "../../../apps/shell/src/ui/sessions";
import { showCanvas } from "../support/browser-ui";
import { DASHBOARD, MARKET, PORTAL, SHELL, SLUG, signInDashboard, stubApi } from "../support/stub-api";

// D22.W3: axe (WCAG 2.1 A and AA, every impact) over every route of docs/quality/inventory/ui-routes.json and
// every hash session of the shell, on each project's viewport. Shell pages are checked in light and in dark.
// No rule is switched off; each violation fails its test and is printed as one `AXE {...}` line.

const inventory = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../docs/quality/inventory/ui-routes.json"), "utf8"),
) as { routes: { id: string; app: string; route: string }[] };

const BASE: Record<string, string> = { shell: SHELL, dashboard: DASHBOARD, portal: PORTAL, "marketplace-web": MARKET };
const SIGNED_IN_SHELL = "/p/[slug]/[[...path]]"; // covered by the sessions below
const FILL: Record<string, string> = { "[slug]": SLUG, "[spaceId]": "smoke", "[category]": "sales", "[id]": "smoke-listing" };
const THEMES = ["light", "dark"] as const;

async function scan(page: Page, testInfo: TestInfo, label: string) {
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await expect(page.locator("body")).not.toContainText("Application error");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const found = violations.flatMap((violation) => violation.nodes.map((node) => ({
    project: testInfo.project.name, page: label, rule: violation.id, impact: violation.impact,
    element: node.target.join(" "), why: node.any[0]?.message ?? node.all[0]?.message ?? node.none[0]?.message,
  })));
  for (const item of found) console.log(`AXE ${JSON.stringify(item)}`);
  expect.soft(found.map(({ rule, element }) => `${rule} ${element}`), label).toEqual([]);
}

async function setTheme(page: Page, theme: string) {
  await page.emulateMedia({ colorScheme: theme as "light" | "dark", reducedMotion: "reduce" });
}

test.describe("D22.W3 axe: inventory routes", () => {
  for (const route of inventory.routes.filter((item) => !(item.app === "shell" && item.route === SIGNED_IN_SHELL))) {
    test(`${route.id}`, async ({ page }, testInfo) => {
      await stubApi(page);
      if (route.app === "dashboard" && route.route.startsWith("/dashboard")) await signInDashboard(page);
      const address = route.route.replace(/\[\w+\]/g, (part) => FILL[part] ?? "smoke")
        + (route.route.endsWith("/reset-password") && route.app === "shell" ? "#token=smoke" : "");
      for (const theme of route.app === "shell" ? THEMES : (["light"] as const)) {
        await setTheme(page, theme);
        if (theme === "light") await page.goto(`${BASE[route.app]}${address}`, { waitUntil: "domcontentloaded" });
        else await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("h1, h2, textarea, input").first()).toBeVisible({ timeout: 60_000 });
        await scan(page, testInfo, `${route.id} (${theme})`);
      }
    });
  }
});

test.describe("D22.W3 axe: signed-in shell sessions", () => {
  const ROOT = "space-bot-e2e";
  let session: { end_user_id: string; session_token: string; expires_at: string };
  let botId: string;

  // Each test gets its own account with one Space and one bot, made through the local Space worker: the Router
  // allows an account 120 requests a minute, and one account shared by all sessions runs out.
  test.beforeEach(async ({ request }, testInfo) => {
    const signup = await request.post(`http://127.0.0.1:8788/v1/spaces/${ROOT}/end-users/signup`, {
      // Sign-up is limited per address, so each account comes from its own one (RFC 2544 test range).
      headers: { "cf-connecting-ip": `198.18.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}` },
      data: { email: `axe-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Axe Sweep Member" },
    });
    expect(signup.status()).toBe(201);
    session = await signup.json();
    const headers = { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id };
    const space = await request.post(`http://127.0.0.1:8788/v1/spaces/${ROOT}/spaces`, { headers, data: { name: "Axe Workspace" } });
    expect(space.status(), await space.text()).toBe(201);
    const { id } = await space.json() as { id: string };
    const bot = await request.post(`http://127.0.0.1:8788/v1/spaces/${id}/projects`, { headers, data: { name: "Axe Bot" } });
    expect(bot.status(), await bot.text()).toBe(201);
    botId = (await bot.json() as { id: string }).id;
  });

  const pages = [
    { label: "new", path: () => "new" },
    { label: "bot chat", path: () => `bots/${botId}` },
    ...HASH_SESSIONS.map((item) => ({ label: `#${item.name}`, path: () => item.path })),
  ];
  for (const item of pages) {
    test(`shell session ${item.label}`, async ({ page }, testInfo) => {
      await page.addInitScript(({ key, value }) => localStorage.setItem(key, value),
        { key: `naelao_product_session:${ROOT}`, value: JSON.stringify(session) });
      for (const theme of THEMES) {
        await setTheme(page, theme);
        if (theme === "light") await page.goto(`${SHELL}/p/${SLUG}/${item.path()}`, { waitUntil: "domcontentloaded" });
        else await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByRole("textbox").or(page.getByRole("heading")).first()).toBeVisible({ timeout: 60_000 });
        await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
        await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/${item.path()}`));
        // The sweep checks the session itself, in the asked theme, not the page shown when it fails to load.
        await expect(page.locator("html")).toHaveAttribute("data-th", theme);
        await expect(page.getByText("Reload the page to try again.")).toHaveCount(0);
        await scan(page, testInfo, `${item.label} (${theme})`);
        // A phone shows the chat or the canvas, so the canvas is checked on its own.
        const canvas = page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name: "Canvas" });
        if (await canvas.isVisible()) {
          await showCanvas(page);
          await scan(page, testInfo, `${item.label} canvas (${theme})`);
        }
      }
    });
  }
});
