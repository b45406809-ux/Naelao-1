import { expect, test } from "@playwright/test";

// D12.8.13: the website chat setup in a project's Channels tab. Saving is served by a fixture route; the spec
// checks what the owner is asked for, what is sent, and the code they are told to paste.

const SPACE_ID = "space-bot-e2e";
const PRODUCT_SLUG = "launchpad-e2e";

test("D12.8.13: website chat takes the site addresses and gives the code to paste", async ({ page }, testInfo) => {
  const signup = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${SPACE_ID}/end-users/signup`, {
    data: { email: `website-chat-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Website Chat Owner" },
  });
  expect(signup.status()).toBe(201);
  const session = (await signup.json()) as { end_user_id: string; session_token: string; expires_at: string };
  const headers = { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id };
  const create = async (path: string, data: unknown) => {
    const response = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${path}`, { headers, data });
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const space = await create(`${SPACE_ID}/spaces`, { name: "Website Chat Space" });
  const project = await create(`${space}/projects`, { name: "Website Chat Project", kind: "DualPane" });
  const thread = await create(`${space}/threads`, { project_id: project, title: "Website chat" });
  await page.addInitScript(({ id, credentials, activeSpaceId }) => {
    localStorage.setItem(`naelao_product_session:${id}`, JSON.stringify(credentials));
    sessionStorage.setItem(`naelao:active-space:${id}`, JSON.stringify({ id: activeSpaceId, name: null }));
  }, { id: SPACE_ID, credentials: session, activeSpaceId: space });

  const sent: Array<Record<string, unknown>> = [];
  await page.route(`**/v1/spaces/*/assistant/channels*`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { data: sent.length
        ? [{ channel: "website", enabled: 1, widget_id: "wid_fixture", allowed_origins: ["https://www.example.com"] }] : [] } });
    }
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ json: { channel: "website", connected: true } });
  });
  await page.goto(`/p/${PRODUCT_SLUG}/projects/${project}/threads/${thread}`, { waitUntil: "domcontentloaded" });
  // Phones and tablets get the phone layout, so follow whichever one is on screen.
  const options = page.getByRole("button", { name: "Chat options" });
  const addTab = page.getByRole("button", { name: /^Tabs ?: add one$/ });
  await expect(options.or(addTab).first()).toBeVisible();
  const compact = await options.isVisible();
  if (compact) {
    await options.click();
    await page.getByRole("button", { name: /^Channels/ }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
  } else {
    await addTab.click();
    await page.getByRole("dialog", { name: "Add a tab to the canvas" }).getByRole("button", { name: /^Channels/ }).click();
  }

  // A desktop shows the tab as its own canvas card; the phone layout shows it where the chat was.
  const panel = page.getByRole("region", { name: compact ? "Chat" : "Channels" }).first();
  // Website chat sits with the other channel connectors, behind "+ Connect".
  await panel.getByRole("button", { name: "+ Connect" }).click();
  await panel.getByLabel("Your website addresses, one per line").fill("https://www.example.com");
  await panel.getByRole("button", { name: "Turn on website chat" }).click();
  await expect(panel.getByLabel("Website chat code")).toContainText('widget-id="wid_fixture"');
  await expect(panel.getByRole("button", { name: "Save addresses" })).toBeVisible();
  expect(sent).toEqual([{ action: "connect", channel: "website", project_id: project, allowed_origins: ["https://www.example.com"] }]);
});
