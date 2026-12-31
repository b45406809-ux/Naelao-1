import { expect, test } from "@playwright/test";
import { createSpaceFromPage, expectFirstSpacePage, fillLogin, hireBot, nameNewSpace, openSidebar, openSpaceName, showCanvas, switchSpace } from "../support/browser-ui";

async function getQaFixture(page: import("@playwright/test").Page) {
  const response = await page.request.get("http://127.0.0.1:8787/__test/browser/qa-fixture");
  expect(response.ok()).toBeTruthy();
  return response.json() as Promise<{ spaceId: string; productSlug: string; tenantId: string; userId: string }>;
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
    await fillLogin(page, email, password);
    await expectFirstSpacePage(page, productSlug);

    const createFailedSpace = async (name: string) => {
      await page.goto(`/p/${productSlug}/spaces`, { waitUntil: "domcontentloaded" });
      await showCanvas(page);
      const created = await createSpaceFromPage(page, productSpaceId, name);
      expect(created.status).toBe("provisioning");
      return created.id;
    };

    const retrySpaceId = await createFailedSpace(`QA J2.2 Retry ${testInfo.project.name}`);
    await page.goto(`/p/${productSlug}/spaces/${retrySpaceId}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^Setting it up went wrong/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

    const retryResponse = page.waitForResponse(response =>
      response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${retrySpaceId}/provisioning/retry`));
    await page.getByRole("button", { name: "Try again" }).click();
    expect((await retryResponse).status()).toBe(202);
    // The page looks again by itself and opens the Space once it is ready.
    await expect(openSpaceName(page)).toHaveText(`QA J2.2 Retry ${testInfo.project.name}`, { timeout: 45_000 });
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);

    const messagesResponse = await page.request.get(`http://127.0.0.1:8787/__test/browser/qa-provisioning-messages?spaceId=${encodeURIComponent(retrySpaceId)}`);
    expect(messagesResponse.ok()).toBeTruthy();
    const replay = await messagesResponse.json() as { messages: unknown[]; savedIntent: unknown };
    expect(replay.messages).toHaveLength(2);
    // The queue adds a trace id to each message (D19.8.4); the saved intent is the rest.
    for (const message of replay.messages as Array<Record<string, unknown>>) {
      const { trace_id: _trace, ...intent } = message;
      expect(intent).toEqual(replay.savedIntent);
    }

    const missingIntentSpaceId = await createFailedSpace(`QA J2.2 Missing ${testInfo.project.name}`);
    const removed = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-remove-provisioning-intent", { data: { spaceId: missingIntentSpaceId } });
    expect(await removed.json()).toEqual({ removed: true });
    await page.goto(`/p/${productSlug}/spaces/${missingIntentSpaceId}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^Setting it up went wrong/)).toBeVisible();
    const missingResponse = page.waitForResponse(response =>
      response.request().method() === "POST" && response.url().endsWith(`/v1/spaces/${missingIntentSpaceId}/provisioning/retry`));
    await page.getByRole("button", { name: "Try again" }).click();
    expect((await missingResponse).status()).toBe(409);
    await expect(page.getByRole("alert").filter({ hasText: "What you chose for this Space is no longer saved, so it can't be set up again. Contact support to get it back." })).toBeVisible();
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
  await fillLogin(page, email, password);
  await expectFirstSpacePage(page, productSlug);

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
  await page.route(`**/v1/spaces/${first.id}/projects**`, async route => {
    // apiFetch uses authorization and JSON headers, so cross-origin reads are preflighted.
    // Let OPTIONS complete; only delay the projects GET to reproduce the stale-response race.
    if (route.request().method() !== "GET") return route.continue();
    firstRequestStarted();
    await firstGate;
    const origin = route.request().headers().origin;
    await route.fulfill({
      json: { data: [{ id: `stale-${first.id}`, name: firstProject, status: "active" }], count: 1 },
      headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" } : {},
    });
  });
  await page.route(`**/v1/spaces/${second.id}/projects**`, route => {
    if (route.request().method() !== "GET") return route.continue();
    const origin = route.request().headers().origin;
    return route.fulfill({
      json: { data: [{ id: `current-${second.id}`, name: secondProject, status: "active" }], count: 1 },
      headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" } : {},
    });
  });

  await page.goto(`/p/${productSlug}/new`, { waitUntil: "domcontentloaded" });
  await switchSpace(page, firstName);
  await firstStarted;
  await switchSpace(page, secondName);
  // The bots of the open Space are listed in the sidebar.
  const bots = await openSidebar(page);
  await expect(bots.getByText(secondProject, { exact: true })).toBeVisible();
  releaseFirst();
  await page.waitForTimeout(500);
  await expect(page.getByText(firstProject, { exact: true })).toHaveCount(0);
  await expect(bots.getByText(secondProject, { exact: true })).toBeVisible();
  await expect(openSpaceName(page)).toHaveText(secondName);

  await page.reload();
  await expect(openSpaceName(page)).toHaveText(secondName);
  const remoteContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const remotePage = await remoteContext.newPage();
    await remotePage.goto(`/p/${productSlug}/bots`, { waitUntil: "domcontentloaded" });
    await expect(openSpaceName(remotePage)).toHaveText(secondName);
  } finally {
    await remoteContext.close();
  }
});

test("J2.4: template review keeps the plan model default and reports runtime/STT fallback decisions", async ({ page }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `j2-4-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Template Activation Test User" },
  });
  expect(signup.status()).toBe(201);
  const templateId = `qa-template-${crypto.randomUUID()}`;
  const listingId = `qa-listing-${crypto.randomUUID()}`;
  const targetSpaceId = `qa-target-${crypto.randomUUID()}`;
  const expectedUsageModel = "template-author-estimate";
  const requestBodies: Record<string, unknown>[] = [];
  let activationPayload: Record<string, unknown> | null = null;
  await page.route("**/v1/marketplace**", route => route.fulfill({ json: {
    data: [{ id: listingId, space_type_id: templateId, name: "QA J2.4 Template", description: "Local browser fixture",
      author_name: "Naelao QA", price_cents: 0, pricing_model: "freemium_tiered",
      requirements: { extensions: [], credentials: [], runtimes: [] },
      expectedUsage: { conversations_per_month: 10, interactions_per_conversation: 2, managed_model_id: expectedUsageModel } }],
    meta: { total: 1, page: 1, per_page: 100 },
  } }));
  await page.goto(`/p/${productSlug}/login`, { waitUntil: "domcontentloaded" });
  await fillLogin(page, email, password);
  await expectFirstSpacePage(page, productSlug);

  await page.route(`**/v1/spaces/${spaceId}/template-listings/${listingId}/fork`, route => route.fulfill({ status: 201, json: { space_type_id: templateId } }));
  await page.route(`**/v1/spaces/${spaceId}/spaces`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    return route.fulfill({ status: 201, json: { id: targetSpaceId, name: "QA J2.4 activation", status: "active", pending_blueprint_id: templateId } });
  });
  await page.route(`**/v1/spaces/${targetSpaceId}/blueprints/${templateId}/activation-preview`, route => route.fulfill({ json: {
    ready: true, blueprint_id: templateId, target_space_id: targetSpaceId,
    projects: [{ project_id: "assistant", project_name: "Assistant" }], business_roles: [],
    coordination_defaults: null, expected_usage_defaults: { conversations_per_month: 10, interactions_per_conversation: 2, managed_model_id: expectedUsageModel },
    coordination_policy_current: null, coordination_singleton_policy_current: null, setup_schema_version: null, setup_fields: [],
    assistant_channel_defaults: null, dependencies: [], extension_connections: [],
    extension_requirements: { knowledge: [], actions: [] }, runtime_requirements: [], setup_credentials: [], blockers: [],
    requires_human_activation: true, installs_or_grants_applied: false, subspace_roles: [], route_proposals: [], subspace_mapping_options: [],
    security: { publishable: true, blockers: [] }, evaluation: { passed: 50, total: 50, evidence: "state-delta", issued_at: "2026-12-04T00:00:00.000Z" },
    cost_estimate: { status: "unavailable", currency: "USD", as_of: "2026-12-04T00:00:00.000Z", known_one_time_costs: [],
      not_estimated: [], total_estimate_cents: null, managed_model_catalog_status: "unavailable", available_managed_models: [],
      managed_model_scenario: null, expected_monthly_usage: { basis: "template_author_assumption", conversations: 10,
        interactions_per_conversation: 2, projected_interactions: 20, estimated_cost_cents: null, model_id: expectedUsageModel, model_calls_per_interaction: 1 } },
  } }));
  await page.route(`**/v1/spaces/${targetSpaceId}/blueprints/${templateId}/setup-draft`, route => route.fulfill({ json: {
    exists: false, binding_matches: false, revision: 0, values: {},
  } }));
  await page.route(`**/v1/spaces/${targetSpaceId}/blueprints/${templateId}/activate`, async route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    requestBodies.push(body);
    activationPayload = {
      projectIds: ["qa-created-assistant"],
      runtimeProfiles: { decisions: [{ project_id: "assistant", image_profile: "qa-base", size_profile: "standard-2", status: "downgraded", reason: "plan_required", minimum_plan: "growth" }], applied: [] },
      stt: { decisions: [
        { scope: "space", project_id: null, requested: "deepgram/nova-3", applied: "openai/whisper-large-v3-turbo", status: "fallback", reason: "not_in_plan" },
        { scope: "project", project_id: "assistant", requested: "openai/whisper-large-v3-turbo", applied: "openai/whisper-large-v3-turbo", status: "applied", reason: null },
      ] },
    };
    return route.fulfill({ status: 200, json: activationPayload });
  });

  await nameNewSpace(page, "QA J2.4 activation");
  await page.getByRole("radiogroup", { name: "Start with" }).getByRole("radio", { name: "QA J2.4 Template" }).click();
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set up QA J2.4 activation" })).toBeVisible();
  await expect(page.getByText("You get Assistant.")).toBeVisible();
  await expect(page.getByText(/Not ready yet/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Set it up" })).toBeEnabled();
  await expect(page.getByText(/^Its maker expects about 10 conversations a month, with 2 messages each\..*Your plan and its model stay as they are\.$/)).toBeVisible();
  // Nothing is added before the person says so.
  expect(requestBodies).toHaveLength(0);
  const activateResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${targetSpaceId}/blueprints/${templateId}/activate`));
  await page.getByRole("button", { name: "Set it up" }).click();
  expect((await activateResponse).status()).toBe(200);
  const activation = activationPayload as {
    runtimeProfiles?: { decisions?: Array<Record<string, unknown>> };
    stt?: { decisions?: Array<Record<string, unknown>> };
  } | null;
  if (!activation) throw new Error("Activation mock did not capture its response payload.");
  expect(activation.runtimeProfiles?.decisions).toMatchObject([{ status: "downgraded", reason: "plan_required" }]);
  expect(activation.stt?.decisions).toMatchObject([
    { scope: "space", status: "fallback", reason: "not_in_plan", applied: "openai/whisper-large-v3-turbo" },
    { scope: "project", status: "applied", applied: "openai/whisper-large-v3-turbo" },
  ]);
  expect(requestBodies).toHaveLength(1);
  expect(requestBodies[0]).not.toHaveProperty("managed_model_id");
  // The template's model id is a planning estimate. It must not become the active plan model.
});

test("J2.5: creates a Project, confirms archive/cleanup, and reads the durable cleanup status", async ({ page }, testInfo) => {
  const { spaceId, productSlug } = await getQaFixture(page);
  const email = `j2-5-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Project Lifecycle Test User" },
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
  await fillLogin(page, email, password);
  await expectFirstSpacePage(page, productSlug);

  // Projects belong to a user Space, not the product root. Create one with the normal UI and
  // wait for its active workspace route before opening the Project list.
  const spaceName = `QA J2.5 ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  const createdSpace = await createSpaceFromPage(page, spaceId, spaceName);
  expect(createdSpace.status, "the local browser fixture must provide an active Space for Project acceptance").toBe("active");
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));
  await expect(openSpaceName(page)).toHaveText(spaceName);

  const projectName = `QA J2.5 ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  const createdProject = { id: await hireBot(page, productSlug, createdSpace.id, projectName) };

  // The local fixture presents the newly created Project as template-generated so the browser
  // can exercise the same guarded cleanup UI that is available to owners in the product.
  // The DELETE and cleanup-status requests below still go to the real local Workers and D1.
  const blueprintId = `qa-j2-5-${crypto.randomUUID()}`;
  await page.route(`**/v1/spaces/${createdSpace.id}/blueprints/installations`, route => route.fulfill({ json: { installations: [{
    blueprint_id: blueprintId,
    artifact_sha256: "a".repeat(64),
    listing_id: null,
    setup_schema_version: null,
    setup_revision: 0,
    required_extension_ids: [],
    project_ids: [createdProject.id],
    status: "installed",
    lifecycle_state: "active",
    detached_by: null,
    detached_at: null,
    lifecycle_events: [],
    error_code: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }] } }));

  await page.goto(`/p/${productSlug}/spaces`, { waitUntil: "domcontentloaded" });
  await showCanvas(page);
  const panel = page.getByRole("region", { name: "Spaces", exact: true });
  const openBotsMade = async () => {
    await panel.getByText("Templates used here", { exact: true }).click();
    await panel.getByText("1 bot it made", { exact: true }).click();
  };
  await openBotsMade();
  await expect(panel.getByRole("button", { name: projectName, exact: true })).toBeVisible();

  // Removing cannot be undone, so it is asked first and "Keep it" changes nothing.
  let deletes = 0;
  page.on("request", request => { if (request.method() === "DELETE") deletes += 1; });
  await panel.getByRole("button", { name: "Remove", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: `Remove ${projectName} and its files?` });
  await expect(confirmation).toContainText("This can't be undone");
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  expect(deletes).toBe(0);
  await panel.getByRole("button", { name: "Remove", exact: true }).click();

  const cleanupResponsePromise = page.waitForResponse(response => response.request().method() === "DELETE"
    && response.url().endsWith(`/v1/spaces/${createdSpace.id}/projects/${createdProject.id}`));
  await confirmation.getByRole("button", { name: "Remove", exact: true }).click();
  let cleanupResponse = await cleanupResponsePromise;
  let cleanupBody = await cleanupResponse.text();
  expect(cleanupResponse.status(), cleanupBody).toBe(200);
  let cleanupResult = JSON.parse(cleanupBody) as { archived: boolean; hasMore: boolean };
  expect(cleanupResult.archived).toBe(true);
  let pages = 1;
  while (cleanupResult.hasMore && pages < 10) {
    // The page asks for the next part by itself until nothing is left.
    const nextCleanupPromise = page.waitForResponse(response => response.request().method() === "DELETE"
      && response.url().endsWith(`/v1/spaces/${createdSpace.id}/projects/${createdProject.id}`));
    cleanupResponse = await nextCleanupPromise;
    cleanupBody = await cleanupResponse.text();
    expect(cleanupResponse.status(), cleanupBody).toBe(200);
    cleanupResult = JSON.parse(cleanupBody) as { archived: boolean; hasMore: boolean };
    expect(cleanupResult.archived).toBe(true);
    pages += 1;
  }
  expect(cleanupResult.hasMore, "cleanup should finish within the bounded browser journey").toBe(false);
  await expect(panel.getByText("Removed, files erased")).toBeVisible();

  // Reopening the status view asks the authoritative endpoint for its persisted receipt rather
  // than trusting only the just-returned client response.
  await page.reload({ waitUntil: "domcontentloaded" });
  await showCanvas(page);
  const statusResponsePromise = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${createdSpace.id}/workspace-cleanup-status`));
  await openBotsMade();
  const statusResponse = await statusResponsePromise;
  const statusBody = await statusResponse.text();
  expect(statusResponse.status(), `cleanup status response: ${statusBody}`).toBe(200);
  const cleanupStatus = JSON.parse(statusBody) as { items: Array<{ projectId: string; status: string; phase: string }> };
  expect(cleanupStatus.items).toContainEqual(expect.objectContaining({ projectId: createdProject.id, status: "complete", phase: "complete" }));
  await expect(panel.getByText("Removed, files erased")).toBeVisible();
});

test("J2.6: deleted Space data is inaccessible and the local erasure outbox dispatches", async ({ page }, testInfo) => {
  const fixture = await getQaFixture(page);
  const email = `j2-6-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${fixture.spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Space Deletion Test User" },
  });
  expect(signup.status()).toBe(201);
  const { end_user_id: endUserId } = await signup.json() as { end_user_id: string };
  const verificationEmail = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(fixture.spaceId)}&endUserId=${encodeURIComponent(endUserId)}`,
  );
  expect(verificationEmail.ok()).toBeTruthy();
  const verification = await verificationEmail.json() as { token: string };
  expect((await page.request.post(`http://127.0.0.1:8788/spaces/${fixture.spaceId}/end-users/verify-email`, { data: { token: verification.token } })).status()).toBe(200);

  await page.goto(`/p/${fixture.productSlug}/login`, { waitUntil: "domcontentloaded" });
  await fillLogin(page, email, password);
  await expectFirstSpacePage(page, fixture.productSlug);

  const deletedSpaceName = `QA J2.6 Delete ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  const createdSpace = await createSpaceFromPage(page, fixture.spaceId, deletedSpaceName);
  expect(createdSpace.status).toBe("active");
  await expect(openSpaceName(page)).toHaveText(deletedSpaceName);

  const productSession = await page.evaluate((productSpaceId) => {
    const stored = localStorage.getItem(`naelao_product_session:${productSpaceId}`);
    return stored ? JSON.parse(stored) as { session_token?: string } : null;
  }, fixture.spaceId);
  expect(productSession?.session_token).toBeTruthy();
  const browserHeaders = { authorization: `Bearer ${productSession!.session_token}`, "x-naelao-end-user-id": endUserId };
  const projectName = `QA J2.6 private ${testInfo.project.name}`;
  const projectResponse = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${createdSpace.id}/projects`, {
    headers: browserHeaders,
    data: { name: projectName },
  });
  expect(projectResponse.status()).toBe(201);
  const createdProject = await projectResponse.json() as { id: string };
  const beforeDeletion = await page.request.get(`http://127.0.0.1:8787/v1/spaces/${createdSpace.id}/projects`, { headers: browserHeaders });
  expect(beforeDeletion.status()).toBe(200);
  expect(JSON.stringify(await beforeDeletion.json())).toContain(createdProject.id);

  const deleted = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-delete-space", {
    data: { tenantId: fixture.tenantId, spaceId: createdSpace.id, userId: fixture.userId },
  });
  expect(deleted.status()).toBe(200);
  expect(await deleted.json()).toEqual({ deleted: true });

  const mySpaces = await page.request.get(`http://127.0.0.1:8787/v1/spaces/${fixture.spaceId}/my-spaces`, { headers: browserHeaders });
  expect(mySpaces.status()).toBe(200);
  expect(JSON.stringify(await mySpaces.json())).not.toContain(createdSpace.id);
  const afterDeletion = await page.request.get(`http://127.0.0.1:8787/v1/spaces/${createdSpace.id}/projects`, { headers: browserHeaders });
  expect(afterDeletion.status()).toBe(403);

  // WebKit reports "interrupted by another navigation" when the open page reloads itself at the same moment.
  await expect(async () => {
    const spacesPage = await page.goto(`/p/${fixture.productSlug}/spaces`, { waitUntil: "domcontentloaded" });
    expect(spacesPage?.ok()).toBeTruthy();
  }).toPass({ timeout: 30_000 });
  await expectFirstSpacePage(page, fixture.productSlug);
  await expect(page.getByText(deletedSpaceName, { exact: true })).toHaveCount(0);

  let requestId: string | null = null;
  try {
    const erasureStart = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-erasure-start", {
      data: { tenantId: fixture.tenantId, userId: fixture.userId },
    });
    const erasure = await erasureStart.json() as { request_id: string; status: string; outbox_status: string; queued: number; message_type: string; message_request_id: string };
    requestId = erasure.request_id;
    // The underlying /builder/erasure returns 202, but this QA helper wraps successful
    // responses with Response.json(), whose wrapper status is 200.
    expect(erasureStart.status()).toBe(200);
    expect(erasure).toMatchObject({ status: "pending", outbox_status: "sent", queued: 1, message_type: "data.erasure", message_request_id: requestId });
  } finally {
    if (requestId) {
      const cancelled = await page.request.post("http://127.0.0.1:8787/__test/browser/qa-erasure-cancel", {
        data: { tenantId: fixture.tenantId, userId: fixture.userId, requestId },
      });
      expect(cancelled.status()).toBe(200);
      expect(await cancelled.json()).toMatchObject({ request_id: requestId, status: "cancelled" });
    }
  }
});

