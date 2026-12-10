import { expect, test } from "@playwright/test";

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
  const project = await projectResponse.json() as { id: string; name: string; avatar_key?: string };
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
  return { spaceId: userSpace.id, productSlug, projectId: project.id, threadId: thread.id, projectName: project.name, avatarKey: project.avatar_key };
}

test("J3.6 Phase 1: a signed-in Spaces retry recovers without a page reload", async ({ page }, testInfo) => {
  const { productSlug } = await createConversationFixture(page, testInfo, "Spaces recovery");
  let requests = 0;
  let outage = true;
  let mainFrameNavigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) mainFrameNavigations++;
  });
  await page.route((url) => url.origin === "http://127.0.0.1:8787"
    && /^\/v1\/spaces\/[^/]+\/my-spaces$/.test(url.pathname), async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    requests++;
    if (!outage) return route.continue();
    return route.fulfill({
      status: 503,
      headers: { "access-control-allow-origin": "*" },
      json: { request_id: "phase1-spaces-qa-503", message: "Synthetic internal diagnostic must not be shown" },
    });
  });
  await page.goto(`/p/${productSlug}/workflows`, { waitUntil: "domcontentloaded" });
  const notice = page.getByRole("alert").filter({ hasText: "Could not load your Spaces" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("The Spaces service didn’t respond successfully.");
  await expect(notice).toContainText("Support reference: phase1-spaces-qa-503");
  await expect(notice).not.toContainText("Synthetic internal diagnostic");
  const urlAfterBoot = page.url();
  const navigationsBeforeRetry = mainFrameNavigations;
  const requestsBeforeRetry = requests;
  outage = false;
  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Workflows", exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(requests).toBeGreaterThan(requestsBeforeRetry);
  expect(page.url()).toBe(urlAfterBoot);
  expect(mainFrameNavigations).toBe(navigationsBeforeRetry);
});

test("J3.6: a paused Workflow Plan uses the saved Bot avatar after reload", async ({ page }, testInfo) => {
  const { spaceId, productSlug, projectId, projectName, avatarKey } = await createConversationFixture(page, testInfo, "Workflow avatar");
  // The local product API assigns and persists the avatar when the fixture Bot is created.
  expect(avatarKey).toMatch(/^origami-drop:[a-z]+:(blue|violet|teal|pink)$/);
  const colors: Record<string, string> = { blue: "#2F55E8", violet: "#7B4DEB", teal: "#0FA39A", pink: "#E04A82" };
  const color = colors[avatarKey!.split(":")[2]!];
  const bodyPath = `svg .naelao-drop-bob > path[fill="${color}"]`;

  // Stub only local schedule/history reads. Never add a scheduled job or dispatch a run.
  const jobId = "disabled-workflow-avatar-fixture";
  const name = "Paused avatar QA workflow";
  const goal = "Inert workflow fixture";
  const wire = { headers: { "access-control-allow-origin": "*" } };
  await page.route((url) => url.origin === "http://127.0.0.1:8787" && url.pathname === `/v1/spaces/${spaceId}/scheduled-jobs`, async (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ ...wire, json: { data: [{
      id: jobId, name, goal, project_id: projectId, cron_expression: "0 9 * * 1", enabled: 0,
      approved_actions: [], max_run_credits: 0, consecutive_failures: 0, last_run_at: null,
    }] } });
  });
  await page.route((url) => url.origin === "http://127.0.0.1:8787" && url.pathname === `/v1/spaces/${spaceId}/scheduled-job-runs`, (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ ...wire, json: { data: [] } });
  });

  await page.goto(`/p/${productSlug}/workflows?workflow=${jobId}`, { waitUntil: "domcontentloaded" });
  const plan = page.getByRole("region", { name: "Plan", exact: true });
  const sidebarAvatar = page.locator("#sidebar .lp-bot-row").filter({ has: page.locator("strong", { hasText: projectName }) }).locator(bodyPath);
  for (let visit = 0; visit < 2; visit++) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(plan.getByRole("button", { name: "Run from here" })).toBeDisabled();
    await expect(sidebarAvatar).toHaveCount(1);
    const savedShape = await sidebarAvatar.getAttribute("d");
    expect(savedShape).toBeTruthy();
    await expect(plan.locator(".lwf-legend").locator(bodyPath)).toHaveAttribute("d", savedShape!);
    const assigned = plan.getByRole("listitem").filter({ hasText: goal });
    await expect(assigned.locator(bodyPath)).toHaveAttribute("d", savedShape!);
    await page.getByRole("tab", { name: "Bots 1", exact: true }).click();
    await expect(page.getByRole("region", { name: "Bots", exact: true }).locator(bodyPath)).toHaveAttribute("d", savedShape!);
    if (visit === 0) await page.reload({ waitUntil: "domcontentloaded" });
  }
});

