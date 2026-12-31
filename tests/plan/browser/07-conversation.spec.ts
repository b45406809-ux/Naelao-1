import { expect, test } from "@playwright/test";
import { addPanel, expectNoSeriousAccessibilityViolations, isPhone, showCanvas } from "../support/browser-ui";

// The shell registers a service worker, and WebKit sends its requests past page.route. These tests answer requests.
test.use({ serviceWorkers: "block" });

const showChat = async (page: import("@playwright/test").Page) => {
  if (isPhone(page)) await page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name: "Chat" }).click();
};
/** The menu beside the message field. */
const addToMessage = async (page: import("@playwright/test").Page, item: string) => {
  await page.getByRole("button", { name: "Add to your message" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: item, exact: true }).click();
};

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

test("J3.5: reject more than six pending chat attachments without uploading or starting a run", async ({ page }, testInfo) => {
  const { spaceId, productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Attachment validation");
  const modelRequests: string[] = [];
  const uploadRequests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/(run|mention-run)$/.test(pathname)) modelRequests.push(request.url());
    if (/\/sessions\/[^/]+\/uploads(?:\/|$)/.test(pathname)) uploadRequests.push(request.url());
  });
  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  const chooser = page.waitForEvent("filechooser");
  await addToMessage(page, "Attach files");
  expect((await chooser).isMultiple()).toBe(true);
  await page.locator('form.n-compose input[type="file"]').setInputFiles(Array.from({ length: 7 }, (_, index) => ({
    name: `attachment-${index + 1}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from(`fixture ${index + 1}`),
  })));

  await expect(page.getByText("Attach at most 6 files to one message.", { exact: true })).toBeVisible();
  await expect(page.locator(".n-compose-wrap .n-chip")).toHaveCount(0);
  expect(uploadRequests).toEqual([]);
  expect(modelRequests).toEqual([]);
});

test("J3.6: the model panel opens beside the chat, updates estimates and preserves the draft", async ({ page }, testInfo) => {
  const priorMessage = "Earlier saved conversation message";
  const { spaceId, productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Model preference", true, priorMessage);
  const providerRequests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/(run|mention-run)$/.test(pathname)) providerRequests.push(request.url());
  });

  const original = "openrouter/z-ai/glm-5.3-flash";
  const alternative = "openrouter/test/demo-model";
  const toCatalog = (model: string, label: string) => ({ model, name: label, id: model, tools: true, inUsdPer1M: 0.1, outUsdPer1M: 0.4 });
  await page.route("**/models/catalog", (route) => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    json: {
      plan_tier: "free", default_model: original, plan_snapshot_date: "2026-12-10", catalog_stale: false,
      catalog_available: true, models: [toCatalog(original, "GLM 5.3 Flash")],
      plan_models: [
        { model: original, label: "GLM 5.3 Flash", listInUsdPer1M: 0.1, listOutUsdPer1M: 0.4, bestFor: "General" },
        { model: alternative, label: "Fixture alternative", listInUsdPer1M: null, listOutUsdPer1M: null, bestFor: "No live price" },
      ],
    },
  }));
  await page.route("**/usage?*", (route) => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    json: { by_model: [{ model_id: original, tokens: 2000, cost_credits: 1.25, events: 5, unpriced_events: 0 }] },
  }));

  // In a bot's chats the choice is the bot's own model, kept on the server (11.G9).
  let botModel: string | null = null;
  await page.route(`**/v1/spaces/${spaceId}/projects/${projectId}/model`, (route) => {
    const request = route.request();
    if (request.method() === "PUT") botModel = (request.postDataJSON() as { model: string | null }).model;
    const headers = { "access-control-allow-origin": request.headers().origin ?? "*", "access-control-allow-credentials": "true",
      "access-control-allow-methods": "GET, PUT, OPTIONS", "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "authorization, content-type" };
    return request.method() === "OPTIONS" ? route.fulfill({ status: 204, headers }) : route.fulfill({ headers, json: { model: botModel } });
  });

  const url = `/p/${productSlug}/bots/${projectId}/chats/${threadId}`;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const draft = "Do not send this draft";
  const composer = page.locator("textarea.msg-input");
  await composer.fill(draft);
  await expect(page.getByText(priorMessage, { exact: true })).toBeVisible();
  const model = page.getByRole("region", { name: "Model & context", exact: true });
  await expect(model).toHaveCount(0);
  const openModel = async () => { await showChat(page); await addToMessage(page, "Model and effort"); };
  await openModel();
  await expect(model).toBeVisible();
  // The panel is part of the canvas. On a wide screen the chat stays beside it.
  await expect(page.getByRole("region", { name: "Chat", exact: true }).getByRole("region", { name: "Model & context" })).toHaveCount(0);
  if (!isPhone(page)) {
    await expect(composer).toBeVisible();
    // The keyboard goes back to the menu it came from.
    await expect(page.getByRole("button", { name: "Add to your message" })).toBeFocused();
  }
  await expect(model.getByText(/Lately an answer with it cost you 0\.25 credits\./)).toBeVisible();
  await expect(model.getByText(/The next one costs (about|less than) .*credits\./)).toBeVisible();

  const bounds = await model.evaluate((panel) => ({ left: panel.getBoundingClientRect().left, right: panel.getBoundingClientRect().right, width: window.innerWidth }));
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.width + 1);

  await model.getByRole("button", { name: "Fixture alternative", exact: true }).click();
  await expect(model.getByRole("button", { name: "Fixture alternative", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(model.getByRole("button", { name: "GLM 5.3 Flash", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(model.getByText("What an answer costs isn't known yet.")).toBeVisible();
  await expect.poll(() => botModel).toBe(alternative);
  await expect(composer).toHaveValue(draft);

  await model.getByRole("button", { name: "GLM 5.3 Flash", exact: true }).click();
  const highEffort = model.getByRole("group", { name: "Effort" }).getByRole("button", { name: "High", exact: true });
  await highEffort.click();
  await expect(highEffort).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate((id) => localStorage.getItem(`naelao_preferred_effort:${id}:openrouter/z-ai/glm-5.3-flash`), spaceId)).toBe("high");

  // The picker that adds and hides panels closes with Escape and gives the keyboard back.
  const picker = page.getByRole("button", { name: isPhone(page) ? "Add to the canvas" : "Tabs", exact: true });
  await picker.click();
  await page.getByRole("dialog", { name: "Add to the canvas" }).getByRole("button", { name: /^Model & context/ }).click();
  if (!isPhone(page)) {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Add to the canvas" })).toHaveCount(0);
    await expect(picker).toBeFocused();
  }
  await expect(model).toHaveCount(0);
  await expect(composer).toHaveValue(draft);
  await showChat(page);
  await expect(page.getByText(priorMessage, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(url);

  await page.reload();
  await openModel();
  await expect(highEffort).toHaveAttribute("aria-pressed", "true");
  expect(providerRequests).toEqual([]);
});

test("J3.7: a rejected chat dispatch clears the pending turn and shows a recoverable error", async ({ page }, testInfo) => {
  test.setTimeout(30_000);
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Dispatch error", true);
  let dispatchCalls = 0;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatchCalls += 1;
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error_code: "qa_fixture_rejected", message: "QA fixture rejected the run" }),
    });
  });
  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("A locally mocked conversation request");
  const runResponsePromise = page.waitForResponse(
    (response) => response.request().method() === "POST" && /\/sessions\/[^/]+\/agent\/run$/.test(new URL(response.url()).pathname),
    { timeout: 15_000 },
  );
  await page.locator("button.send-btn").click();
  const runResponse = await runResponsePromise;
  expect(runResponse.status()).toBe(400);
  await expect(page.getByText("QA fixture rejected the run", { exact: true })).toBeVisible();
  await expect(page.getByTestId("chat-reply-announcer")).toHaveText("");
  await expect(page.locator(".n-said")).toHaveCount(0);
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await expect(page.locator("textarea:visible")).toHaveValue("");
  expect(dispatchCalls).toBe(1);
  expect(pageErrors).toEqual([]);
});

test("J3.9: a mocked running chat request exposes Stop and sends one cancellation", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Stop running mock", true);
  let runDispatches = 0;
  let cancelRequests = 0;
  const runRequests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/run$/.test(pathname)) runRequests.push(request.url());
  });
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    runDispatches += 1;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ run_id: "qa-mocked-running-run" }),
    });
  });
  await page.route(/\/sessions\/stream-ticket$/, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket: "qa-mocked-ticket" }) });
  });
  await page.route(/\/agent\/runs\/qa-mocked-running-run\/stream(?:\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify({ type: "delta", content: "Still working…", offset: 0 })}\n\n`,
    });
  });
  await page.route(/\/agent\/runs\/qa-mocked-running-run$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "qa-mocked-running-run",
        status: cancelRequests ? "cancelled" : "running",
        partial_answer: "Still working…",
        ...(cancelRequests ? { error: "Stopped by you" } : {}),
      }),
    });
  });
  await page.route(/\/agent\/runs\/qa-mocked-running-run\/cancel$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    cancelRequests += 1;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("Keep this request local and mocked");
  await page.locator("button.send-btn").click();
  const stopButton = page.locator("form.n-compose").getByRole("button", { name: "Stop", exact: true });
  await expect(stopButton).toBeVisible();
  await expect(page.getByText("Still working…", { exact: true })).toBeVisible();
  await stopButton.click();
  await expect.poll(() => cancelRequests).toBe(1);
  await expect(stopButton).toBeDisabled();
  await expect(stopButton).toHaveCount(0, { timeout: 5_000 });
  await expect(page.getByTestId("chat-reply-announcer")).toHaveText("");
  expect(runDispatches).toBe(1);
  expect(runRequests).toHaveLength(1); // The only dispatch is intercepted above; it cannot reach a provider.
});