test("J2.7: Space creation suppresses a rapid duplicate and rejects owner name collisions", async ({ page }, testInfo) => {
  const fixture = await getQaFixture(page);
  const email = `j2-7-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const password = "browser-test-password";
  const signup = await page.request.post(`http://127.0.0.1:8788/spaces/${fixture.spaceId}/end-users/signup`, {
    data: { email, password, display_name: "Space Collision Test User" },
  });
  expect(signup.status()).toBe(201);
  const { end_user_id: endUserId } = await signup.json() as { end_user_id: string };
  const verificationEmail = await page.request.get(
    `http://127.0.0.1:8787/__test/browser/verification-email?spaceId=${encodeURIComponent(fixture.spaceId)}&endUserId=${encodeURIComponent(endUserId)}`,
  );
  expect(verificationEmail.ok()).toBeTruthy();
  const verification = await verificationEmail.json() as { token: string };
  expect((await page.request.post(`http://127.0.0.1:8788/spaces/${fixture.spaceId}/end-users/verify-email`, { data: { token: verification.token } })).status()).toBe(200);

  await page.goto(`/p/${fixture.productSlug}/login`, { waitUntil: "domcontentloaded" });
  await fillLogin(page, email, password);
  await expectFirstSpacePage(page, fixture.productSlug);

  const ownerName = `QA J2.7 Collision ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  let createRequestCount = 0;
  let answered!: (answer: { status: number; body: { id: string; status: string } }) => void;
  const firstAnswer = new Promise<{ status: number; body: { id: string; status: string } }>(resolve => { answered = resolve; });
  await page.route(`**/v1/spaces/${fixture.spaceId}/spaces`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    createRequestCount++;
    const response = await route.fetch();
    if (response.ok()) answered({ status: response.status(), body: await response.json() });
    // Keep the first request in flight long enough for the second click in the double-click
    // gesture to encounter the disabled `creating` button.
    await new Promise(resolve => setTimeout(resolve, 250));
    return route.fulfill({ response });
  });
  await nameNewSpace(page, ownerName);
  await page.getByRole("button", { name: "Create Space", exact: true }).dblclick({ delay: 20 });
  const { status: createdStatus, body: created } = await firstAnswer;
  expect(createdStatus).toBe(201);
  expect(created.status).toBe("active");
  // The new Space opens by itself on its start page.
  await expect(page).toHaveURL(new RegExp(`/p/${fixture.productSlug}/new$`));
  await expect(openSpaceName(page)).toHaveText(ownerName);
  expect(createRequestCount).toBe(1);

  const session = await page.evaluate((productSpaceId) => {
    const stored = localStorage.getItem(`naelao_product_session:${productSpaceId}`);
    return stored ? JSON.parse(stored) as { session_token?: string } : null;
  }, fixture.spaceId);
  expect(session?.session_token).toBeTruthy();
  const headers = { authorization: `Bearer ${session!.session_token}`, "x-naelao-end-user-id": endUserId };
  const duplicate = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${fixture.spaceId}/spaces`, {
    headers, data: { name: `  ${ownerName.toLowerCase()}  ` },
  });
  expect(duplicate.status()).toBe(409);
  expect(await duplicate.json()).toMatchObject({ error_code: "space_name_conflict" });

  await page.goto(`/p/${fixture.productSlug}/spaces`, { waitUntil: "domcontentloaded" });
  await showCanvas(page);
  await nameNewSpace(page, ` ${ownerName.toLowerCase()} `);
  const uiDuplicateResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${fixture.spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  expect((await uiDuplicateResponse).status()).toBe(409);
  await expect(page.getByRole("region", { name: "Spaces", exact: true }).getByRole("alert")).toHaveText("A Space with that name already exists in your account");

  // Two tabs can race with the same new label. The owner lock serializes their creates;
  // a lock-busy response is retried once and must then hit the name-conflict guard.
  const otherPage = await page.context().newPage();
  try {
    await otherPage.goto(`/p/${fixture.productSlug}/spaces`, { waitUntil: "domcontentloaded" });
    const racingName = `QA J2.7 Concurrent ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
    const createFrom = (request: typeof page.request) => request.post(`http://127.0.0.1:8787/v1/spaces/${fixture.spaceId}/spaces`, {
      headers, data: { name: racingName },
    });
    const racing = await Promise.all([createFrom(page.request), createFrom(otherPage.request)]);
    const statuses = racing.map(response => response.status()).sort((a, b) => a - b);
    expect(statuses[0]).toBe(201);
    expect([409, 429]).toContain(statuses[1]);
    if (statuses[1] === 429) {
      const retry = await createFrom(otherPage.request);
      expect(retry.status()).toBe(409);
      expect(await retry.json()).toMatchObject({ error_code: "space_name_conflict" });
    }
    const listed = await page.request.get(`http://127.0.0.1:8787/v1/spaces/${fixture.spaceId}/my-spaces`, { headers });
    expect(listed.status()).toBe(200);
    const body = await listed.json() as { data: Array<{ name: string }> };
    expect(body.data.filter(space => space.name === racingName)).toHaveLength(1);
  } finally {
    await otherPage.close();
  }
});
