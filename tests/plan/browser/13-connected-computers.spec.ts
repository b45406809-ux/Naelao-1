import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { addPanel } from "../support/browser-ui";

// D16.M11: connecting a computer of your own from a project. The computer list is served by fixture routes, so this
// checks what the person does and is told; the hub itself is covered by the staging computer check.
const SPACE_ID = "space-bot-e2e";
const PRODUCT_SLUG = "launchpad-e2e";

test("D16.M11: add a computer, see it online, revoke it", async ({ page }, testInfo) => {
  const signup = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${SPACE_ID}/end-users/signup`, {
    data: { email: `computers-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Computer Owner" },
  });
  expect(signup.status()).toBe(201);
  const session = (await signup.json()) as { end_user_id: string; session_token: string };
  const headers = { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id };
  const create = async (path: string, data: unknown) => {
    const response = await page.request.post(`http://127.0.0.1:8787/v1/spaces/${path}`, { headers, data });
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const space = await create(`${SPACE_ID}/spaces`, { name: "Computer Space" });
  const project = await create(`${space}/projects`, { name: "Computer Project", kind: "DualPane" });
  await page.addInitScript(({ id, credentials, activeSpaceId }) => {
    localStorage.setItem(`naelao_product_session:${id}`, JSON.stringify(credentials));
    sessionStorage.setItem(`naelao:active-space:${id}`, JSON.stringify({ id: activeSpaceId, name: null }));
  }, { id: SPACE_ID, credentials: session, activeSpaceId: space });

  let status: "none" | "active" | "revoked" = "none";
  let sent: { name?: string; grants?: Array<Record<string, unknown>> } = {};
  const machine = () => ({ machineId: "m1", name: "office-laptop", status, ownerId: session.end_user_id,
    hardware: { platform: "linux", arch: "x64", cpuCount: 4, memoryBytes: 8e9, capabilities: [] },
    grants: status === "active" ? [{ id: "g1", actorId: session.end_user_id, expiresAt: Date.now() + 1e9, roots: [{ path: "/home/me/projects", access: "readwrite" }], commands: [], inference: false, screen: "control" }] : [],
    heartbeatAt: Date.now() });
  await page.route(`**/v1/spaces/*/tunnels`, (route) => route.fulfill({ json: { machines: status === "none" ? [] : [machine()] } }));
  await page.route(`**/v1/spaces/*/tunnels/enrollment`, (route) => {
    sent = route.request().postDataJSON() as typeof sent;
    status = "active";
    return route.fulfill({ json: { enrollmentToken: "one-use", expiresAt: Date.now() + 600_000, tenantId: "t1", spaceId: space, name: "office-laptop" } });
  });
  await page.route(`**/v1/spaces/*/tunnels/m1/revoke`, (route) => { status = "revoked"; return route.fulfill({ json: { machine: machine() } }); });

  await page.goto(`/p/${PRODUCT_SLUG}/projects/${project}`, { waitUntil: "domcontentloaded" });
  const panel = await addPanel(page, "Local folders");
  // A newly added panel sits small under the main one; "Open" brings it forward with the form.
  const open = panel.getByRole("button", { name: "Open", exact: true });
  const nameField = panel.getByLabel("Name", { exact: true });
  await expect(open.or(nameField).first()).toBeVisible();
  if (await open.isVisible()) await open.click();
  await expect(panel.getByText("Connect a computer", { exact: true })).toBeVisible();
  // The whole disk is refused before anything is sent.
  await nameField.fill("office-laptop");
  await panel.getByLabel("Folder", { exact: true }).fill("/");
  await panel.getByRole("button", { name: "Get the command" }).click();
  await expect(panel.getByRole("alert").filter({ hasText: "not the whole disk" })).toBeVisible();
  expect(sent).toEqual({});
  await panel.getByLabel("Folder", { exact: true }).fill("/home/me/projects");
  await panel.getByRole("switch", { name: /see the screen/ }).click();
  await panel.getByRole("button", { name: "Get the command" }).click();
  await expect(panel.getByLabel("Connect command")).toContainText('--name office-laptop --enrollment-file naelao-ticket.json --allow-dir "/home/me/projects" --allow-sandboxed-shell --allow-control');
  expect(sent.grants?.[0]).toMatchObject({ actorId: session.end_user_id, projectId: project, commands: [], shellAccess: "sandboxed", externalUse: ["capability"], inference: false, screen: "control",
    roots: [{ path: "/home/me/projects", access: "readwrite" }] });
  const row = panel.locator(".n-row").filter({ hasText: "office-laptop" });
  await expect(row.getByText("Online", { exact: true })).toBeVisible({ timeout: 10_000 });
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download the file" }).click();
  expect((await download).suggestedFilename()).toBe("naelao-ticket.json");

  const { violations } = await new AxeBuilder({ page }).include('[aria-label="Local folders"]').withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }))).toEqual([]);

  // D16.M12: the screen appears, and a click on the picture lands at the matching point of the real screen.
  const inputs: Array<Record<string, unknown>> = [];
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await page.route(`**/v1/spaces/*/tunnels/m1/screen`, (route) => {
    const body = route.request().postDataJSON() as { input?: Record<string, unknown> };
    if (body.input) { inputs.push(body.input); return route.fulfill({ json: { ok: true, result: { done: body.input.type } } }); }
    return route.fulfill({ json: { ok: true, result: { image: pixel, mime: "image/png", width: 800, height: 600 } } });
  });
  await panel.getByRole("button", { name: "See screen of office-laptop" }).click();
  const image = panel.getByRole("img", { name: "Current screen of office-laptop" });
  await expect(image).toBeVisible();
  const box = (await image.boundingBox())!;
  await image.click({ position: { x: box.width / 2, y: box.height / 4 } });
  await panel.getByLabel("Text to type").fill("hello");
  await panel.getByRole("button", { name: "Type", exact: true }).click();
  await expect.poll(() => inputs.length).toBe(2);
  expect(inputs[0]).toMatchObject({ type: "click" });
  expect(Math.abs((inputs[0]!.x as number) - 400)).toBeLessThanOrEqual(3);
  expect(Math.abs((inputs[0]!.y as number) - 150)).toBeLessThanOrEqual(3);
  expect(inputs[1]).toEqual({ type: "type", text: "hello" });
  await panel.getByRole("button", { name: "Close screen" }).click();

  await panel.getByRole("button", { name: "Disconnect office-laptop" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(row.getByText("Disconnected", { exact: true })).toBeVisible({ timeout: 5_000 });
});
