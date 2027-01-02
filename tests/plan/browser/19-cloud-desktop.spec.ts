import { expect, test } from "@playwright/test";
import { addPanel, createSpaceFromPage, expectFirstSpacePage, hireBot } from "../support/browser-ui";

const SPACE_ID = "space-bot-e2e";
const PRODUCT_SLUG = "launchpad-e2e";
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgWjR9awAAAABJRU5ErkJggg==";

test("D08: inspect and take over the Cloud desktop from the new shell on desktop and phone", async ({ page }, testInfo) => {
  const signup = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${SPACE_ID}/end-users/signup`, {
    data: { email: `cloud-desktop-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Desktop QA Owner" },
  });
  expect(signup.status()).toBe(201);
  const session = await signup.json() as { end_user_id: string; session_token: string; expires_at: string };
  await page.addInitScript(({ spaceId, credentials }) => localStorage.setItem(`naelao_product_session:${spaceId}`, JSON.stringify(credentials)), { spaceId: SPACE_ID, credentials: session });
  await page.goto(`/p/${PRODUCT_SLUG}/bots`, { waitUntil: "domcontentloaded" });
  await expectFirstSpacePage(page, PRODUCT_SLUG);
  const space = await createSpaceFromPage(page, SPACE_ID, `Desktop QA ${testInfo.project.name}`);
  const botId = await hireBot(page, PRODUCT_SLUG, space.id, `Catalog Bot ${testInfo.project.name}`);

  let on = false;
  let heldBy: string | null = null;
  let denyNextStart = false;
  const inputs: Array<Record<string, unknown>> = [];
  const desktopUrl = `**/v1/spaces/${space.id}/projects/${botId}/desktop`;
  await page.route(desktopUrl, async (route) => {
    const body = route.request().postDataJSON() as { action: string; input?: Record<string, unknown> };
    if (body.action === "start" && denyNextStart) {
      denyNextStart = false;
      return route.fulfill({ json: { ok: false, error: "desktop_no_credits" } });
    }
    if (body.action === "start") on = true;
    if (body.action === "stop") { on = false; heldBy = null; }
    if (body.action === "take") heldBy = session.end_user_id;
    if (body.action === "give") heldBy = null;
    if (body.action === "screen" && body.input) inputs.push(body.input);
    return route.fulfill({ json: body.action === "screen"
      ? { ok: true, result: { image: PIXEL, mime: "image/png", width: 800, height: 600 } }
      : { ok: true, on, held_by: heldBy, credits_per_hour: 15 } });
  });
  await page.route("**/v1/spaces/*/live-browsers**", route => route.fulfill({ json: { browsers: [] } }));
  await page.route("**/v1/spaces/*/tunnels", route => route.fulfill({ json: { machines: [] } }));

  const panel = await addPanel(page, "Computer view");
  const open = panel.getByRole("button", { name: "Open", exact: true });
  if (await open.isVisible()) await open.click();
  await expect(panel.getByText("Cloud desktop", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
  await expect(panel.getByText(/starts empty and is wiped when it turns off/i)).toBeVisible();
  await expect(panel.getByText(/credits an hour/)).toHaveCount(0); // The current off-state copy does not disclose the hourly rate.
  expect(on).toBe(false); // Opening the view does not activate a billable desktop.

  await panel.getByRole("button", { name: "Turn on", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Take control", exact: true })).toBeVisible();
  await expect(panel.getByText(/15 credits an hour/)).toBeVisible();
  const screen = panel.getByRole("region", { name: "Cloud desktop" }).getByRole("img", { name: "Current screen of Cloud desktop" });
  await expect(screen).toBeVisible();
  await expect(panel.getByText("You can watch, not click", { exact: true })).toBeVisible();
  await screen.click({ position: { x: 15, y: 15 } });
  expect(inputs).toHaveLength(0); // While the bot owns the desktop, a viewer cannot send input.

  await panel.getByRole("button", { name: "Take control", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Give back to the bot", exact: true })).toBeVisible();
  await screen.click({ position: { x: 15, y: 15 } });
  await panel.getByLabel("Text to type").fill("fictional catalog search");
  await panel.getByRole("button", { name: "Type", exact: true }).click();
  await expect.poll(() => inputs.length).toBe(2);
  expect(inputs[0]).toMatchObject({ type: "click" });
  expect(inputs[1]).toEqual({ type: "type", text: "fictional catalog search" });
  await panel.getByRole("button", { name: "Give back to the bot", exact: true }).click();
  await expect(panel.getByText("You can watch, not click", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Turn on", exact: true })).toBeVisible();
  expect(on).toBe(false);

  denyNextStart = true;
  await panel.getByRole("button", { name: "Turn on", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Not enough credits to turn on the cloud desktop.");
  expect(on).toBe(false);
  await page.screenshot({ path: testInfo.outputPath(`cloud-desktop-${testInfo.project.name}.png`), fullPage: true });
});