test("J3.10: editing the last user message replaces it before the mocked re-ask", async ({ page }, testInfo) => {
  const original = "The original local question";
  const edited = "The corrected local question";
  const { spaceId, productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Edit last message", true, original);
  let dispatchCalls = 0;
  let dispatchBody: Record<string, unknown> | null = null;
  let truncateUrl: string | null = null;
  let truncateStatus: number | null = null;
  let truncateRetries = 0;
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/run$/.test(pathname)) dispatchCalls += 1;
    if (request.method() === "DELETE" && /\/sessions\/[^/]+\/messages$/.test(pathname)) truncateUrl = request.url();
  });
  // The local Wrangler/DO harness can drop an idempotent truncate request once while its
  // proxy is reconnecting. Retry that precise mutation once so this case verifies the successful
  // edit path; a repeated failure still surfaces as a test failure instead of being hidden.
  await page.route(/\/sessions\/[^/]+\/messages\?from=/, async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    let response: import("@playwright/test").APIResponse | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await route.fetch();
        if (response.status() < 500 || attempt === 1) break;
      } catch (error) {
        if (attempt === 1) throw error;
      }
      truncateRetries += 1;
    }
    if (!response) throw new Error("local transcript truncate did not return a response");
    truncateStatus = response.status();
    await route.fulfill({ response });
  });
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatchBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error_code: "qa_fixture_rejected", message: "QA edit re-ask intercepted" }),
    });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".n-said")).toHaveText(original);
  // Touch browsers keep per-message actions hidden until the message row is tapped.
  await page.locator(".n-said").click();
  await expect(page.getByRole("button", { name: "Edit and send again", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit and send again", exact: true }).click();
  const editInput = page.getByRole("textbox", { name: "Edit your message" });
  await expect(editInput).toHaveValue(original);
  await editInput.fill(edited);
  await page.locator(".n-msgs").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("QA edit re-ask intercepted", { exact: true })).toBeVisible();
  expect(dispatchCalls).toBe(1);
  expect(dispatchBody?.goal).toBe(edited);
  expect(truncateStatus).toBe(200);
  expect(truncateRetries).toBeLessThanOrEqual(1);
  expect(truncateUrl).toContain("from=");
  expect(new URL(truncateUrl!).searchParams.get("from")).toBeTruthy();
  await page.reload();
  await expect(page.locator(".n-said")).toHaveCount(1);
  await expect(page.locator(".n-said")).toHaveText(edited);
  expect(new URL(truncateUrl!).pathname).toContain(`/v1/spaces/${spaceId}/sessions/`);
});

