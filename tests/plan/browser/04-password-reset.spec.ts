import { expect, test } from "@playwright/test";

type QaFixture = { spaceId: string; productSlug: string };
type ResetMail = { provider_accepted: boolean; status: string; provider_receipt_id: string; token: string; reset_url: string | null };

async function getQaFixture(page: import("@playwright/test").Page): Promise<QaFixture> {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<QaFixture>;
}

async function createVerifiedAccount(page: import("@playwright/test").Page, spaceId: string, email: string) {
  const signup = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/signup`, {
    data: { email, password: "old-browser-password" },
  });
  expect(signup.status()).toBe(201);
  const account = await signup.json() as { end_user_id: string };
  const verificationResponse = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(account.end_user_id)}`,
  );
  expect(verificationResponse.ok()).toBeTruthy();
  const verification = await verificationResponse.json() as { token: string };
  const verified = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/verify-email`, { data: { token: verification.token } });
  expect(verified.status()).toBe(200);
  return account;
}

async function getResetMail(page: import("@playwright/test").Page, spaceId: string, endUserId: string): Promise<ResetMail> {
  const response = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/password-reset-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(endUserId)}`,
  );
  expect(response.ok()).toBeTruthy();
  const mail = await response.json() as ResetMail;
  expect(mail).toMatchObject({ provider_accepted: true, status: "accepted" });
  expect(mail.provider_receipt_id).toMatch(/^qa-mail-/);
  return mail;
}

async function requestResetFromShell(page: import("@playwright/test").Page, productSlug: string, email: string) {
  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await page.waitForURL(new RegExp(`/p/${productSlug}/forgot-password$`), { waitUntil: "networkidle" });
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  // The answer is the same whether or not the address has an account.
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`If ${email} has an account, the link is there now. It works for one hour.`);
}

