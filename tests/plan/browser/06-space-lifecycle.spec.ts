import { expect, test } from "@playwright/test";

async function getQaFixture(page: import("@playwright/test").Page) {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<{ spaceId: string; productSlug: string }>;
}

test("J2.2: a failed Space retries its saved intent and reports when intent is missing", async ({ page }, testInfo) => {
  const { spaceId: productSpaceId, productSlug } = await getQaFixture(page);
  const rateLimitClientKey = crypto.randomUUID();
  await page.route("http://127.0.0.1:8787/**", route => route.continue({
    headers: { ...route.request().headers(), "x-naelao-test-client": rateLimitClientKey },
  }));

  const enabled = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-provisioning-mode", { data: { enabled: true } });
  expect(enabled.ok()).toBeTruthy();
  try {
    const email = `j2-2-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
    const password = "browser-test-password";
    const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${productSpaceId}/end-users/signup`, {
      data: { email, password, display_name: "Space Lifecycle Test User" },
    });
    expect(signup.status()).toBe(201);

    await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
    await page.getByPlaceholder("Email").fill(email);
    await page.getByPlaceholder("Password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));

    const createFailedSpace = async (name: string) => {
      await page.goto(`/p/${productSlug}/spaces`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "New Space" }).click();
      await page.getByPlaceholder("What is this Space for?").fill(name);
      const responsePromise = page.waitForResponse(response =>
        response.request().method() === "POST" && response.url().includes(`/v1/spaces/${productSpaceId}/spaces`));
      await page.getByRole("button", { name: "Create Space", exact: true }).click();
      const response = await responsePromise;
      expect(response.status()).toBe(201);
      const created = await response.json() as { id: string; status: string };
      expect(created.status).toBe("provisioning");
      return created.id;
    };

    const retrySpaceId = await createFailedSpace(`QA J2.2 Retry ${testInfo.project.name}`);
    await page.goto(`/p/${productSlug}/spaces/${retrySpaceId}`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));
    await page.goto(`/p/${productSlug}/dashboard`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/dashboard$`));
    await expect(page.getByText("error", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry setup" })).toBeVisible();

    const retryResponse = page.waitForResponse(response =>
      response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${retrySpaceId}/provisioning/retry`));
    await page.getByRole("button", { name: "Retry setup" }).click();
    expect((await retryResponse).status()).toBe(202);
    await expect(page.getByText("active", { exact: true })).toBeVisible({ timeout: 45_000 });

    const messagesResponse = await page.request.get(`http://127.0.0.1:8787/__test/browser/qa-provisioning-messages?spaceId=${encodeURIComponent(retrySpaceId)}`);
    expect(messagesResponse.ok()).toBeTruthy();
    const replay = await messagesResponse.json() as { messages: unknown[]; savedIntent: unknown };
    expect(replay.messages).toHaveLength(2);
    expect(replay.messages[0]).toEqual(replay.savedIntent);
    expect(replay.messages[1]).toEqual(replay.savedIntent);

    const missingIntentSpaceId = await createFailedSpace(`QA J2.2 Missing ${testInfo.project.name}`);
    const removed = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-remove-provisioning-intent", { data: { spaceId: missingIntentSpaceId } });
    expect(await removed.json()).toEqual({ removed: true });
    await page.goto(`/p/${productSlug}/spaces/${missingIntentSpaceId}`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));
    await page.goto(`/p/${productSlug}/dashboard`, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/dashboard$`));
    await expect(page.getByText("error", { exact: true })).toBeVisible();
    const missingResponse = page.waitForResponse(response =>
      response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${missingIntentSpaceId}/provisioning/retry`));
    await page.getByRole("button", { name: "Retry setup" }).click();
    expect((await missingResponse).status()).toBe(409);
    await expect(page.getByText("Saved Space setup details are unavailable, so this Space cannot be retried. Contact support to restore it.")).toBeVisible();
    const missingMessages = await page.request.get(`http://127.0.0.1:8787/__test/browser/qa-provisioning-messages?spaceId=${encodeURIComponent(missingIntentSpaceId)}`);
    expect((await missingMessages.json() as { messages: unknown[] }).messages).toHaveLength(1);
  } finally {
    await page.request.post("http://127.0.0.1:8787/__test/browser/qa-provisioning-mode", { data: { enabled: false } });
  }
});

