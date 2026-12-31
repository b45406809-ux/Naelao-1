import { expect, test, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { isPhone } from "../support/browser-ui";
import { SHELL, SLUG } from "../support/stub-api";

// These tests are about the service worker, which the config otherwise blocks.
test.use({ serviceWorkers: "allow" });

// D22.W12 / D22.M6.3 (offline shell) and D22.W10 / D22.M6.1 (pseudo-locale, right to left).

const ROOT = "space-bot-e2e";
const WORKER = "http://127.0.0.1:8788/v1/spaces";
type Session = { end_user_id: string; session_token: string; expires_at: string };

// Its own account with a Space, a bot and one saved message, as in the axe sweep.
async function account(request: APIRequestContext, testInfo: TestInfo) {
  const signup = await request.post(`${WORKER}/${ROOT}/end-users/signup`, {
    headers: { "cf-connecting-ip": `198.19.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}` },
    data: { email: `i18n-${testInfo.project.name}-${crypto.randomUUID()}@example.test`, password: "browser-test-password", display_name: "Offline Member" },
  });
  expect(signup.status()).toBe(201);
  const session = await signup.json() as Session;
  const headers = { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id };
  const create = async (url: string, data: object) => {
    const made = await request.post(url, { headers, data });
    expect(made.status(), await made.text()).toBe(201);
    return (await made.json() as { id: string }).id;
  };
  const space = await create(`${WORKER}/${ROOT}/spaces`, { name: "Offline Workspace" });
  const bot = await create(`${WORKER}/${space}/projects`, { name: "Offline Bot" });
  const thread = await create(`${WORKER}/${space}/threads`, { project_id: bot, title: "Offline thread" });
  const chat = await create(`${WORKER}/${space}/sessions`, { thread_id: thread });
  await create(`${WORKER}/${space}/sessions/${chat}/messages`, { role: "user", content: "Keep this for the train" });
  return { session, path: `${SHELL}/p/${SLUG}/bots/${bot}/chats/${thread}` };
}

async function signIn(page: Page, session: Session) {
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value),
    { key: `naelao_product_session:${ROOT}`, value: JSON.stringify(session) });
}

const cached = (page: Page) => page.evaluate(() => localStorage.getItem("naelao_offline_chats"));

test("D22.M6.3: an offline reload shows the cached chat read-only, with a banner", async ({ page, context, request, browserName }, testInfo) => {
  test.skip(browserName !== "chromium", "Offline emulation reaches the service worker in Chromium only");
  const { session, path } = await account(request, testInfo);
  await signIn(page, session);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("log").getByText("Keep this for the train")).toBeVisible({ timeout: 60_000 });
  // Registered at app start, without anyone turning alerts on.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(() => cached(page)).toContain("Keep this for the train");
  expect(await cached(page)).not.toContain(session.session_token);

  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("read-only");
  await expect(page.getByText("Keep this for the train")).toBeVisible();
  await expect(page.locator("textarea, input")).toHaveCount(0);
});

test("D22.M6.3: a message sent with no network is kept, and the person is told", async ({ page, context, request }, testInfo) => {
  const { session, path } = await account(request, testInfo);
  await signIn(page, session);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("log").getByText("Keep this for the train")).toBeVisible({ timeout: 60_000 });
  const composer = page.locator("textarea:visible");
  await context.setOffline(true);
  await composer.fill("Written in a tunnel");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const outbox = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("naelao_outbox:")).map((key) => localStorage.getItem(key)).join());
  await expect.poll(outbox).toContain("Written in a tunnel");
  // The person is told: the words stay on screen with a reason.
  await expect(page.getByRole("alert").first()).toBeVisible();
});