test("J3.6 Phase 1: Create paused opens the saved Plan without dispatch", async ({ page }, testInfo) => {
  const { spaceId, productSlug, projectId } = await createConversationFixture(page, testInfo, "Create paused");
  const listPath = `/v1/spaces/${spaceId}/scheduled-jobs`;
  const goal = "Summarize synthetic inbox without sending anything";
  const jobId = "created-paused-browser-fixture";
  const wire = { headers: { "access-control-allow-origin": "*" } };
  const writes: Record<string, unknown>[] = [];
  const dispatches: string[] = [];
  let job: Record<string, unknown> | undefined;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/(?:agent\/(?:run|mention-run)|scheduled-jobs\/[^/]+\/(?:run|start))$/.test(new URL(request.url()).pathname)) {
      dispatches.push(request.url());
    }
  });
  await page.route((u) => u.origin === "http://127.0.0.1:8787" && u.pathname === listPath, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.continue();
    if (request.method() === "GET") return route.fulfill({ ...wire, json: { data: job ? [job] : [] } });
    expect(request.method()).toBe("POST");
    const payload = request.postDataJSON() as Record<string, unknown>;
    writes.push(payload);
    expect(payload).toMatchObject({ goal, project_id: projectId, enabled: false, approved_actions: [], max_run_credits: 0 });
    job = { ...payload, id: jobId, enabled: false, consecutive_failures: 0, last_run_at: null };
    return route.fulfill({ ...wire, status: 201, json: job });
  });
  await page.route((u) => u.origin === "http://127.0.0.1:8787" && u.pathname === `/v1/spaces/${spaceId}/scheduled-job-runs`,
    (route) => route.request().method() === "OPTIONS" ? route.continue() : route.fulfill({ ...wire, json: { data: [] } }));
  await page.goto(`/p/${productSlug}/workflows`, { waitUntil: "domcontentloaded" });
  await page.getByRole("combobox", { name: "Which bot runs it" }).selectOption(projectId);
  await page.getByRole("textbox", { name: "What should happen" }).fill(goal);
  await page.getByRole("button", { name: "Create paused", exact: true }).click();
  const plan = page.getByRole("region", { name: "Plan", exact: true });
  await expect(plan.getByRole("listitem").filter({ hasText: goal })).toBeVisible();
  await expect(plan.getByRole("button", { name: "Run from here" })).toBeDisabled();
  expect(writes).toHaveLength(1);
  expect(dispatches).toEqual([]);
});

test("J3.6 Phase 1: Live dictation appends to a draft without sending", async ({ page }, testInfo) => {
  const { spaceId, productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Live dictation");
  const transcript = "synthetic transcript";
  const shipments: string[] = [];
  const speechRequests: { projectId: string | null; body: string | null; type: string | undefined }[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/(?:agent\/(?:run|mention-run)|sessions\/[^/]+\/messages)$/.test(new URL(r.url()).pathname)) shipments.push(r.url());
  });
  await page.addInitScript(() => {
    // Browser-side recorder fixture only. No permission request, real speech or external provider.
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    } });
    class SyntheticRecorder {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm;codecs=opus";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        window.setTimeout(() => {
          this.ondataavailable?.({ data: new Blob(["synthetic audio"], { type: this.mimeType }) });
          this.onstop?.();
        }, 450);
      }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: SyntheticRecorder });
  });
  await page.route((u) => u.origin === "http://127.0.0.1:8787" && u.pathname === `/v1/spaces/${spaceId}/voice/transcribe`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.continue();
    expect(request.method()).toBe("POST");
    speechRequests.push({
      projectId: new URL(request.url()).searchParams.get("project_id"),
      body: request.postData(),
      type: request.headers()["content-type"],
    });
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { ok: true, text: transcript, model: "synthetic", payer: "platform", seconds: 1 } });
  });
  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  const textarea = page.locator("textarea:visible");
  await textarea.fill("Keep my draft");
  await page.getByRole("button", { name: "Dictate message", exact: true }).click();
  await page.getByRole("button", { name: "Stop dictation", exact: true }).click();
  await expect(textarea).toHaveValue(`Keep my draft ${transcript}`);
  expect(speechRequests).toEqual([{ projectId, body: "synthetic audio", type: "audio/webm;codecs=opus" }]);
  expect(shipments).toEqual([]);
});

