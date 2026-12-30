import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// D11.8.15: the card under a reply that needed an app which is not connected. The reply and the app list are served by
// fixture routes, so the spec needs no provider account and no live model. The run itself is
// not executed: the spec checks what the chat sends.

async function createConversationFixture(page: import("@playwright/test").Page, testInfo: import("@playwright/test").TestInfo, title: string, withSession = false, seededUserMessage?: string) {
  const fixtureResponse = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(fixtureResponse.ok()).toBeTruthy();
  const { spaceId, productSlug } = await fixtureResponse.json() as { spaceId: string; productSlug: string };
  const email = `j3-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signupResponse = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Conversation QA" },
  });
  expect(signupResponse.status()).toBe(201);
  const session = await signupResponse.json() as { end_user_id: string; session_token: string };
  const verificationEmail = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(session.end_user_id)}`,
  );
  expect(verificationEmail.ok()).toBeTruthy();
  const verification = await verificationEmail.json() as { token: string };
  const verified = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/verify-email`, {
    data: { token: verification.token },
  });
  expect(verified.status()).toBe(200);
  const sessionHeaders = {
    authorization: `Bearer ${session.session_token}`,
    "x-naelao-end-user-id": session.end_user_id,
  };
  const spaceResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/spaces`, {
    headers: sessionHeaders,
    data: { name: `J3 ${title} ${testInfo.project.name}` },
  });
  expect(spaceResponse.status()).toBe(201);
  const userSpace = await spaceResponse.json() as { id: string };
  const activeSpaceResponse = await page.request.put(`http://127.0.0.1:8787/v1/spaces/${spaceId}/product-users/me/active-space`, {
    headers: sessionHeaders,
    data: { active_space_id: userSpace.id },
  });
  expect(activeSpaceResponse.status()).toBe(200);

  const projectResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${userSpace.id}/projects`, {
    headers: sessionHeaders,
    data: { name: `J3 Project ${testInfo.project.name}`, kind: "DualPane" },
  });
  expect(projectResponse.status()).toBe(201);
  const project = await projectResponse.json() as { id: string };
  const threadResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${userSpace.id}/threads`, {
    headers: sessionHeaders,
    data: { project_id: project.id, title },
  });
  expect(threadResponse.status()).toBe(201);
  const thread = await threadResponse.json() as { id: string };
  let chatSessionId: string | null = null;
  if (withSession) {
    const chatSessionResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${userSpace.id}/sessions`, {
      headers: sessionHeaders,
      data: { thread_id: thread.id },
    });
    const chatSessionBody = await chatSessionResponse.text();
    expect(chatSessionResponse.status(), `chat session setup returned ${chatSessionResponse.status()}: ${chatSessionBody}`).toBe(201);
    chatSessionId = (JSON.parse(chatSessionBody) as { id: string }).id;
    if (seededUserMessage) {
      const seededMessage = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${userSpace.id}/sessions/${chatSessionId}/messages`, {
        headers: sessionHeaders,
        data: { role: "user", content: seededUserMessage },
      });
      expect(seededMessage.status()).toBe(201);
    }
  }
  await page.addInitScript(({ id, credentials, activeSpaceId, threadId, chatSessionId }) => {
    localStorage.setItem(`naelao_product_session:${id}`, JSON.stringify(credentials));
    localStorage.setItem(`naelao_preferred_model:${activeSpaceId}`, "openrouter/z-ai/glm-5.3-flash");
    sessionStorage.setItem(`naelao:active-space:${id}`, JSON.stringify({ id: activeSpaceId, name: null }));
    if (chatSessionId) sessionStorage.setItem(`naelao_chat_session:${activeSpaceId}:${threadId}`, chatSessionId);
  }, { id: spaceId, credentials: session, activeSpaceId: userSpace.id, threadId: thread.id, chatSessionId });
  return { spaceId: userSpace.id, productSlug, projectId: project.id, threadId: thread.id };
}

test("D11.8.15: a reply that needs an app offers to connect it there, and once connected the bot is asked to carry on", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Inline connect", true, "Post this to Notion");
  await page.route("**/sessions/*/messages*", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const body = await response.json() as { data: Array<Record<string, unknown>> };
    const asked = body.data[0]!;
    body.data.push({ ...asked, id: "needs-notion", role: "assistant", content: "Notion is not connected yet.",
      metadata: { needs_connector: true, connector_id: "notion", connector_name: "Notion" },
      created_at: new Date().toISOString() });
    await route.fulfill({ response, json: body });
  });
  await page.route("**/v1/spaces/*/connectors/status", (route) => route.fulfill({
    json: { connectors: [{ id: "notion", name: "Notion", connected: false }] },
  }));
  const saved: string[] = [];
  await page.route("**/v1/spaces/*/connectors/connect", (route) => {
    saved.push(route.request().postData() ?? "");
    return route.fulfill({ status: 201, json: { connected: true } });
  });

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Connect Notion", { exact: true })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByLabel("Key", { exact: true }).fill("fixture-key");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Notion is connected.", { exact: true })).toBeVisible();
  expect(saved).toHaveLength(1);
  await page.getByRole("button", { name: "Carry on", exact: true }).click();
  await expect(page.getByText("Notion is connected now. Please carry on.", { exact: true })).toBeVisible();
});
