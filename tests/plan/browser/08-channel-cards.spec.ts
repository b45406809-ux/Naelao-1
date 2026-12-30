import { expect, test } from "@playwright/test";
import { showCanvas } from "../support/browser-ui";

// D12.8.13: channel cards in the assistant channel settings. The channel list is served by a fixture route, so the
// spec pins the card states (connected and on, connected and off, not connected) without a provider or a live model.
// Runs with the plan browser suite (`-- --grep D12.8.13`).

const SPACE_ID = "space-bot-e2e";
const PRODUCT_SLUG = "launchpad-e2e";

test("D12.8.13: each channel card shows its connection state from the channel list", async ({ page }, testInfo) => {
  const signup = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${SPACE_ID}/end-users/signup`, {
    data: {
      email: `channel-cards-${testInfo.project.name}-${crypto.randomUUID()}@example.test`,
      password: "browser-test-password",
      display_name: "Channel Cards Test Owner",
    },
  });
  expect(signup.status()).toBe(201);
  const session = (await signup.json()) as { end_user_id: string; session_token: string; expires_at: string };

  // A person only reaches these pages inside a Space of their own, so make one first.
  const space = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${SPACE_ID}/spaces`, {
    headers: { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id },
    data: { name: "Settings Test Space" },
  });
  expect(space.status()).toBe(201);
  await page.addInitScript(
    ({ spaceId, credentials }) => {
      localStorage.setItem(`naelao_product_session:${spaceId}`, JSON.stringify(credentials));
    },
    { spaceId: SPACE_ID, credentials: session },
  );

  // Telegram is connected and on; Slack is connected but turned off; Discord, WhatsApp and email are not connected.
  await page.route(`**/v1/spaces/*/assistant/channels*`, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: [
          { channel: "telegram", enabled: 1, created_at: "2026-12-01T00:00:00.000Z", project_id: null },
          { channel: "slack", enabled: 0, created_at: "2026-12-01T00:00:00.000Z", project_id: null },
        ],
      }),
    });
  });

  await page.goto(`/p/${PRODUCT_SLUG}/dashboard/assistant`, { waitUntil: "domcontentloaded" });

  await expect(page).toHaveURL(new RegExp(`/p/${PRODUCT_SLUG}/(dashboard/assistant|channels)$`));
  await showCanvas(page);
  const panel = page.getByRole("region", { name: "Channels", exact: true });
  const card = (name: string) => panel.getByRole("button", { name: new RegExp(`^${name} `) });
  // A narrow panel shows the open channel in place of the list, so go back to the list first.
  const open = async (name: string) => {
    if (!(await card(name).isVisible())) await panel.getByRole("button", { name: "Back", exact: true }).click();
    await card(name).click();
  };

  await expect(card("Telegram")).toContainText("On");
  await expect(card("Slack")).toContainText("Turned off");
  for (const name of ["Discord", "WhatsApp"]) {
    await expect(card(name).getByText("On", { exact: true })).toHaveCount(0);
    await expect(card(name)).not.toContainText("Turned off");
  }

  await open("Telegram");
  await expect(panel.getByText("On. Turning it off keeps the connection.")).toBeVisible();
  await expect(panel.getByRole("switch", { name: "Receive messages on Telegram" })).toBeChecked();

  await open("Slack");
  await expect(panel.getByText("Off. Messages aren't answered.")).toBeVisible();
  await expect(panel.getByRole("switch", { name: "Receive messages on Slack" })).not.toBeChecked();

  for (const name of ["Discord", "WhatsApp"]) {
    await open(name);
    await expect(panel.getByRole("button", { name: `Connect ${name}`, exact: true })).toBeVisible();
    await expect(panel.getByRole("switch")).toHaveCount(0);
  }
  // Email has nothing to pair; it says so instead of offering Connect.
  await open("Email");
  await expect(panel.getByText("There is nothing to connect. Naelao sets email up by itself.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Connect/ })).toHaveCount(0);
});