test("J3.5: reject more than six pending chat attachments without uploading or starting a run", async ({ page }, testInfo) => {
  const { spaceId, productSlug, projectId, threadId } = await createConversationFixture(page, testInfo, "Attachment validation");
  const modelRequests: string[] = [];
  const uploadRequests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/(run|mention-run)$/.test(pathname)) modelRequests.push(request.url());
    if (/\/sessions\/[^/]+\/uploads(?:\/|$)/.test(pathname)) uploadRequests.push(request.url());
  });
  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  // Live plan chat: the pill input is always visible; Attach opens the file picker directly.
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Attach files", exact: true })).toBeVisible();
  await page.locator('.lpc-compose input[type="file"]').setInputFiles(Array.from({ length: 7 }, (_, index) => ({
    name: `attachment-${index + 1}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from(`fixture ${index + 1}`),
  })));

  await expect(page.getByText("Attach at most 6 files to one message.", { exact: true })).toBeVisible();
  await expect(page.locator(".lpc-uploads span")).toHaveCount(0);
  expect(uploadRequests).toEqual([]);
  expect(modelRequests).toEqual([]);
});

test("J3.6: the Live Plan model panel is outside tabs, updates estimates and preserves the draft", async ({ page }, testInfo) => {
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

  const url = `/p/${productSlug}/projects/${projectId}/threads/${threadId}`;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const draft = "Do not send this draft";
  const composer = page.locator(".lpc-compose textarea");
  await composer.fill(draft);
  await expect(page.getByText(priorMessage, { exact: true })).toBeVisible();
  const openModelSettings = page.getByRole("button", { name: "Choose model and effort", exact: true });
  await expect(openModelSettings).toHaveCount(1);
  await expect(page.locator(".lpc-compose").getByRole("button", { name: "Choose model and effort", exact: true })).toBeVisible();
  await openModelSettings.click();
  const modelPicker = page.getByRole("dialog", { name: "Model & effort", exact: true });
  await expect(modelPicker).toBeVisible();
  await expect(page.locator(".lp-cv-canvas > [data-testid='canvas-model-host']").getByRole("dialog", { name: "Model & effort" })).toBeVisible();
  await expect(page.locator(".lp-cv-tabsrow").getByRole("dialog", { name: "Model & effort" })).toHaveCount(0);
  await expect(page.getByText("Planner model", { exact: true })).not.toBeVisible();
  await expect(modelPicker.getByText("0.2500 credits per run (30 days)")).toBeVisible();
  await expect(modelPicker.getByText(/≈ [0-9.]+ credits/)).toBeVisible();

  const bounds = await modelPicker.evaluate((panel) => ({ left: panel.getBoundingClientRect().left, right: panel.getBoundingClientRect().right, width: window.innerWidth }));
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.width + 1);

  await modelPicker.getByRole("button", { name: /Fixture alternative/ }).click();
  await expect(openModelSettings).toContainText("Fixture alternative");
  await expect(modelPicker.getByRole("button", { name: /Fixture alternative/ })).toHaveAttribute("aria-pressed", "true");
  await expect(modelPicker.getByText("No recent usage data")).toBeVisible();
  await expect(modelPicker.getByText("Current estimate unavailable")).toBeVisible();
  await expect.poll(() => page.evaluate((id) => localStorage.getItem(`naelao_preferred_model:${id}`), spaceId)).toBe(alternative);
  await expect(composer).toHaveValue(draft);

  await modelPicker.getByRole("button", { name: /GLM 5.3 Flash/ }).click();
  const highEffort = modelPicker.getByRole("button", { name: "High", exact: true });
  await highEffort.click();
  await expect.poll(() => page.evaluate((id) => localStorage.getItem(`naelao_preferred_effort:${id}:openrouter/z-ai/glm-5.3-flash`), spaceId)).toBe("high");
  await highEffort.focus();
  await page.keyboard.press("Escape");
  await expect(modelPicker).not.toBeVisible();
  await expect(openModelSettings).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await expect(page.getByText(priorMessage, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(url);
  await openModelSettings.click();
  await modelPicker.getByRole("button", { name: "Close model selector" }).click();
  await expect(composer).toHaveValue(draft);

  await page.reload();
  await openModelSettings.click();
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
  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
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
  await expect(page.locator(".lpc-row.person")).toHaveCount(0);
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

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("Keep this request local and mocked");
  await page.locator("button.send-btn").click();
  const stopButton = page.getByTestId("project-workspace").getByRole("button", { name: "Stop", exact: true });
  await expect(stopButton).toBeVisible();
  await expect(page.getByText("Still working…", { exact: true })).toBeVisible();
  await stopButton.click();
  await expect.poll(() => cancelRequests).toBe(1);
  // While the cancellation is in flight the Live composer relabels the button "Stopping".
  const stoppingButton = page.getByTestId("project-workspace").getByRole("button", { name: /^Stop(ping)?$/ });
  await expect(stoppingButton).toBeDisabled();
  await expect(stoppingButton).toHaveCount(0, { timeout: 5_000 });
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

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".lpc-row.person .lpc-bubble")).toHaveText(original);
  // Touch browsers keep per-message actions hidden until the message row is tapped.
  await page.locator(".lpc-row.person").click();
  await expect(page.getByRole("button", { name: "Edit and ask again", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit and ask again", exact: true }).click();
  const editInput = page.locator(".lpc-row.person .lpc-edit textarea");
  await expect(editInput).toHaveValue(original);
  await editInput.fill(edited);
  await page.locator(".lpc-edit").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("QA edit re-ask intercepted", { exact: true })).toBeVisible();
  expect(dispatchCalls).toBe(1);
  expect(dispatchBody?.goal).toBe(edited);
  expect(truncateStatus).toBe(200);
  expect(truncateRetries).toBeLessThanOrEqual(1);
  expect(truncateUrl).toContain("from=");
  expect(new URL(truncateUrl!).searchParams.get("from")).toBeTruthy();
  await page.reload();
  await expect(page.locator(".lpc-row.person .lpc-bubble")).toHaveCount(1);
  await expect(page.locator(".lpc-row.person .lpc-bubble")).toHaveText(edited);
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

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("Use only the local mocked response");
  await page.locator("button.send-btn").click();
  await expect(page.getByText("The answer", { exact: true })).toBeVisible();
  await expect(page.getByText("The answer", { exact: true })).toHaveCount(1);
  await expect(page.locator(".lpc-streaming")).toHaveCount(0);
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

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("textarea:visible")).toHaveCount(1);
  await page.locator("textarea:visible").fill("Recover after a local stream drop");
  await page.locator("button.send-btn").click();
  await expect(page.locator(".lpc-streaming")).toContainText("The recovered", { timeout: 10_000 });
  await expect(page.getByText("The recovered answer", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("The recovered answer", { exact: true })).toHaveCount(1);
  await expect(page.locator(".lpc-streaming")).toHaveCount(0);
  expect(dispatchCalls).toBe(1); // The POST is intercepted; this case never reaches a provider.
  expect(streamCalls).toBe(1); // The UI closes SSE on error and resumes through polling.
  expect(pollCalls).toBeGreaterThanOrEqual(1);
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

  await page.goto(`/p/${productSlug}/projects/${projectId}/threads/${threadId}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("65% context", { exact: true })).toBeVisible();
  const compactButton = page.locator(".chat-input-area .context-usage-meter-compact").getByRole("button", { name: "Compact", exact: true });
  await expect(compactButton).toBeVisible();
  await compactButton.click();
  await expect(page.locator(".chat-input-area .context-usage-meter-compact").getByRole("button", { name: "Compacted", exact: true })).toBeVisible();
  expect(compactCalls).toHaveLength(1);
  expect(contextUsageCalls.length).toBeGreaterThanOrEqual(2);
  expect(agentRunCalls).toEqual([]);
});

test("J3.6: phone group tabs, invite action and bot mention composer", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-"), "The group sheet is specific to the phone layout");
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
  await page.goto("/p/" + productSlug + "/projects/" + projectId + "/threads/" + threadId, { waitUntil: "domcontentloaded" });
  const groupOptions = page.getByRole("button", { name: "Group options" });
  await groupOptions.click();
  const sheet = page.getByRole("dialog", { name: "Chat options" });
  const tabs = sheet.getByRole("tablist", { name: "Chat tabs" });
  const invite = sheet.locator(".lp-mchat-tabs").getByRole("button", { name: "Invite bot" });
  await expect(invite).toBeVisible();
  await invite.click();
  const inviteDialog = page.getByRole("dialog", { name: "Invite bots" });
  await expect(inviteDialog).toBeVisible();
  await inviteDialog.getByRole("button", { name: "Cancel" }).click();
  await groupOptions.click();
  await sheet.getByRole("button", { name: /^Files/ }).click();
  await sheet.getByRole("button", { name: /^Memory/ }).click();
  await expect(tabs.getByRole("tab", { name: "Files" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Memory" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Tabs", exact: true })).toHaveCount(0);
  await tabs.getByRole("tab", { name: "Files" }).click();
  await expect(page.getByRole("region", { name: "Files", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Memory", exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const composer = page.locator("textarea:visible");
  await composer.fill("@");
  const bit = page.getByRole("button", { name: "@Bit 3" });
  const bot = page.getByRole("button", { name: "@Bot 2" });
  await expect(bit).toBeVisible();
  await expect(bot).toBeVisible();
  await composer.fill("@Bi");
  await expect(bit).toBeVisible();
  await expect(bot).toHaveCount(0);
  await bit.click();
  await expect(composer).toHaveValue("@Bit 3 ");
  await expect(page.locator(".lcz-highlight span")).toHaveText("@Bit 3");
  await expect(bit).toHaveCount(0);
  await composer.fill("@Bit 3 hey");
  await page.locator("button.send-btn").click();
  await expect(page.locator(".lpc-row.person .lpc-mention-text")).toHaveText("@Bit 3");
  await expect(page.getByText("Message posted. No bot was available to answer it.")).toBeVisible();
});