test("J3.11: a completed mocked stream finalizes one answer after a duplicate delta", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Completed stream", true);
  let dispatchCalls = 0;
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatchCalls += 1;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ run_id: "qa-mocked-completed-run" }),
    });
  });
  await page.route(/\/sessions\/stream-ticket$/, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket: "qa-mocked-ticket" }) });
  });
  await page.route(/\/agent\/runs\/qa-mocked-completed-run\/stream(?:\?.*)?$/, async (route) => {
    const frames = [
      { type: "delta", content: "The ", offset: 0 },
      { type: "delta", content: "answer", offset: 4 },
      { type: "delta", content: "answer", offset: 4 },
      { type: "done", status: "completed", run_id: "qa-mocked-completed-run", final_answer: "The answer" },
    ];
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
    });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("Use only the local mocked response");
  await page.locator("button.send-btn").click();
  await expect(page.getByText("The answer", { exact: true })).toBeVisible();
  await expect(page.getByText("The answer", { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("chat-live-status")).toHaveCount(0);
  await expect(page.getByTestId("chat-reply-announcer")).toHaveText("Reply ready.");
  expect(dispatchCalls).toBe(1); // The only dispatch is intercepted above; it cannot reach a provider.
});

test("J3.12: a dropped mocked stream falls back to polling and finalizes one answer", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Stream reconnect", true);
  let dispatchCalls = 0;
  let pollCalls = 0;
  let streamCalls = 0;
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatchCalls += 1;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ run_id: "qa-mocked-dropped-stream-run" }),
    });
  });
  await page.route(/\/sessions\/stream-ticket$/, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket: "qa-mocked-ticket" }) });
  });
  await page.route(/\/agent\/runs\/qa-mocked-dropped-stream-run\/stream(?:\?.*)?$/, async (route) => {
    streamCalls += 1;
    // Deliver one partial delta, then close the mocked response. Chat handles the resulting
    // EventSource error by closing the stream and switching to durable run polling.
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify({ type: "delta", content: "The recovered ", offset: 0 })}\n\n`,
    });
  });
  await page.route(/\/agent\/runs\/qa-mocked-dropped-stream-run$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    pollCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "qa-mocked-dropped-stream-run",
        status: "completed",
        partial_answer: "The recovered ",
        final_answer: "The recovered answer",
      }),
    });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("Recover after a local stream drop");
  await page.locator("button.send-btn").click();
  await expect(page.locator(".n-msgs .n-bubble").last()).toContainText("The recovered", { timeout: 10_000 });
  await expect(page.getByText("The recovered answer", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("The recovered answer", { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("chat-live-status")).toHaveCount(0);
  expect(dispatchCalls).toBe(1); // The POST is intercepted; this case never reaches a provider.
  expect(streamCalls).toBe(1); // The UI closes SSE on error and resumes through polling.
  expect(pollCalls).toBeGreaterThanOrEqual(1);
});

test("J3.1: new session, send, stream, regenerate, stop, then edit and send again", async ({ page }, testInfo) => {
  // No chat session yet: the first send makes it. Messages are saved for real; only the runs are mocked.
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Whole conversation");
  const goals: string[] = [];
  const cancelled: string[] = [];
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    goals.push((route.request().postDataJSON() as { goal: string }).goal);
    await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ run_id: `qa-j31-${goals.length}` }) });
  });
  await page.route(/\/sessions\/stream-ticket$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket: "qa-mocked-ticket" }) }));
  // Runs 1 and 2 finish over the stream. Run 3 streams a few words and keeps running until it is stopped.
  await page.route(/\/agent\/runs\/qa-j31-\d\/stream(?:\?.*)?$/, async (route) => {
    const run = Number(/qa-j31-(\d)/.exec(route.request().url())![1]);
    const frames: object[] = [{ type: "delta", content: "Tokens so far", offset: 0 }];
    if (run < 3) frames.push({ type: "done", status: "completed", run_id: `qa-j31-${run}`, final_answer: `Answer number ${run}` });
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") });
  });
  await page.route(/\/agent\/runs\/qa-j31-\d$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const id = route.request().url().split("/").pop()!;
    const stopped = cancelled.includes(id);
    await route.fulfill({ json: { id, status: stopped ? "cancelled" : "running", partial_answer: "Tokens so far", ...(stopped ? { error: "Stopped by you" } : {}) } });
  });
  await page.route(/\/agent\/runs\/qa-j31-\d\/cancel$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    cancelled.push(route.request().url().split("/").at(-2)!);
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await page.locator("textarea:visible").fill("First question");
  await page.locator("button.send-btn").click();
  await expect(page.getByText("Answer number 1", { exact: true })).toBeVisible();

  await page.getByText("Answer number 1", { exact: true }).click();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByText("Answer number 2", { exact: true })).toBeVisible();
  await expect(page.getByText("Answer number 1", { exact: true })).toHaveCount(0);
  await expect(page.locator(".n-said")).toHaveText(["First question"]);

  await page.locator("textarea:visible").fill("Second question");
  await page.locator("button.send-btn").click();
  const stop = page.locator("form.n-compose").getByRole("button", { name: "Stop", exact: true });
  await expect(page.getByText("Tokens so far", { exact: true })).toBeVisible();
  await stop.click();
  await expect(stop).toHaveCount(0, { timeout: 10_000 });
  expect(cancelled).toEqual(["qa-j31-3"]);

  await page.locator(".n-said").last().click();
  await page.getByRole("button", { name: "Edit and send again", exact: true }).click();
  await page.getByRole("textbox", { name: "Edit your message" }).fill("Second question, fixed");
  await page.locator(".n-msgs").getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => goals.length).toBe(4);
  expect(goals).toEqual(["First question", "First question", "Second question", "Second question, fixed"]);
  await expect(page.locator(".n-said")).toHaveText(["First question", "Second question, fixed"]);
  // The replaced messages are gone from the saved chat too.
  await page.reload();
  await expect(page.locator(".n-said")).toHaveText(["First question", "Second question, fixed"]);
});

test("J3.2: the network drops mid-stream, then the run resumes into one reply", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Network drop", true);
  let dispatchCalls = 0;
  let online = false;
  let failedPolls = 0;
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatchCalls += 1;
    await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ run_id: "qa-j32" }) });
  });
  await page.route(/\/sessions\/stream-ticket$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ticket: "qa-mocked-ticket" }) }));
  // The stream ends after a few words, as a lost connection does.
  await page.route(/\/agent\/runs\/qa-j32\/stream(?:\?.*)?$/, (route) => route.fulfill({
    status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ type: "delta", content: "Half of ", offset: 0 })}\n\n`,
  }));
  await page.route(/\/agent\/runs\/qa-j32$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (!online) { failedPolls += 1; return route.abort("internetdisconnected"); }
    await route.fulfill({ json: { id: "qa-j32", status: "completed", partial_answer: "Half of ", final_answer: "Half of it, then the rest" } });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await page.locator("textarea:visible").fill("Lose the network during this");
  await page.locator("button.send-btn").click();
  await expect(page.getByText("Half of", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => failedPolls, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(page.getByText("Half of", { exact: true })).toBeVisible();
  online = true;
  await expect(page.getByText("Half of it, then the rest", { exact: true })).toBeVisible({ timeout: 30_000 });
  // One question and one reply: neither the partial words nor a second copy stays behind.
  await expect(page.locator(".n-msgs .n-bubble")).toHaveCount(1);
  await expect(page.getByTestId("chat-live-status")).toHaveCount(0);
  expect(dispatchCalls).toBe(1);
});

test("J3.8: context meter exposes manual compaction without dispatching a model run", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Context meter", true);
  const contextUsageCalls: string[] = [];
  const compactCalls: string[] = [];
  const agentRunCalls: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/run$/.test(pathname)) agentRunCalls.push(request.url());
  });
  await page.route(/\/sessions\/[^/]+\/context-usage(?:\?.*)?$/, async (route) => {
    contextUsageCalls.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        current_tokens: 65_000,
        model: "openrouter/z-ai/glm-5.3-flash",
        model_window: 100_000,
        percent_full: 65,
        transcript_complete: true,
        daily_used: 0,
        daily_limit: 1_000_000,
        weekly_used: 0,
        weekly_limit: 2_500_000,
        monthly_used: 0,
        monthly_limit: 5_000_000,
      }),
    });
  });
  await page.route(/\/sessions\/[^/]+\/compact$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    compactCalls.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });

  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("This chat is 65% full")).toBeVisible();
  const compactButton = page.locator(".n-compose-wrap").getByRole("button", { name: "Shorten it", exact: true });
  await expect(compactButton).toBeVisible();
  await compactButton.click();
  await expect(page.getByText("Shortened. Your messages stay.")).toBeVisible();
  expect(compactCalls).toHaveLength(1);
  // It is measured again afterwards.
  expect(contextUsageCalls.length).toBeGreaterThanOrEqual(2);
  expect(agentRunCalls).toEqual([]);
});

