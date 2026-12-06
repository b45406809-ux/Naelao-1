import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function getQaFixture(page: import("@playwright/test").Page) {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<{ spaceId: string; productSlug: string }>;
}

async function expectNoSeriousAccessibilityViolations(page: import("@playwright/test").Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map((node) => node.target) }));
  expect(serious).toEqual([]);
}

test("J1.1: signup sends a verification email and verifying removes the banner", async ({ page }, testInfo) => {
  const { productSlug, spaceId } = await getQaFixture(page);
  const email = `signup-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";

  await page.goto(`/p/${productSlug}/signup`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Name (optional)").fill("Signup Journey User");
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByPlaceholder("Password (min 8 characters)").fill(password);
  const signupResponsePromise = page.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith("/end-users/signup"));
  await page.getByRole("button", { name: "Create account" }).click();
  const signupResponse = await signupResponsePromise;
  expect(signupResponse.status()).toBe(201);
  const signup = await signupResponse.json() as { end_user_id: string };
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}$`));
  await expect(page.getByText("Verify your email address to confirm account ownership.")).toBeVisible();

  const mailResponse = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(signup.end_user_id)}`
  );
  expect(mailResponse.ok()).toBeTruthy();
  const mail = await mailResponse.json() as { provider_accepted: boolean; status: string; provider_receipt_id: string; token: string; verify_url: string | null };
  expect(mail).toMatchObject({ provider_accepted: true, status: "accepted" });
  expect(mail.provider_receipt_id).toMatch(/^qa-mail-/);
  expect(mail.token).toBeTruthy();
  expect(mail.verify_url).toContain(`/p/${productSlug}/verify-email#token=`);

  const verifyResponsePromise = page.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith("/end-users/verify-email"));
  await page.goto(`/p/${productSlug}/verify-email#token=${encodeURIComponent(mail.token)}`, { waitUntil: "domcontentloaded" });
  const verifyResponse = await verifyResponsePromise;
  expect(verifyResponse.status()).toBe(200);
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/verify-email$`));
  await expect(page.getByText("Your email is verified. Your free starting credits are now available.")).toBeVisible();
  await page.getByRole("button", { name: /Continue to/ }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}$`));
  await expect(page.getByText("Verify your email address to confirm account ownership.")).toHaveCount(0);
  await expectNoSeriousAccessibilityViolations(page);
});

test("J1.6: WhatsApp sign-in is hidden when no sender is configured", async ({ page }) => {
  const { productSlug } = await getQaFixture(page);
  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "WhatsApp", exact: true })).toHaveCount(0);
});

test("J1.3: signs in, reloads, and retains the Product session", async ({ page }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `shell-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Shell Test User" },
  });
  expect(signup.status()).toBe(201);

  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Sign in to continue")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill("incorrect-browser-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Incorrect email or password")).toBeVisible();
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));
  await expect(page.getByRole("button", { name: "New Space" })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));
  await expect(page.getByRole("button", { name: "New Space" })).toBeVisible();

  const originalToken = await page.evaluate((id) => {
    const key = `naelao_product_session:${id}`;
    const session = JSON.parse(localStorage.getItem(key) ?? "null") as { session_token: string; expires_at: string } | null;
    if (!session) throw new Error("Product session was not persisted");
    localStorage.setItem(key, JSON.stringify({ ...session, expires_at: "2000-01-01T00:00:00.000Z" }));
    return session.session_token;
  }, spaceId);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/login$`));
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));
  const refreshedToken = await page.evaluate((id) => {
    const session = JSON.parse(localStorage.getItem(`naelao_product_session:${id}`) ?? "null") as { session_token: string } | null;
    return session?.session_token;
  }, spaceId);
  expect(refreshedToken).toBeTruthy();
  expect(refreshedToken).not.toBe(originalToken);

  const logout = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/logout`, {
    headers: { authorization: `Bearer ${refreshedToken}` },
  });
  expect(logout.status()).toBe(204);
  await page.evaluate((id) => localStorage.removeItem(`naelao_product_session:${id}`), spaceId);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/login$`));
  await expect(page.getByText("Sign in to continue")).toBeVisible();

  // J1.2 exercises the real pre-auth rate limiter. Inject its 429 here so J1.3 verifies
  // the Shell presents the protected-account response without depending on a shared bucket.
  await page.route(`**/v1/spaces/${spaceId}/end-users/login`, (route) => route.fulfill({
    status: 429,
    contentType: "application/json",
    body: JSON.stringify({ error_code: "rate_limited", message: "Too many requests" }),
  }));
  await page.getByRole("textbox", { name: "Email" }).fill(`j1-3-rate-limited-${testInfo.project.name}@example.test`);
  await page.getByRole("textbox", { name: "Password" }).fill("incorrect-browser-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Too many requests")).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
});

