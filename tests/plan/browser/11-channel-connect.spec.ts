import { expect, test } from "@playwright/test";
import { showCanvas } from "../support/browser-ui";

// D12.8.13: each channel's connect flow in the assistant settings. Pairing and connecting are served by fixture
// routes, so no provider account is used; the spec checks what the screen offers and what it sends.

const SPACE_ID = "space-bot-e2e";
const PRODUCT_SLUG = "launchpad-e2e";

for (const channel of [
  { id: "telegram", name: "Telegram", secretLabel: "Webhook secret token" },
  { id: "slack", name: "Slack", secretLabel: "Signing secret" },
  { id: "discord", name: "Discord", secretLabel: "Public key" },
  { id: "whatsapp", name: "WhatsApp", secretLabel: "App secret" },
]) {
  test(`D12.8.13: ${channel.name} offers a link to scan and a way to use your own app`, async ({ page }, testInfo) => {
    const signup = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${SPACE_ID}/end-users/signup`, {
      data: {
        email: `channel-connect-${testInfo.project.name}-${crypto.randomUUID()}@example.test`,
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

    const sent: Array<Record<string, unknown>> = [];
    await page.route(`**/v1/spaces/*/assistant/channels*`, (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: { data: [] } });
      const body = route.request().postDataJSON() as Record<string, unknown>;
      sent.push(body);
      return route.fulfill({ json: body.action === "pair"
        ? { mode: "scan", pair_url: `https://example.test/pair/${channel.id}`, steps: ["Scan the code", "Say hello"], expires_in_seconds: 600 }
        : { channel: channel.id, connected: true, webhook_url: `https://example.test/hooks/${channel.id}` } });
    });
    await page.goto(`/p/${PRODUCT_SLUG}/dashboard/assistant`, { waitUntil: "domcontentloaded" });

    await showCanvas(page);
    const card = page.getByRole("region", { name: "Channels", exact: true });
    await card.getByRole("button", { name: new RegExp(`^${channel.name} `) }).click();
    await card.getByRole("button", { name: `Connect ${channel.name}`, exact: true }).click();
    await expect(card.getByRole("link", { name: /Open on this device/ })).toHaveAttribute("href", `https://example.test/pair/${channel.id}`);
    await expect(card.getByRole("img", { name: `Scan to connect ${channel.name}` })).toBeVisible();
    await expect(card.getByText("Scan the code", { exact: true })).toBeVisible();

    await card.getByText(`Use your own ${channel.name} app`, { exact: true }).click();
    await card.getByLabel(channel.secretLabel).fill("fixture-secret");
    if (channel.id === "whatsapp") {
      await card.getByLabel("Phone number ID (optional)").fill("1234567890");
      await card.getByLabel("Access token (optional)").fill("fixture-token");
    }
    await card.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(card.getByText(`https://example.test/hooks/${channel.id}`, { exact: true })).toBeVisible();
    expect(sent.map((body) => body.action)).toEqual(["pair", "connect"]);
    expect(sent[1]).toMatchObject({ channel: channel.id, secret: "fixture-secret",
      ...(channel.id === "whatsapp" ? { whatsapp_phone_number_id: "1234567890", whatsapp_access_token: "fixture-token" } : {}) });
  });
}
