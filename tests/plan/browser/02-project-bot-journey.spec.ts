import { expect, test } from "@playwright/test";
import { createSpaceFromPage, expectFirstSpacePage, hireBot, openSpaceName } from "../support/browser-ui";

test("opens an internal Project Bot and creates a project-scoped thread", async ({
  page,
}, testInfo) => {
  const signup = await page.request.post("http://127.0.0.1:8788/v1/spaces/space-bot-e2e/end-users/signup", {
    data: { email: `project-bot-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Project Bot Test Member" },
  });
  expect(signup.status()).toBe(201);
  const session = await signup.json() as { end_user_id: string; session_token: string; expires_at: string };
  expect(session.end_user_id).toMatch(/^[0-9a-f-]{36}$/i);
  expect(session.session_token).toMatch(/^nps_/);
  const sessionHeaders = {
    authorization: `Bearer ${session.session_token}`,
    "x-naelao-end-user-id": session.end_user_id,
  };
  const rootDenied = await page.request.get(
    "http://127.0.0.1:8788/v1/spaces/space-bot-e2e/projects",
    { headers: sessionHeaders },
  );
  expect(rootDenied.status()).toBe(403);
  await page.addInitScript(
    ({ spaceId, session }) => {
      localStorage.setItem(
        `naelao_product_session:${spaceId}`,
        JSON.stringify(session)
      );
    },
    { spaceId: "space-bot-e2e", session }
  );

  await page.goto("/p/launchpad-e2e/bots", { waitUntil: "domcontentloaded" });
  await expectFirstSpacePage(page, "launchpad-e2e");
  const userSpace = await createSpaceFromPage(page, "space-bot-e2e", "Browser Project Bot Workspace");
  expect(userSpace.id).toMatch(/^[0-9a-f-]{36}$/i);
  expect(userSpace.status).toBe("active");
  const hierarchy = await page.request.post("http://127.0.0.1:8788/__test/browser/space-hierarchy", { data: { spaceId: userSpace.id } });
  expect(await hierarchy.json()).toMatchObject({ product_id: "space-bot-e2e", parent_space_id: null, depth: 0 });
  await page.waitForURL(/\/p\/launchpad-e2e\/new$/);
  await expect(page).toHaveURL(/\/p\/launchpad-e2e\/new$/);

  const memberships = await page.request.get(`http://127.0.0.1:8788/v1/spaces/${userSpace.id}/memberships`, { headers: sessionHeaders });
  expect(memberships.status()).toBe(200);
  expect(await memberships.json()).toMatchObject({ data: [{ end_user_id: session.end_user_id, role: "owner" }] });
  const platformRoster = await page.request.post("http://127.0.0.1:8788/__test/browser/platform-roster-check", {
    data: { endUserId: session.end_user_id },
  });
  expect(await platformRoster.json()).toMatchObject({ is_platform_collaborator: false });

  const projectId = await hireBot(page, "launchpad-e2e", userSpace.id, "Logistics Project");

  // The local no-queue runtime initializes the Space hierarchy on the first authorized create.
  const createSubspace = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${userSpace.id}/sub-spaces`, {
    headers: sessionHeaders, data: { name: "Research", space_type: "untrusted-type" },
  });
  expect(createSubspace.status()).toBe(201);
  const subspace = await createSubspace.json() as { id: string; parent_id: string; space_type: string };
  expect(subspace).toMatchObject({ parent_id: userSpace.id, space_type: "launchpad" });
  const linkSubspace = await page.request.post(`http://127.0.0.1:8788/v1/spaces/${userSpace.id}/projects/${projectId}/sub-spaces`, {
    headers: sessionHeaders, data: { subspace_id: subspace.id },
  });
  expect(linkSubspace.ok()).toBeTruthy();
  const subspaces = await page.request.get(`http://127.0.0.1:8788/v1/spaces/${userSpace.id}/projects/${projectId}/sub-spaces`, { headers: sessionHeaders });
  expect(subspaces.status()).toBe(200);
  expect(await subspaces.json()).toMatchObject({ data: expect.arrayContaining([expect.objectContaining({ id: subspace.id })]) });

  const outsiderSignup = await page.request.post("http://127.0.0.1:8788/v1/spaces/space-bot-e2e/end-users/signup", {
    data: { email: `outsider-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password" },
  });
  expect(outsiderSignup.status()).toBe(201);
  const outsider = await outsiderSignup.json() as { end_user_id: string; session_token: string };
  const outsiderRequest = await page.request.get(`http://127.0.0.1:8788/v1/spaces/${userSpace.id}/sub-spaces`, {
    headers: { authorization: `Bearer ${outsider.session_token}`, "x-naelao-end-user-id": outsider.end_user_id },
  });
  expect(outsiderRequest.status()).toBe(403);
  const suspension = await page.request.post("http://127.0.0.1:8788/__test/browser/suspend-product-user", {
    data: { endUserId: outsider.end_user_id },
  });
  expect(await suspension.json()).toEqual({ suspended: true });
  const suspendedSession = await page.request.get("http://127.0.0.1:8788/v1/spaces/space-bot-e2e/my-spaces", {
    headers: { authorization: `Bearer ${outsider.session_token}`, "x-naelao-end-user-id": outsider.end_user_id },
  });
  expect(suspendedSession.status()).toBe(401);

  const projectsResponse = page.waitForResponse(response =>
    response.request().method() === "GET" && new URL(response.url()).pathname.endsWith(`/v1/spaces/${userSpace.id}/projects`) &&
    new URL(response.url()).searchParams.get("include_subspaces") === "1");
  await page.goto("/p/launchpad-e2e/bots");
  const projects = await (await projectsResponse).json() as { data: Array<{ id: string }> };
  expect(projects.data.map(item => item.id)).toContain(projectId);
  const card = page.getByRole("region", { name: "Team" }).getByRole("article").filter({ hasText: "Logistics Project" });
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/launchpad-e2e/bots/${projectId}$`));

  // A bot's session is made with its first words. The run itself is refused here, so no model is called.
  await page.route(/\/sessions\/[^/]+\/agent\/run$/, (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 400, json: { error_code: "qa_fixture_rejected", message: "QA fixture rejected the run" } }) : route.continue());
  const isNewThread = (method: string, url: string) => method === "POST" && url.endsWith(`/v1/spaces/${userSpace.id}/threads`);
  const createRequest = page.waitForRequest((request) => isNewThread(request.method(), request.url()));
  const createdThreadResponse = page.waitForResponse((response) => isNewThread(response.request().method(), response.url()));
  await page.getByRole("textbox", { name: "Message Logistics Project" }).fill("Plan the deliveries");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const request = await createRequest;
  expect(request.postDataJSON()).toMatchObject({
    project_id: projectId,
    title: "Plan the deliveries",
  });
  const createdResponse = await createdThreadResponse;
  expect(createdResponse.ok()).toBeTruthy();
  const createdThread = await createdResponse.json();
  expect(createdThread.project_id).toBe(projectId);
  const persistedResponse = await page.request.get(
    `http://127.0.0.1:8788/v1/spaces/${userSpace.id}/threads/${createdThread.id}`,
    { headers: sessionHeaders },
  );
  expect(persistedResponse.status()).toBe(200);
  expect(await persistedResponse.json()).toMatchObject({ id: createdThread.id, project_id: projectId });
  await expect(page).toHaveURL(new RegExp(`/p/launchpad-e2e/bots/${projectId}/chats/${createdThread.id}$`));

  const revoke = await page.request.post("http://127.0.0.1:8788/__test/browser/suspend-space-member", {
    data: { spaceId: userSpace.id, endUserId: session.end_user_id },
  });
  expect(await revoke.json()).toEqual({ suspended: true });
  const afterRevocation = await page.request.get("http://127.0.0.1:8788/v1/spaces/space-bot-e2e/my-spaces", { headers: sessionHeaders });
  expect(await afterRevocation.json()).toMatchObject({ data: [] });
  const deniedAfterRevocation = await page.request.get(`http://127.0.0.1:8788/v1/spaces/${userSpace.id}/projects`, { headers: sessionHeaders });
  expect(deniedAfterRevocation.status()).toBe(403);
});

test("J1.3: selects distinct Bot avatars with pointer and keyboard and persists them after reload", async ({ page }, testInfo) => {
  const signup = await page.request.post("http://127.0.0.1:8788/v1/spaces/space-bot-e2e/end-users/signup", {
    data: { email: `bot-avatar-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Bot Avatar Test Owner" },
  });
  expect(signup.status()).toBe(201);
  const session = await signup.json() as { end_user_id: string; session_token: string; expires_at: string };
  await page.addInitScript(({ spaceId, credentials }) => {
    localStorage.setItem(`naelao_product_session:${spaceId}`, JSON.stringify(credentials));
  }, { spaceId: "space-bot-e2e", credentials: session });

  await page.goto("/p/launchpad-e2e/bots", { waitUntil: "domcontentloaded" });
  await expectFirstSpacePage(page, "launchpad-e2e");
  const userSpace = await createSpaceFromPage(page, "space-bot-e2e", "Bot Avatar Browser Workspace");
  // Making a Space opens it with a full load. Wait for its start page, so that load is not cut off.
  await expect(page).toHaveURL(/\/p\/launchpad-e2e\/new$/);
  await expect(openSpaceName(page)).toHaveText("Bot Avatar Browser Workspace");

  const firstBotId = await hireBot(page, "launchpad-e2e", userSpace.id, "First Avatar Bot");
  const secondBotId = await hireBot(page, "launchpad-e2e", userSpace.id, "Second Avatar Bot");
  // This local browser proxy forwards the synthetic nps_ account directly to the Spaces Worker,
  // so it cannot supply the normal authenticated member context for this write. Keep the UI
  // journey deterministic here; project-avatar-route.test.ts exercises the actual routed worker.
  const savedAvatars = new Map<string, string>();
  await page.route(/\/v1\/spaces\/[^/]+\/projects\/[^/]+(?:\/avatar)?$/, async (route) => {
    const url = new URL(route.request().url());
    const projectMatch = url.pathname.match(/\/projects\/([^/]+)$/);
    if (route.request().method() === "PUT" && url.pathname.endsWith("/avatar")) {
      const projectId = url.pathname.match(/\/projects\/([^/]+)\/avatar$/)?.[1];
      const avatarKey = (route.request().postDataJSON() as { avatar_key?: string }).avatar_key;
      if (!projectId || !avatarKey) {
        await route.fulfill({ status: 400, json: { error_code: "avatar_fixture_invalid" } });
        return;
      }
      savedAvatars.set(projectId, avatarKey);
      await route.fulfill({ status: 200, json: { project_id: projectId, avatar_key: avatarKey } });
      return;
    }
    if (route.request().method() === "GET" && projectMatch) {
      const response = await route.fetch();
      const project = (await response.json()) as { id: string; avatar_key?: string | null };
      await route.fulfill({
        status: response.status(),
        json: { ...project, avatar_key: savedAvatars.get(project.id) ?? project.avatar_key },
      });
      return;
    }
    await route.continue();
  });

  // A bot's picture has two parts: a shape and a colour.
  const openPicture = async (name: string) => {
    await page.goto("/p/launchpad-e2e/bots");
    await page.getByRole("article").filter({ hasText: name }).getByRole("button", { name: "Settings" }).click();
    const shapes = page.getByRole("radiogroup", { name: "Picture" });
    await expect(shapes).toBeVisible();
    return { shapes, colours: page.getByRole("radiogroup", { name: "Colour" }) };
  };
  const expectPicture = async (picture: Awaited<ReturnType<typeof openPicture>>, shape: string, colour: string) => {
    await expect(picture.shapes.getByRole("radio", { name: shape, exact: true })).toBeChecked();
    await expect(picture.colours.getByRole("radio", { name: colour, exact: true })).toBeChecked();
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(2);
  };

  let picture = await openPicture("First Avatar Bot");
  await expect(picture.shapes.getByRole("radio")).toHaveCount(14);
  await expect(picture.colours.getByRole("radio")).toHaveCount(8);
  await picture.shapes.getByRole("radio", { name: "heart", exact: true }).click();
  await picture.colours.getByRole("radio", { name: "teal", exact: true }).click();
  await expectPicture(picture, "heart", "teal");
  await expect.poll(() => savedAvatars.get(firstBotId)).toBe("ribbon:heart:teal");
  picture = await openPicture("First Avatar Bot");
  await expectPicture(picture, "heart", "teal");

  picture = await openPicture("Second Avatar Bot");
  await picture.shapes.getByRole("radio", { name: "wave", exact: true }).click();
  await picture.colours.getByRole("radio", { name: "pink", exact: true }).click();
  await expectPicture(picture, "wave", "pink");
  await expect.poll(() => savedAvatars.get(secondBotId)).toBe("ribbon:wave:pink");
  picture = await openPicture("Second Avatar Bot");
  await expectPicture(picture, "wave", "pink");

  // Arrow keys move to the next choice, pick it and stay on it.
  await picture.shapes.getByRole("radio", { name: "wave", exact: true }).focus();
  await page.keyboard.press("ArrowLeft");
  await expectPicture(picture, "ring", "pink");
  await expect(picture.shapes.getByRole("radio", { name: "ring", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expectPicture(picture, "knot", "pink");
  await expect(picture.shapes.getByRole("radio", { name: "knot", exact: true })).toBeFocused();
  await expect.poll(() => savedAvatars.get(secondBotId)).toBe("ribbon:knot:pink");

  const bounds = await picture.shapes.evaluate((element) => ({
    width: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    pickerRight: element.getBoundingClientRect().right,
  }));
  expect(bounds.documentWidth).toBeLessThanOrEqual(bounds.width);
  expect(bounds.pickerRight).toBeLessThanOrEqual(bounds.width + 1);
  picture = await openPicture("Second Avatar Bot");
  await expectPicture(picture, "knot", "pink");
  picture = await openPicture("First Avatar Bot");
  await expectPicture(picture, "heart", "teal");
});
