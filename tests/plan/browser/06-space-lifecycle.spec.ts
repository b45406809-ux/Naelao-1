import { expect, test } from "@playwright/test";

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
    await page.getByRole("textbox", { name: "Email" }).fill(email);
    await page.getByRole("textbox", { name: "Password" }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));

    const createFailedSpace = async (name: string) => {
      await page.goto(`/p/${productSlug}/discover?tab=spaces`, { waitUntil: "domcontentloaded" });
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
    await page.waitForURL(new RegExp(`/p/${productSlug}/new$`), { waitUntil: "networkidle" });
    const openDashboard = async () => {
      if ((page.viewportSize()?.width ?? 1280) <= 900) {
        const sidebar = page.locator("#sidebar");
        if (!(await sidebar.evaluate((element) => element.classList.contains("mobile-open")))) {
          const homeMenu = page.locator(".home-mobile-menu-btn");
          if (await homeMenu.isVisible()) await homeMenu.click();
          else await page.locator(".shell-mobile-topbar button").click();
          await expect(sidebar).toHaveClass(/mobile-open/);
        }
      }
      await page.getByRole("button", { name: "Dashboard", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/dashboard$`));
    };
    await openDashboard();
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
    await page.waitForURL(new RegExp(`/p/${productSlug}/new$`), { waitUntil: "networkidle" });
    await openDashboard();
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
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));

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
    // redirects to /new; wait for that final URL without waiting on the deliberately held stale
    // projects request from Space A.
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));
    if ((page.viewportSize()?.width ?? 1280) <= 900) {
      await expect(page.locator(".home-mobile-menu-btn")).toBeVisible();
      await expect(page.locator("#sidebar")).not.toHaveClass(/mobile-open/);
    }
  };
  const openBots = async () => {
    if ((page.viewportSize()?.width ?? 1280) <= 900) {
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
    // A real sidebar click avoids racing the Shell's delayed /new redirect after Space change.
    await page.getByRole("button", { name: "Bots", exact: true }).click();
    // J2.3 intentionally holds one projects GET open to prove stale responses are ignored;
    // waiting for networkidle here would deadlock the journey before it can release that GET.
    await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/bots$`));
  };
  await switchTo(firstName);
  // The dashboard does not render the bot list. Open Bots so the delayed Space A project
  // request and the post-switch Space B request are both observable.
  await openBots();
  await firstStarted;
  await switchTo(secondName);
  await openBots();
  await expect(page.getByText(secondProject, { exact: true })).toBeVisible();
  releaseFirst();
  await expect(page.getByText(firstProject, { exact: true })).toHaveCount(0);
  await expect(page.locator(".space-name")).toHaveText(secondName);

  await page.reload();
  await expect(page.locator(".space-name")).toHaveText(secondName);
  const remoteContext = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const remotePage = await remoteContext.newPage();
    await remotePage.goto(`/p/${productSlug}/bots`, { waitUntil: "domcontentloaded" });
    await expect(remotePage.locator(".space-name")).toHaveText(secondName);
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
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));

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

  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill("QA J2.4 activation");
  await page.getByLabel("Space Template (optional)").selectOption(listingId);
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review Space Template" })).toBeVisible();
  await expect(page.getByText("Ready for your approval")).toBeVisible();
  await expect(page.getByText(/Template author’s planning projection/)).toBeVisible();
  const activateResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${targetSpaceId}/blueprints/${templateId}/activate`));
  await page.getByRole("button", { name: "Approve and install" }).click();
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
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/discover\\?tab=spaces$`));

  // Projects belong to a user Space, not the product root. Create one with the normal UI and
  // wait for its active workspace route before opening the Project list.
  await expect(page.getByRole("button", { name: "New Space" })).toBeVisible();
  const spaceName = `QA J2.5 ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill(spaceName);
  const createSpaceResponsePromise = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  const createSpaceResponse = await createSpaceResponsePromise;
  expect(createSpaceResponse.status()).toBe(201);
  const createdSpace = await createSpaceResponse.json() as { id: string; status: "active" | "provisioning" };
  expect(createdSpace.status, "the local browser fixture must provide an active Space for Project acceptance").toBe("active");
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));
  await expect(page.locator(".space-name")).toContainText(spaceName);

  // Creating a Space does not necessarily select it when a product-root Space is already active.
  // Use the same visible switcher a person would use before opening that Space's Projects.
  if ((page.viewportSize()?.width ?? 1280) <= 900) {
    const sidebar = page.locator("#sidebar");
    if (!(await sidebar.evaluate(element => element.classList.contains("mobile-open")))) {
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
  if (await spaceRow.getAttribute("aria-expanded") !== "true") await spaceRow.click();
  await expect(spaceRow).toHaveAttribute("aria-expanded", "true");
  const createdSpaceOption = page.locator(".space-item").filter({ hasText: spaceName });
  await createdSpaceOption.scrollIntoViewIfNeeded();
  await createdSpaceOption.click();
  await expect(page.locator(".space-name")).toHaveText(spaceName);
  await expect(page).toHaveURL(new RegExp(`/p/${productSlug}/new$`));

  const projectName = `QA J2.5 ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  const projectListEvidence: Array<{ method: string; status: number | null; url: string; failure?: string }> = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === `/v1/spaces/${createdSpace.id}/projects`) {
      projectListEvidence.push({ method: request.method(), status: null, url: url.pathname });
    }
  });
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.pathname === `/v1/spaces/${createdSpace.id}/projects`) {
      const item = [...projectListEvidence].reverse().find(entry => entry.status === null && entry.method === response.request().method());
      if (item) item.status = response.status();
    }
  });
  page.on("requestfailed", request => {
    const url = new URL(request.url());
    if (url.pathname === `/v1/spaces/${createdSpace.id}/projects`) {
      const item = [...projectListEvidence].reverse().find(entry => entry.status === null && entry.method === request.method());
      if (item) item.failure = request.failure()?.errorText ?? "request failed";
    }
  });
  await page.goto(`/p/${productSlug}/projects/all`, { waitUntil: "domcontentloaded" });
  // "Hire a bot" wizard (2026-12-09): name & job, apps & limits, review, then Create Bot.
  await expect(page.getByRole("heading", { name: "Hire a bot" })).toBeVisible();
  await page.getByRole("textbox", { name: "Bot name" }).fill(projectName);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const createBot = page.getByRole("button", { name: "Create Bot", exact: true });
  try {
    await expect(createBot).toBeEnabled({ timeout: 15_000 });
  } catch (error) {
    const pageText = await page.locator("body").innerText().catch(() => "<unavailable>");
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nJ2.5 project-list evidence: ${JSON.stringify({ projectListEvidence, pageText: pageText.slice(0, 1200) })}`);
  }
  const createResponsePromise = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${createdSpace.id}/projects`));
  await createBot.click();
  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBe(201);
  const createdProject = await createResponse.json() as { id: string };
  expect(createdProject.id).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  await expect(page.getByRole("region", { name: "Bot created" })).toContainText(projectName);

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

  const spacesResponsePromise = page.waitForResponse(response => response.request().method() === "GET"
    && response.url().endsWith(`/v1/spaces/${spaceId}/my-spaces`));
  await page.goto(`/p/${productSlug}/discover?tab=space-templates`, { waitUntil: "domcontentloaded" });
  const spacesResponse = await spacesResponsePromise;
  expect(spacesResponse.ok()).toBeTruthy();
  const spacesBody = await spacesResponse.json() as { data: Array<{ id: string; role: string }> };
  const adminSpaces = spacesBody.data.filter(space => ["owner", "admin"].includes(space.role));
  const projectSpaceIndex = adminSpaces.findIndex(space => space.id === createdSpace.id);
  expect(projectSpaceIndex).toBeGreaterThanOrEqual(0);
  await page.getByRole("button", { name: "Template status" }).nth(projectSpaceIndex).click();
  await expect(page.getByRole("link", { name: "Open generated Project 1" })).toBeVisible();
  await expect(page.getByText(createdProject.id, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Review archive and workspace cleanup" }).click();
  const confirmation = page.getByRole("checkbox", { name: /I understand that this will archive this Project/ });
  await expect(confirmation).not.toBeChecked();
  const archiveButton = page.getByRole("button", { name: "Archive and clean workspace" });
  await expect(archiveButton).toBeDisabled();
  await confirmation.check();
  await expect(archiveButton).toBeEnabled();

  const cleanupResponsePromise = page.waitForResponse(response => response.request().method() === "DELETE"
    && response.url().endsWith(`/v1/spaces/${createdSpace.id}/projects/${createdProject.id}`));
  await archiveButton.click();
  let cleanupResponse = await cleanupResponsePromise;
  let cleanupBody = await cleanupResponse.text();
  expect(cleanupResponse.status(), cleanupBody).toBe(200);
  let cleanupResult = JSON.parse(cleanupBody) as { archived: boolean; hasMore: boolean };
  expect(cleanupResult.archived).toBe(true);
  let pages = 1;
  while (cleanupResult.hasMore && pages < 10) {
    const continueCleanup = page.getByRole("button", { name: "Continue cleanup" });
    await expect(continueCleanup).toBeVisible();
    const nextCleanupPromise = page.waitForResponse(response => response.request().method() === "DELETE"
      && response.url().endsWith(`/v1/spaces/${createdSpace.id}/projects/${createdProject.id}`));
    await continueCleanup.click();
    cleanupResponse = await nextCleanupPromise;
    cleanupBody = await cleanupResponse.text();
    expect(cleanupResponse.status(), cleanupBody).toBe(200);
    cleanupResult = JSON.parse(cleanupBody) as { archived: boolean; hasMore: boolean };
    expect(cleanupResult.archived).toBe(true);
    pages += 1;
  }
  expect(cleanupResult.hasMore, "cleanup should finish within the bounded browser journey").toBe(false);
  await expect(page.getByText(/Supported workspace cleanup is complete/)).toBeVisible();

  // Reopening the status view asks the authoritative endpoint for its persisted receipt rather
  // than trusting only the just-returned client response.
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  const statusResponsePromise = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${createdSpace.id}/workspace-cleanup-status`));
  await page.getByRole("button", { name: "Template status" }).nth(projectSpaceIndex).click();
  const statusResponse = await statusResponsePromise;
  const statusBody = await statusResponse.text();
  expect(statusResponse.status(), `cleanup status response: ${statusBody}`).toBe(200);
  const cleanupStatus = JSON.parse(statusBody) as { items: Array<{ projectId: string; status: string; phase: string }> };
  expect(cleanupStatus.items).toContainEqual(expect.objectContaining({ projectId: createdProject.id, status: "complete", phase: "complete" }));
  await expect(page.getByText(/Supported workspace cleanup is complete/)).toBeVisible();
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
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${fixture.productSlug}/discover\\?tab=spaces$`));

  const deletedSpaceName = `QA J2.6 Delete ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill(deletedSpaceName);
  const createSpaceResponsePromise = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${fixture.spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  const createSpaceResponse = await createSpaceResponsePromise;
  expect(createSpaceResponse.status()).toBe(201);
  const createdSpace = await createSpaceResponse.json() as { id: string; status: string };
  expect(createdSpace.status).toBe("active");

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

  const spacesPage = await page.goto(`/p/${fixture.productSlug}/discover?tab=spaces`, { waitUntil: "domcontentloaded" });
  expect(spacesPage?.ok()).toBeTruthy();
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
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${fixture.productSlug}/discover\\?tab=spaces$`));

  const ownerName = `QA J2.7 Collision ${testInfo.project.name} ${crypto.randomUUID().slice(0, 8)}`;
  let createRequestCount = 0;
  await page.route(`**/v1/spaces/${fixture.spaceId}/spaces`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    createRequestCount++;
    const response = await route.fetch();
    // Keep the first request in flight long enough for the second click in the double-click
    // gesture to encounter the disabled `creating` button.
    await new Promise(resolve => setTimeout(resolve, 250));
    return route.fulfill({ response });
  });
  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill(ownerName);
  const createResponsePromise = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${fixture.spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space", exact: true }).dblclick({ delay: 20 });
  const createdResponse = await createResponsePromise;
  expect(createdResponse.status()).toBe(201);
  const created = await createdResponse.json() as { id: string; status: string };
  expect(created.status).toBe("active");
  await expect(page).toHaveURL(new RegExp(`/p/${fixture.productSlug}/spaces/${created.id}$`));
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

  await page.goto(`/p/${fixture.productSlug}/discover?tab=spaces`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "New Space" }).click();
  await page.getByPlaceholder("What is this Space for?").fill(` ${ownerName.toLowerCase()} `);
  const uiDuplicateResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/v1/spaces/${fixture.spaceId}/spaces`));
  await page.getByRole("button", { name: "Create Space", exact: true }).click();
  expect((await uiDuplicateResponse).status()).toBe(409);
  await expect(page.getByRole("dialog", { name: "Create a Space" }).getByRole("alert")).toHaveText("A Space with that name already exists in your account");

  // Two tabs can race with the same new label. The owner lock serializes their creates;
  // a lock-busy response is retried once and must then hit the name-conflict guard.
  const otherPage = await page.context().newPage();
  try {
    await otherPage.goto(`/p/${fixture.productSlug}/discover?tab=spaces`, { waitUntil: "domcontentloaded" });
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
