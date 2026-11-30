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