test("J3.6: phone panels, invite action and bot mention composer in a session of several bots", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-"), "This is the phone layout");
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Group chat UI", true);
  await page.route(new RegExp("/v1/spaces/[^/]+/threads/" + threadId + "(?:\\?.*)?$"), async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const original = await route.fetch();
    const thread = await original.json();
    await route.fulfill({ response: original, json: { ...thread, group_host_bot_id: projectId,
      viewer_group_bot_ids: [projectId],
      bot_group_members: [
        { bot_id: projectId, bot_name: "Bot 2", agent_id: "host-agent", status: "accepted", role: "host" },
        { bot_id: "guest-project", bot_name: "Bit 3", agent_id: "guest-agent", status: "accepted", role: "guest" },
      ],
    } });
  });
  await page.route(/\/sessions\/[^/]+\/agent\/(run|mention-run)$/, async (route) => {
    expect(route.request().url()).toContain("/mention-run");
    expect(route.request().postDataJSON().text).toBe("@Bit 3 hey");
    await route.fulfill({ json: { dispatched: [], mentioned_count: 1 } });
  });
  await page.goto("/p/" + productSlug + "/bots/" + projectId + "/chats/" + threadId, { waitUntil: "domcontentloaded" });
  await addToMessage(page, "Invite another bot");
  const inviteDialog = page.getByRole("dialog", { name: "Invite another bot" });
  await expect(inviteDialog).toBeVisible();
  await expect(inviteDialog.getByRole("button", { name: "Invite", exact: true })).toBeDisabled();
  await inviteDialog.getByRole("button", { name: "Not now" }).click();
  await expect(inviteDialog).toHaveCount(0);
  const memory = await addPanel(page, "Memory");
  await addPanel(page, "Files");
  await expect(memory).toBeVisible();
  await showChat(page);
  await expect(memory).not.toBeVisible();
  await expect(page.getByRole("region", { name: "Files", exact: true })).not.toBeVisible();
  await showCanvas(page);
  await expect(memory).toBeVisible();
  await showChat(page);
  const composer = page.locator("textarea:visible");
  await composer.fill("@");
  const bit = page.getByRole("listbox", { name: "Mention a bot" }).getByRole("option", { name: "Bit 3" });
  const bot = page.getByRole("listbox", { name: "Mention a bot" }).getByRole("option", { name: "Bot 2" });
  await expect(bit).toBeVisible();
  await expect(bot).toBeVisible();
  await composer.fill("@Bi");
  await expect(bit).toBeVisible();
  await expect(bot).toHaveCount(0);
  await bit.click();
  await expect(composer).toHaveValue("@Bit 3 ");
  await expect(bit).toHaveCount(0);
  await composer.fill("@Bit 3 hey");
  await page.locator("button.send-btn").click();
  await expect(page.locator(".n-said strong")).toHaveText("@Bit 3");
  await expect(page.getByText("Message posted. No bot was available to answer it.")).toBeVisible();
});