test("D22.M6.3: the cached chats are removed when another account signs in", async ({ page, request }, testInfo) => {
  const first = await account(request, testInfo);
  await page.goto(`${SHELL}/p/${SLUG}/login`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.setItem("naelao_offline_chats", JSON.stringify({ owner: "s:someone-else", chats: [{ id: "x", title: "Theirs", messages: [{ role: "user", text: "private" }] }] })));
  const email = `switch-${testInfo.project.name}-${crypto.randomUUID()}@example.test`;
  const signup = await request.post(`${WORKER}/${ROOT}/end-users/signup`, {
    headers: { "cf-connecting-ip": `198.19.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}` },
    data: { email, password: "browser-test-password" },
  });
  expect(signup.status()).toBe(201);
  expect(first.session.end_user_id).toBeTruthy();
  await page.reload({ waitUntil: "networkidle" });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("browser-test-password");
  await page.getByRole("button", { name: /^(Sign|Log) in$/ }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  expect(await cached(page) ?? "").not.toContain("private");
});

// ---- D22.W10 ----

/** Text that is cut off with no ellipsis, or reaches past the screen. */
const clipped = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
  if (document.documentElement.scrollWidth > innerWidth + 1) found.push(`page is ${document.documentElement.scrollWidth}px wide`);
  for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || style.visibility === "hidden" || !el.textContent?.trim()) continue;
    // A strip that scrolls sideways holds what is past its edge.
    let scrolls = false;
    for (let up = el.parentElement; up && !scrolls; up = up.parentElement) scrolls = /auto|scroll/.test(getComputedStyle(up).overflowX) && up.scrollWidth > up.clientWidth + 1;
    if (scrolls || box.width <= 1) continue;
    const ownText = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim());
    if (ownText && (box.right > innerWidth + 1 || box.left < -1)) found.push(`off screen: ${name(el)}`);
    if (ownText && style.overflowX === "hidden" && style.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 1) found.push(`cut: ${name(el)}`);
    if ((el.tagName === "BUTTON" || el.tagName === "A") && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== "ellipsis" && style.display !== "inline") found.push(`overflows: ${name(el)}`);
  }
  return found;
});

test("D22.M6.1: the pseudo-locale renders without clipping at 360 px", async ({ page, context, request }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const { session, path } = await account(request, testInfo);
  await context.addCookies([{ name: "naelao_locale", value: "en-XA", url: SHELL }]);
  await signIn(page, session);
  for (const address of [path, `${SHELL}/p/${SLUG}/`, `${SHELL}/p/${SLUG}/approvals`]) {
    await page.goto(address, { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("lang", "en-XA");
    await expect(page.locator("#main, .n-side").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    // Approvals is worded by the catalog; most other screens are still written in English and do not grow here.
    if (address.endsWith("/approvals")) await expect(page.getByText("[", { exact: false }).filter({ visible: true }).first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`pseudo-${address.split("/").pop() || "home"}.png`) });
    expect.soft(await clipped(page), address).toEqual([]);
  }
});

test("D22.M6.1: Arabic reads right to left, with the sidebar mirrored", async ({ page, context, request }, testInfo) => {
  const { session, path } = await account(request, testInfo);
  await context.addCookies([{ name: "naelao_locale", value: "ar", url: SHELL }]);
  await signIn(page, session);
  // A phone shows the list of bots as its own screen, which is the home address.
  await page.goto(isPhone(page) ? `${SHELL}/p/${SLUG}/` : path, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  const side = page.locator(".n-side");
  await expect(side).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.screenshot({ path: testInfo.outputPath("arabic.png") });
  const width = page.viewportSize()!.width;
  const box = (await side.boundingBox())!;
  if (isPhone(page)) {
    // Rows start at the right.
    const icon = (await side.locator(".n-side-top").getByText("naelao").boundingBox())!;
    expect(icon.x + icon.width / 2).toBeGreaterThan(width / 2);
  } else {
    const main = (await page.locator("#main").boundingBox())!;
    expect(box.x).toBeGreaterThan(main.x);
    expect(width - (box.x + box.width)).toBeLessThanOrEqual(32);
  }
  // A name nobody translated still sits on the right, beside its picture.
  const gap = await side.locator(".n-side-space strong").evaluate((el) => {
    const text = document.createRange();
    text.selectNodeContents(el);
    return el.getBoundingClientRect().right - text.getBoundingClientRect().right;
  });
  expect.soft(gap).toBeLessThan(2);
  expect.soft(await clipped(page)).toEqual([]);
});