test("J2.3: switching Spaces ignores stale requests and persists the selection across devices", async ({ page, browser }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `j2-3-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Space Switch Test User" },
  });
  expect(signup.status()).toBe(201);
  const { end_user_id: userId } = await signup.json() as { end_user_id: string };
  // Verification keeps the ownership banner from covering the mobile menu button.
  const verificationEmail = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(userId)}`,
  );
  expect(verificationEmail.ok()).toBeTruthy();
  const verification = await verificationEmail.json() as { token: string };
  const verified = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/verify-email`, { data: { token: verification.token } });
  expect(verified.status()).toBe(200);
  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Email").fill(email);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));

  const createSpace = async (name: string) => {
    const session = await page.evaluate((id) => {
      const value = localStorage.getItem(`naelao_product_session:${id}`);
      return value ? JSON.parse(value) as { session_token: string } : null;
    }, spaceId);
    expect(session?.session_token).toBeTruthy();
    const response = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/spaces`, {
      headers: { authorization: `Bearer ${session!.session_token}`, "x-naelao-end-user-id": userId },
      data: { name },
    });
    expect(response.status()).toBe(201);
    return response.json() as Promise<{ id: string }>;
  };
  const first = await createSpace(`QA J2.3 A ${testInfo.project.name}`);
  const second = await createSpace(`QA J2.3 B ${testInfo.project.name}`);
  const firstName = `QA J2.3 A ${testInfo.project.name}`;
  const secondName = `QA J2.3 B ${testInfo.project.name}`;
  const firstProject = `J2.3 ${testInfo.project.name} stale A project`;
  const secondProject = `J2.3 ${testInfo.project.name} current B project`;
  let releaseFirst!: () => void;
  let firstRequestStarted!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const firstStarted = new Promise<void>(resolve => { firstRequestStarted = resolve; });
  await page.route(`**/v1/spaces/${first.id}/projects`, async route => {
    firstRequestStarted();
    await firstGate;
    await route.fulfill({ json: { data: [{ id: `stale-${first.id}`, name: firstProject }], count: 1 } });
  });
  await page.route(`**/v1/spaces/${second.id}/projects`, route =>
    route.fulfill({ json: { data: [{ id: `current-${second.id}`, name: secondProject }], count: 1 } }));

  await page.goto(`/p/${productSlug}/dashboard`, { waitUntil: "domcontentloaded" });
  const switchTo = async (name: string) => {
    if ((page.viewportSize()?.width ?? 1280) <= 900) {
      // Mobile uses an off-canvas drawer; the sidebar's Open sidebar control only changes
      // its desktop collapsed state and does not open this drawer.
      const sidebar = page.locator("#sidebar");
      if (!(await sidebar.evaluate((element) => element.classList.contains("mobile-open")))) {
        const homeMenu = page.locator(".home-mobile-menu-btn");
        if (await homeMenu.isVisible()) await homeMenu.click();
        else await page.locator(".shell-mobile-topbar button").click();
        await expect(sidebar).toHaveClass(/mobile-open/);
      }
    } else {
      const openSidebar = page.getByRole("button", { name: "Open sidebar" });
      if (await openSidebar.isVisible()) await openSidebar.click();
    }
    const spaceRow = page.locator(".space-row");
    await spaceRow.click();
    // The first click on a collapsed sidebar only expands it; a second click opens the
    // switcher. Read the rendered state so both starting states use the same journey.
    if (await spaceRow.getAttribute("aria-expanded") !== "true") await spaceRow.click();
    await expect(spaceRow).toHaveAttribute("aria-expanded", "true");
    const spaceOption = page.locator(".space-item").filter({ hasText: name });
    await spaceOption.scrollIntoViewIfNeeded();
    await expect(spaceOption).toBeInViewport();
    await spaceOption.click();
    await expect(page.locator(".space-name")).toHaveText(name);
    // The selection updates before the Shell finishes routing home. This fixture's root route
    // redirects to /new; wait for that final page so the pathname effect has closed the drawer.
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));
    if ((page.viewportSize()?.width ?? 1280) <= 900) {
      await expect(page.locator(".home-mobile-menu-btn")).toBeVisible();
      await expect(page.locator("#sidebar")).not.toHaveClass(/mobile-open/);
    }
  };
  await switchTo(firstName);
  await firstStarted;
  await switchTo(secondName);
  await expect(page.getByText(secondProject, { exact: true })).toBeVisible();
  releaseFirst();
  await expect(page.getByText(firstProject, { exact: true })).toHaveCount(0);
  await expect(page.locator(".space-name")).toHaveText(secondName);

  await page.reload();
  await expect(page.locator(".space-name")).toHaveText(secondName);
  const remoteContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const remotePage = await remoteContext.newPage();
    await remotePage.goto(`/p/${productSlug}/dashboard`, { waitUntil: "domcontentloaded" });
    await expect(remotePage.locator(".space-name")).toHaveText(secondName);
  } finally {
    await remoteContext.close();
  }
});