test("J2.1: create the first Space and show provisioning status", async ({ page }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `first-space-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "First Space Test User" },
  });
  expect(signup.status()).toBe(201);
  const { end_user_id: userId } = await signup.json() as { end_user_id: string };
  const verificationEmail = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(userId)}`,
  );
  expect(verificationEmail.ok()).toBeTruthy();
  const verification = await verificationEmail.json() as { token: string };
  const verified = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/verify-email`, { data: { token: verification.token } });
  expect(verified.status()).toBe(200);

  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));
  await page.getByRole("button", { name: "New Space" }).click();
  const name = `QA First Space ${testInfo.project.name}`;
  await page.getByPlaceholder("What is this Space for?").fill(name);
  const browserMembershipResponses: Array<{ status: number; spaceIds: string[] }> = [];
  const browserMembershipFailures: string[] = [];
  const browserRoutes: string[] = [];
  await page.addInitScript(() => {
    const key = "__qa_j21_route_events";
    const record = (route: string) => {
      try {
        const current = JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[];
        current.push(route);
        sessionStorage.setItem(key, JSON.stringify(current.slice(-12)));
      } catch { /* diagnostic only */ }
    };
    const originalPushState = history.pushState.bind(history);
    const originalReplaceState = history.replaceState.bind(history);
    history.pushState = ((...args: Parameters<History["pushState"]>) => {
      const result = originalPushState(...args);
      record(new URL(String(args[2] ?? location.href), location.href).pathname.replace(/\/p\/[^/]+/, "/p/:slug"));
      return result;
    }) as History["pushState"];
    history.replaceState = ((...args: Parameters<History["replaceState"]>) => {
      const result = originalReplaceState(...args);
      record(new URL(String(args[2] ?? location.href), location.href).pathname.replace(/\/p\/[^/]+/, "/p/:slug"));
      return result;
    }) as History["replaceState"];
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith(`/v1/spaces/${spaceId}/my-spaces`)) browserMembershipFailures.push(request.failure()?.errorText ?? "request failed");
  });
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (response.request().method() !== "GET" || !url.pathname.endsWith(`/v1/spaces/${spaceId}/my-spaces`)) return;
    const body = await response.json().catch(() => null) as { data?: Array<{ id: string }> } | null;
    browserMembershipResponses.push({ status: response.status(), spaceIds: body?.data?.map((space) => space.id) ?? [] });
  });
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    try { browserRoutes.push(new URL(frame.url()).pathname.replace(/\/p\/[^/]+/, "/p/:slug")); } catch { /* ignore non-URL frames */ }
  });
  const createResponsePromise = page.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBe(201);
  const created = await createResponse.json() as { id: string; status: "active" | "provisioning" };
  if (created.status === "active") {
    const session = await page.evaluate((id) => {
      const value = localStorage.getItem(`naelao_product_session:${id}`);
      return value ? JSON.parse(value) as { session_token: string; end_user_id: string } : null;
    }, spaceId);
    expect(session?.session_token).toBeTruthy();
    const spacesResponse = await page.request.get(`http://127.0.0.1:8787/v1/spaces/${spaceId}/my-spaces`, {
      headers: { authorization: `Bearer ${session!.session_token}`, "x-naelao-end-user-id": session!.end_user_id },
    });
    expect(spacesResponse.status(), `my-spaces response for newly created ${created.id}`).toBe(200);
    const spacesBody = await spacesResponse.json() as { data: Array<{ id: string }> };
    expect(spacesBody.data.some((space) => space.id === created.id), `my-spaces ids: ${spacesBody.data.map((space) => space.id).join(",")}`).toBeTruthy();
    try {
      await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`), { timeout: 15_000 });
    } catch (error) {
      const historyRoutes = await page.evaluate(() => JSON.parse(sessionStorage.getItem("__qa_j21_route_events") ?? "[]") as string[]).catch(() => [] as string[]);
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nJ2.1 diagnostics: ${JSON.stringify({ browserMembershipResponses, browserMembershipFailures, browserRoutes, historyRoutes })}`);
    }
    await expect(page.locator(".space-name")).toContainText(name);
    await expect(page.locator(".home-view h1")).toHaveCSS("opacity", "1");
    await expectNoSeriousAccessibilityViolations(page);
  } else {
    expect(created.status).toBe("provisioning");
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));
    const createdSpaceLink = page.locator(`a[href="/p/${productSlug}/spaces/${created.id}"]`);
    await expect(createdSpaceLink).toContainText(name);
    await expect(createdSpaceLink).toContainText("provisioning");
  }
});
