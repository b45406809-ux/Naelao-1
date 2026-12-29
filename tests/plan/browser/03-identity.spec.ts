import { expect, test } from "@playwright/test";

type QaFixture = { spaceId: string; productSlug: string };
type VerificationMail = {
  accepted_count: number;
  provider_accepted: boolean;
  status: string;
  provider_receipt_id: string;
  token: string;
  verify_url: string | null;
};

async function getQaFixture(page: import("@playwright/test").Page): Promise<QaFixture> {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<QaFixture>;
}

async function getVerificationMail(
  page: import("@playwright/test").Page,
  spaceId: string,
  endUserId: string,
): Promise<VerificationMail> {
  const response = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(spaceId)}&endUserId=${encodeURIComponent(endUserId)}`,
  );
  expect(response.ok()).toBeTruthy();
  const mail = await response.json() as VerificationMail;
  expect(mail).toMatchObject({ provider_accepted: true, status: "accepted" });
  expect(mail.provider_receipt_id).toMatch(/^qa-mail-/);
  return mail;
}

async function expectAcceptedCount(
  page: import("@playwright/test").Page,
  spaceId: string,
  endUserId: string,
  count: number,
) {
  await expect.poll(async () => (await getVerificationMail(page, spaceId, endUserId)).accepted_count).toBe(count);
}

async function createAccount(
  page: import("@playwright/test").Page,
  spaceId: string,
  prefix: string,
): Promise<{ endUserId: string; email: string; mail: VerificationMail }> {
  const email = `${prefix}-${crypto.randomUUID()}@example.test`;
  const response = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/signup`, {
    data: { email, password: "browser-test-password" },
  });
  expect(response.status()).toBe(201);
  const account = await response.json() as { end_user_id: string };
  return {
    endUserId: account.end_user_id,
    email,
    mail: await getVerificationMail(page, spaceId, account.end_user_id),
  };
}

async function resend(page: import("@playwright/test").Page, spaceId: string, email: string, clientKey: string) {
  return page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/resend-verification`, {
    data: { email },
    headers: { "x-naelao-test-client": clientKey },
  });
}

test("J1.2: resend accepted, rate-limited, and neutral after verification", async ({ page }, testInfo) => {
  const rateLimitClientKey = crypto.randomUUID();
  await page.route("http://127.0.0.1:8787/**", (route) => route.continue({
    headers: { ...route.request().headers(), "x-naelao-test-client": rateLimitClientKey },
  }));
  const { productSlug, spaceId } = await getQaFixture(page);

  // Exercise the actual unverified-user UI. Opening Verify now auto-resends once for the
  // authenticated signup; the explicit Resend action must create one more accepted email.
  const unverifiedEmail = `j1-2-unverified-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  await page.goto(`/p/${productSlug}/signup`, { waitUntil: "domcontentloaded" });
  const createAccountButton = page.getByRole("button", { name: "Create account" });
  // The signup form is server rendered before its submit handler hydrates. Wait for the
  // Product session check to finish so Playwright cannot trigger native GET form submission.
  await expect(createAccountButton).toBeEnabled();
  await page.getByRole("textbox", { name: "Name (optional)" }).fill("J1.2 Unverified User");
  await page.getByRole("textbox", { name: "Email" }).fill(unverifiedEmail);
  await page.getByRole("textbox", { name: "Password" }).fill("browser-test-password");
  const signupResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/end-users/signup"),
  );
  await createAccountButton.click();
  const signupResponse = await signupResponsePromise;
  expect(signupResponse.status()).toBe(201);
  const signup = await signupResponse.json() as { end_user_id: string };
  await expect(page.getByText("Confirm your email so you never lose this account.")).toBeVisible();
  const initialMail = await getVerificationMail(page, spaceId, signup.end_user_id);
  expect(initialMail.accepted_count).toBe(1);

  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/verify-email$`));
  await expect(page.getByText("If that account exists and isn't yet verified, a new link is on its way.")).toBeVisible();
  await expectAcceptedCount(page, spaceId, signup.end_user_id, 2);

  const explicitResendPromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/end-users/resend-verification"),
  );
  await page.getByRole("button", { name: "Resend verification email" }).click();
  const explicitResend = await explicitResendPromise;
  expect(explicitResend.status()).toBe(200);
  await expect(page.getByText("If that account exists and isn't yet verified, a new link is on its way.")).toBeVisible();
  await expectAcceptedCount(page, spaceId, signup.end_user_id, 3);

  // A second, separate account is verified before asking for another email. The endpoint must
  // preserve its non-enumerating 200 response while leaving the accepted-email count unchanged.
  const verified = await createAccount(page, spaceId, "j1-2-verified");
  const verifyResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${spaceId}/end-users/verify-email`, {
    data: { token: verified.mail.token },
  });
  expect(verifyResponse.status()).toBe(200);
  const verifiedResend = await resend(page, spaceId, verified.email, rateLimitClientKey);
  expect(verifiedResend.status()).toBe(200);
  expect(await verifiedResend.json()).toEqual({
    ok: true,
    message: "If that account exists and isn't yet verified, a new verification link has been sent.",
  });
  expect((await getVerificationMail(page, spaceId, verified.endUserId)).accepted_count).toBe(1);

  // A third account keeps the rate-limit checks independent of the first user's verification
  // state. The test bridge stamps one deterministic local IP. The configured limit is 5/min,
  // but RateLimitDO's token bucket has a 2x initial burst (10); therefore the 11th same-IP
  // resend is the first denied request when run as a quick burst, not the 6th.
  const exhausted = await createAccount(page, spaceId, "j1-2-rate-limit");
  for (let index = 0; index < 7; index += 1) {
    const allowed = await resend(page, spaceId, exhausted.email, rateLimitClientKey);
    expect(allowed.status(), `same-IP resend ${index + 4} should fit in the 10-token burst`).toBe(200);
  }
  const limited = await resend(page, spaceId, exhausted.email, rateLimitClientKey);
  expect(limited.status()).toBe(429);
  expect(await limited.json()).toMatchObject({ error_code: "rate_limited", message: "Too many requests" });
  const rateLimitMail = await getVerificationMail(page, spaceId, exhausted.endUserId);
  expect(rateLimitMail.accepted_count).toBe(8);
});