test("D22.M2.1: a chat with 500 messages is a quiet log that passes axe", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Long chat", true);
  const messages = Array.from({ length: 500 }, (_, index) => ({
    id: `qa-long-${index}`,
    role: index % 2 ? "assistant" : "user",
    content: `Long chat message ${index}`,
    created_at: new Date(Date.now() - (500 - index) * 1000).toISOString(),
  }));
  await page.route(/\/sessions\/[^/]+\/messages\?limit=/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: messages });
  });
  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Long chat message 499", { exact: true })).toBeVisible();
  const log = page.getByRole("log");
  await expect(log).toHaveAttribute("aria-live", "off");
  await expect(log.locator(".n-said").first()).toHaveAttribute("dir", "auto");
  await expect(log.locator(".n-bubble").first()).toHaveAttribute("dir", "auto");
  await expect(page.getByTestId("chat-reply-announcer")).toHaveText("");
  await expectNoSeriousAccessibilityViolations(page);
});

test("D22.M2.2: Enter during IME composition does not send, and on a touch keyboard Enter is a new line", async ({ page }, testInfo) => {
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "IME", true);
  let dispatchCalls = 0;
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatchCalls += 1;
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error_code: "qa_fixture_rejected", message: "QA IME run intercepted" }) });
  });
  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  const composer = page.locator("textarea:visible");
  await composer.fill("にほんご");
  await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await composer.dispatchEvent("keydown", { key: "Enter", keyCode: 229 });
  await expect(composer).toHaveValue("にほんご");
  if (testInfo.project.name.startsWith("desktop-")) {
    await composer.press("Enter");
    await expect(page.getByText("QA IME run intercepted", { exact: true })).toBeVisible();
    expect(dispatchCalls).toBe(1);
  } else {
    await composer.press("End");
    await composer.press("Enter");
    await expect(composer).toHaveValue("にほんご\n");
    expect(dispatchCalls).toBe(0);
    await page.locator("button.send-btn").click();
    await expect.poll(() => dispatchCalls).toBe(1);
  }
});

