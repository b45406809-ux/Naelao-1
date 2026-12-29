import { expect, test } from "@playwright/test";
import { expectFirstSpacePage, fillLogin, showCanvas } from "../support/browser-ui";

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
  await fillLogin(page, email, "browser-test-password");
  // Someone with a Space starts in it; someone without one is asked to make the first.
  if (expectedRoute === "new") {
    // On a phone that is the list of bots, which has the whole screen.
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}$`));
    await expect(page.getByRole("navigation", { name: "Naelao" })).toBeVisible();
  } else await expectFirstSpacePage(page, productSlug);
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
  await page.goto(`/p/${productSlug}/members`, { waitUntil: "domcontentloaded" });
  await showCanvas(page);
  const members = page.getByRole("region", { name: "Members", exact: true });
  await members.getByRole("textbox", { name: "Email" }).fill(recipientEmail);
  await members.getByRole("group", { name: "Role" }).getByRole("button", { name: "Viewer" }).click();
  const invitedResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${memberSpaceId}/member-invitations`));
  await members.getByRole("button", { name: "Send invite" }).click();
  const invited = await (await invitedResponse).json() as { id: string; role: string; grants_applied: boolean };
  expect(invited).toMatchObject({ role: "viewer", grants_applied: false });
  await expect(page.getByText(/^(Invite sent|The invite is on its way)$/)).toBeVisible();
  await expect(members.getByText("Invited as viewer")).toBeVisible();

  const invitationId = invited.id;
  expect(invitationId).toMatch(/^[0-9a-f-]{36}$/i);
  const mailResponse = await page.request.get(`http://127.0.0.1:8787/__test/browser/space-invitation-email?spaceId=${encodeURIComponent(memberSpaceId)}&invitationId=${encodeURIComponent(invitationId)}`);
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
  await expect(invitationPage.getByRole("heading", { name: "Join your team's Space" })).toBeVisible();
  await expect(invitationPage).toHaveURL(new RegExp(`/p/${productSlug}/accept-invitation$`));
  await invitationPage.getByRole("button", { name: "Accept Space invitation" }).click();
  await expect(invitationPage.getByText("You joined as viewer. You can look, not change things.")).toBeVisible();
  await expect(invitationPage.getByText(/^The invite opens nothing else to you\./)).toBeVisible();
  await invitationPage.close();
});
