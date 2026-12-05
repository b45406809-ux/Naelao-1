import { expect, test } from "@playwright/test";

test("J3.5: reject more than six pending chat attachments without uploading or starting a run", async ({ page }, testInfo) => {
  const fixtureResponse = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(fixtureResponse.ok()).toBeTruthy();
  const { spaceId, productSlug } = await fixtureResponse.json() as { spaceId: string; productSlug: string };
  const email = `j3-5-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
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
  await page.addInitScript(({ id, credentials }) => {
    localStorage.setItem(`naelao_product_session:${id}`, JSON.stringify(credentials));
  }, { id: spaceId, credentials: session });

  await page.goto(`/p/${productSlug}/spaces`, { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/spaces$`));
  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill(`J3 Conversation ${testInfo.project.name}`);
  const createSpaceResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space" }).click();
  const createSpaceResponse = await createSpaceResponsePromise;
  expect(createSpaceResponse.status()).toBe(201);
  const userSpace = await createSpaceResponse.json() as { id: string };
  await page.waitForURL(new RegExp(`/p/${productSlug}/new$`));

  const sessionHeaders = {
    authorization: `Bearer ${session.session_token}`,
    "x-naelao-end-user-id": session.end_user_id,
  };
  const projectResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${userSpace.id}/projects`, {
    headers: sessionHeaders,
    data: { name: `J3 Project ${testInfo.project.name}`, kind: "DualPane" },
  });
  expect(projectResponse.status()).toBe(201);
  const project = await projectResponse.json() as { id: string };
  const threadResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${userSpace.id}/threads`, {
    headers: sessionHeaders,
    data: { project_id: project.id, title: "Attachment validation" },
  });
  expect(threadResponse.status()).toBe(201);
  const thread = await threadResponse.json() as { id: string };

  const modelRequests: string[] = [];
  const uploadRequests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/sessions\/[^/]+\/agent\/(run|mention-run)$/.test(pathname)) modelRequests.push(request.url());
    if (/\/sessions\/[^/]+\/uploads(?:\/|$)/.test(pathname)) uploadRequests.push(request.url());
  });
  await page.goto(`/p/${productSlug}/projects/${project.id}/threads/${thread.id}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Message", exact: true })).toBeVisible();
  await page.getByTitle("Uploads").click();
  await page.getByRole("button", { name: "Choose files" }).waitFor();
  await page.locator('input[type="file"]').setInputFiles(Array.from({ length: 7 }, (_, index) => ({
    name: `attachment-${index + 1}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from(`fixture ${index + 1}`),
  })));

  await expect(page.getByText("Attach at most 6 files to one message.", { exact: true })).toBeVisible();
  await expect(page.locator(".pending-upload-chip")).toHaveCount(0);
  expect(uploadRequests).toEqual([]);
  expect(modelRequests).toEqual([]);
});