test("D22.M2.2: the message box stays visible when an on-screen keyboard shrinks the visual viewport", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-"), "This is the phone layout");
  // No test browser opens a real keyboard, so the visual viewport is stood in for and shrunk by hand.
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, width: window.innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => viewport });
  });
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Keyboard", true);
  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  const composer = page.locator("textarea:visible");
  await composer.click();
  const keyboard = async (height: number | null) => page.evaluate((next) => {
    const viewport = window.visualViewport as unknown as EventTarget & { height: number };
    viewport.height = next ?? window.innerHeight;
    viewport.dispatchEvent(new Event("resize"));
  }, height);
  const bottom = () => page.locator("form.n-compose").evaluate((form) => form.getBoundingClientRect().bottom);
  await keyboard(360);
  await expect.poll(bottom).toBeLessThanOrEqual(360);
  await keyboard(null);
  await expect.poll(bottom).toBeGreaterThan(360);
});

test("D22.W4: the search field shows where the keyboard is", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("desktop-"), "A keyboard journey");
  const { productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Focus ring", true);
  await page.goto(`/p/${productSlug}/bots/${projectId}/chats/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("textbox", { name: "Search or jump to" })).toBeFocused();
  await expect(page.locator(".n-palette-input")).toHaveCSS("outline-style", "solid");
});
