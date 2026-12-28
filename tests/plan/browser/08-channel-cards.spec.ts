import { expect, test } from "@playwright/test";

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

  const telegram = page.locator(".settings-row").filter({ hasText: "Telegram" }).first();
  await expect(telegram.getByText("Receiving messages")).toBeVisible();
  await expect(telegram.getByRole("button", { name: "Turn off" })).toBeVisible();

  const slack = page.locator(".settings-row").filter({ hasText: "Slack" }).first();
  await expect(slack.getByText("Connected but turned off")).toBeVisible();
  await expect(slack.getByRole("button", { name: "Turn on" })).toBeVisible();

  for (const name of ["Discord", "WhatsApp"]) {
    const card = page.locator(".settings-row").filter({ hasText: name }).first();
    await expect(card.getByRole("button", { name: "Connect" })).toBeVisible();
  }
  // Email has nothing to pair; its card says so instead of offering Connect.
  await expect(page.locator(".settings-row").filter({ hasText: "Email" }).first().getByText("Automatic")).toBeVisible();
});