test("J1.4: Product and Builder password reset links work once and reject expired links", async ({ page }, testInfo) => {
  const { productSlug, spaceId } = await getQaFixture(page);
  const email = `j1-4-reset-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const account = await createVerifiedAccount(page, spaceId, email);

  await requestResetFromShell(page, productSlug, email);
  const mail = await getResetMail(page, spaceId, account.end_user_id);
  expect(mail.reset_url).toContain(`/p/${productSlug}/reset-password#token=`);

  await page.waitForURL(new RegExp(`/p/${productSlug}/forgot-password$`), { waitUntil: "networkidle" });
  // Open the emailed URL in a separate tab after the request tab has settled. This keeps its
  // one-time-token route separate from pending auth-route transitions in the request flow.
  const resetPage = await page.context().newPage();
  await resetPage.goto(mail.reset_url!, { waitUntil: "domcontentloaded" });
  await resetPage.waitForLoadState("networkidle");
  await expect(resetPage.getByRole("textbox", { name: "Code from your email" })).toHaveCount(0);
  await resetPage.getByRole("textbox", { name: "New password" }).fill("new-browser-password");
  const resetResponsePromise = resetPage.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${spaceId}/end-users/reset-password`));
  await resetPage.getByRole("button", { name: "Save password" }).click();
  const resetResponse = await resetResponsePromise;
  expect(resetResponse.status()).toBe(200);
  await expect(resetPage.getByRole("heading", { name: "Password changed" })).toBeVisible();
  const reused = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/reset-password`, {
    data: { token: mail.token, new_password: "another-browser-password" },
  });
  expect(reused.status()).toBe(400);
  await resetPage.goto(mail.reset_url!, { waitUntil: "domcontentloaded" });
  await resetPage.waitForLoadState("networkidle");
  await expect(resetPage.getByRole("textbox", { name: "Code from your email" })).toHaveCount(0);
  await resetPage.getByRole("textbox", { name: "New password" }).fill("another-browser-password");
  const reusedUiResponsePromise = resetPage.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${spaceId}/end-users/reset-password`));
  await resetPage.getByRole("button", { name: "Save password" }).click();
  const reusedUiResponse = await reusedUiResponsePromise;
  expect(reusedUiResponse.status()).toBe(400);
  await expect(resetPage.locator(".n-note[role='alert']")).toContainText("This reset link is invalid or has expired");
  await expect(resetPage.getByRole("textbox", { name: "New password" })).toHaveCount(1);
  await resetPage.close();
  const login = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/login`, {
    data: { email, password: "new-browser-password" },
  });
  expect(login.status()).toBe(200);

  const expiredEmail = `j1-4-expired-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const expiredAccount = await createVerifiedAccount(page, spaceId, expiredEmail);
  await requestResetFromShell(page, productSlug, expiredEmail);
  const expiredMail = await getResetMail(page, spaceId, expiredAccount.end_user_id);
  const expire = await page.request.post("http://127.0.0.1:8787/__test/browser/expire-password-reset", {
    data: { spaceId, endUserId: expiredAccount.end_user_id },
  });
  expect(await expire.json()).toEqual({ expired: true });
  const expiredResetPage = await page.context().newPage();
  await expiredResetPage.goto(expiredMail.reset_url!, { waitUntil: "domcontentloaded" });
  await expiredResetPage.waitForLoadState("networkidle");
  await expect(expiredResetPage.getByRole("textbox", { name: "Code from your email" })).toHaveCount(0);
  await expiredResetPage.getByRole("textbox", { name: "New password" }).fill("another-browser-password");
  const expiredUiResponsePromise = expiredResetPage.waitForResponse(response =>
    response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${spaceId}/end-users/reset-password`));
  await expiredResetPage.getByRole("button", { name: "Save password" }).click();
  const expiredUiResponse = await expiredUiResponsePromise;
  expect(expiredUiResponse.status()).toBe(400);
  await expect(expiredResetPage.getByText("This reset link is invalid or has expired")).toBeVisible();
  await expiredResetPage.close();

  // The Builder UI now talks to the real local Auth Worker, D1 token store, and outbox dispatcher.
  const builderEmail = `j1-4-builder-${crypto.randomUUID()}@example.test`;
  const builderPassword = "builder-old-password";
  const registered = await page.request.post("http://127.0.0.1:8787/v1/auth/register", {
    data: { email: builderEmail, password: builderPassword },
  });
  // Builder registration answers a neutral 202 for new and existing addresses alike (15fcf8aa7).
  expect(registered.status()).toBe(202);
  await page.goto("http://127.0.0.1:3000/login", { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle");
  // The dev server can reload the page while it first compiles the next one, which drops the click.
  await expect(async () => {
    if (!page.url().endsWith("/reset-password")) await page.getByRole("link", { name: "Forgot password?" }).click({ timeout: 5_000 });
    await page.waitForURL("http://127.0.0.1:3000/reset-password", { waitUntil: "domcontentloaded", timeout: 10_000 });
  }).toPass({ timeout: 45_000 });
  // Wait for the dashboard's client handlers to hydrate before filling this controlled React
  // form. Interacting at DOMContentLoaded alone can leave the DOM value out of React state, so
  // the submit sends an empty email and the non-enumerating API quite correctly returns 200.
  await page.waitForLoadState("networkidle");
  await expect(page.getByPlaceholder("you@example.com")).toBeVisible();
  await page.getByPlaceholder("you@example.com").fill(builderEmail);
  const builderRequestErrors: string[] = [];
  const builderRequestStarts: string[] = [];
  page.on("pageerror", (error) => builderRequestErrors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("/v1/auth/request-password-reset")) {
      builderRequestStarts.push(request.method());
    }
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes("/v1/auth/request-password-reset")) {
      builderRequestErrors.push(`${request.method()} ${new URL(request.url()).pathname}: ${request.failure()?.errorText ?? "request failed"}`);
    }
  });
  const builderRequestResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/v1/auth/request-password-reset"), { timeout: 15_000 });
  await page.getByRole("button", { name: "Send reset link" }).click();
  const builderRequestResponse = await builderRequestResponsePromise.catch((error) => {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nJ1.4 Builder request diagnostics: ${JSON.stringify({ builderRequestStarts, builderRequestErrors })}`);
  });
  const builderRequestBody = await builderRequestResponse.json().catch(() => null);
  console.log("J1.4 Builder reset request", JSON.stringify({
    status: builderRequestResponse.status(),
    body: builderRequestBody,
    browserErrors: builderRequestErrors,
  }));
  expect(builderRequestResponse.status()).toBe(200);
  await expect(page.getByText("If an account with that email exists, a reset link has been sent.")).toBeVisible();

  const builderEmailResponse = await page.request.get(`http://127.0.0.1:8787/__test/browser/builder-reset-email?email=${encodeURIComponent(builderEmail)}`);
  const builderEmailBody = await builderEmailResponse.json().catch(() => null);
  expect(builderEmailResponse.ok(), `Builder reset email fixture status ${builderEmailResponse.status()}: ${JSON.stringify(builderEmailBody)}`).toBeTruthy();
  const builderMail = builderEmailBody as { provider_accepted: boolean; status: string; provider_receipt_id: string; body: string };
  expect(builderMail).toMatchObject({ provider_accepted: true, status: "accepted" });
  expect(builderMail.provider_receipt_id).toMatch(/^qa-auth-mail-/);
  const builderResetUrl = builderMail.body.match(/http:\/\/127\.0\.0\.1:3000\/reset-password#token=[^\s]+/)?.[0];
  expect(builderResetUrl).toBeTruthy();
  const builderResetPage = await page.context().newPage();
  await builderResetPage.goto(builderResetUrl!, { waitUntil: "domcontentloaded" });
  await builderResetPage.waitForLoadState("networkidle");
  await expect(builderResetPage.getByLabel("New password")).toHaveCount(1);
  await builderResetPage.getByLabel("New password").fill("builder-new-password");
  await builderResetPage.getByRole("button", { name: "Reset password" }).click();
  await expect(builderResetPage.getByText("Your password has been updated.")).toBeVisible();
  await builderResetPage.close();

  // A real replay opens the consumed email link in a fresh page. Reusing the successful
  // reset page keeps its `resetDone` React state mounted and hides the form, which made
  // this test fail before it could verify server-side single-use enforcement.
  const builderReplayPage = await page.context().newPage();
  await builderReplayPage.goto(builderResetUrl!, { waitUntil: "domcontentloaded" });
  await builderReplayPage.waitForLoadState("networkidle");
  await builderReplayPage.getByLabel("New password").fill("builder-another-password");
  await builderReplayPage.getByRole("button", { name: "Reset password" }).click();
  await expect(builderReplayPage.locator("p[role='alert']")).toContainText("This reset link is invalid or has expired");
  await builderReplayPage.close();

  const builderLogin = await page.request.post("http://127.0.0.1:8787/v1/auth/login", {
    data: { email: builderEmail, password: "builder-new-password" },
  });
  expect(builderLogin.status()).toBe(200);

  const expiredBuilderEmail = `j1-4-builder-expired-${crypto.randomUUID()}@example.test`;
  const expiredBuilderSignup = await page.request.post("http://127.0.0.1:8787/v1/auth/register", {
    data: { email: expiredBuilderEmail, password: builderPassword },
  });
  expect(expiredBuilderSignup.status()).toBe(202);
  const expiredBuilderResetRequest = await page.request.post("http://127.0.0.1:8787/v1/auth/request-password-reset", {
    data: { email: expiredBuilderEmail },
  });
  expect(expiredBuilderResetRequest.status()).toBe(200);
  const expiredMailResponse = await page.request.get(`http://127.0.0.1:8787/__test/browser/builder-reset-email?email=${encodeURIComponent(expiredBuilderEmail)}`);
  expect(expiredMailResponse.ok()).toBeTruthy();
  const builderExpiredMail = await expiredMailResponse.json() as { body: string; status: string };
  expect(builderExpiredMail.status).toBe("accepted");
  const expiredBuilderResetUrl = builderExpiredMail.body.match(/http:\/\/127\.0\.0\.1:3000\/reset-password#token=[^\s]+/)?.[0];
  expect(expiredBuilderResetUrl).toBeTruthy();
  const expireBuilder = await page.request.post("http://127.0.0.1:8787/__test/browser/expire-builder-reset", {
    data: { email: expiredBuilderEmail },
  });
  expect(await expireBuilder.json()).toEqual({ expired: true });
  await page.goto("http://127.0.0.1:3000/login", { waitUntil: "domcontentloaded" });
  await page.goto(expiredBuilderResetUrl!, { waitUntil: "domcontentloaded" });
  await page.getByLabel("New password").fill("builder-another-password");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.locator("p[role='alert']")).toContainText("This reset link is invalid or has expired");
});
