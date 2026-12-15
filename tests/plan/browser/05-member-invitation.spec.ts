import { expect, test } from "@playwright/test";

type QaFixture = { spaceId: string; memberSpaceId: string; productSlug: string };
type VerificationMail = { provider_accepted: boolean; status: string; token: string };

async function getQaFixture(page: import("@playwright/test").Page): Promise<QaFixture> {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<QaFixture>;
}

async function createVerifiedAccount(page: import("@playwright/test").Page, spaceId: string, email: string) {
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password: "browser-test-password", display_name: "Invitation Journey" },
  });
  expect(signup.status()).toBe(201);
  const account = await signup.json() as { end_user_id: string };
  const mailResponse = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(account.end_user_id)}`,
  );
  expect(mailResponse.ok()).toBeTruthy();
  const mail = await mailResponse.json() as VerificationMail;
  expect(mail).toMatchObject({ provider_accepted: true, status: "accepted" });
  const verified = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/verify-email`, { data: { token: mail.token } });
  expect(verified.status()).toBe(200);
  return account;
}

async function signIn(page: import("@playwright/test").Page, productSlug: string, email: string, expectedRoute: "new" | "spaces") {
  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill("browser-test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // The login may first route through the Space picker before restoring an active Space.
  // Wait for the expected settled destination, not network idle during that redirect.
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/${expectedRoute === "new" ? "new" : "discover\\?tab=spaces"}$`));
  if (expectedRoute === "new") await expect(page.locator(".home-view h1")).toBeVisible();
  else await expect(page.getByRole("button", { name: "New Space" })).toBeVisible();
}

test("J1.5: email invitation is accepted on mobile with the invited Space role", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-"), "J1.5 acceptance is exercised on mobile browsers");
  const { spaceId, memberSpaceId, productSlug } = await getQaFixture(page);
  const suffix = `${testInfo.project.name}-${crypto.randomUUID()}`;
  const ownerEmail = `j1-5-owner-${suffix}@example.test`;
  const recipientEmail = `j1-5-recipient-${suffix}@example.test`;
  const owner = await createVerifiedAccount(page, spaceId, ownerEmail);
  const recipient = await createVerifiedAccount(page, spaceId, recipientEmail);

  const membership = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-product-membership", {
    data: { spaceId: memberSpaceId, endUserId: owner.end_user_id },
  });
  const membershipResult = await membership.json();
  expect(membershipResult).toMatchObject({ seeded: true });

  await page.addInitScript(({ productSpaceId, activeSpaceId }) => {
    sessionStorage.setItem(`naelao:active-space:${productSpaceId}`, JSON.stringify({ id: activeSpaceId, name: "QA invitation Space" }));
  }, { productSpaceId: spaceId, activeSpaceId: memberSpaceId });
  await signIn(page, productSlug, ownerEmail, "new");
  await page.goto(`/p/${productSlug}/settings`, { waitUntil: "domcontentloaded" });
  await page.getByText("Members", { exact: true }).click();
  await expect(page.getByLabel("Member email")).toBeVisible();
  await page.getByLabel("Member email").fill(recipientEmail);
  await page.getByLabel("Space role").selectOption("viewer");
  await page.getByRole("button", { name: "Send invitation email" }).click();
  await expect(page.getByText("Invitation email accepted for delivery.")).toBeVisible();

  const inviteStatus = page.locator("[role=status]").filter({ hasText: "Invitation email accepted" });
  const invitationId = await inviteStatus.locator("code").textContent();
  expect(invitationId).toMatch(/^[0-9a-f-]{36}$/i);
  const mailResponse = await page.request.get(`http://127.0.0.1:8787/__test/browser/space-invitation-email?spaceId=${encodeURIComponent(memberSpaceId)}&invitationId=${encodeURIComponent(invitationId!)}`);
  expect(mailResponse.ok()).toBeTruthy();
  const mail = await mailResponse.json() as { provider_accepted: boolean; status: string; provider_receipt_id: string; subject: string; body: string };
  expect(mail).toMatchObject({ provider_accepted: true, status: "accepted" });
  expect(mail.subject).toMatch(/^Invitation to join QA browser /);
  expect(mail.provider_receipt_id).toMatch(/^qa-invite-mail-/);
  const invitationUrl = mail.body.match(/http:\/\/127\.0\.0\.1:3100\/p\/[^\s]+\/accept-invitation#[^\s]+/)?.[0];
  expect(invitationUrl).toBeTruthy();

  const ownerToken = await page.evaluate((id) => {
    const session = JSON.parse(localStorage.getItem(`naelao_product_session:${id}`) ?? "null") as { session_token?: string } | null;
    return session?.session_token ?? null;
  }, spaceId);
  expect(ownerToken).toBeTruthy();
  const logout = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/logout`, {
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  expect(logout.status()).toBe(204);
  await page.evaluate((id) => localStorage.removeItem(`naelao_product_session:${id}`), spaceId);

  await signIn(page, productSlug, recipientEmail, "spaces");
  // Open the emailed URL in a separate tab after sign-in; keep its fragment token separate
  // from any still-settling route transition in the sign-in tab.
  const invitationPage = await page.context().newPage();
  await invitationPage.goto(invitationUrl!, { waitUntil: "domcontentloaded" });
  await invitationPage.waitForLoadState("networkidle");
  await expect(invitationPage.getByRole("heading", { name: /Join QA browser/ })).toBeVisible();
  await expect(invitationPage).toHaveURL(new RegExp(`/p/${productSlug}/accept-invitation$`));
  await invitationPage.getByRole("button", { name: "Accept Space invitation" }).click();
  await expect(invitationPage.getByText("Your Space membership role is viewer.")).toBeVisible();
  await expect(invitationPage.getByText("Additional resource grants applied: no.")).toBeVisible();
  await invitationPage.close();
});
