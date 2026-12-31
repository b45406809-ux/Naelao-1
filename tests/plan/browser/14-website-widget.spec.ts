import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// D12.M8: the built widget on a customer's page. Naelao's side is served by fixture routes, so nothing is called.
test("D12.M8: the website chat opens, answers over a stream, fits the screen and has no serious accessibility problem", async ({ page }) => {
  const bundle = readFileSync(resolve(__dirname, "../../../apps/widget/dist/naelao-chat.js"), "utf8");
  let asked = "";
  const api = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };
  await page.route("https://shop.example.test/**", (route) => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html lang="en"><head><title>Shop</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Shop</h1></main>
<script>${bundle}</script><naelao-chat widget-id="wid_1" api-url="https://api.example.test"></naelao-chat></body></html>` }));
  await page.route("https://api.example.test/**", async (route) => {
    const request = route.request(), url = request.url();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: api });
    if (url.endsWith("/session")) return route.fulfill({ json: { token: "visitor" }, headers: api });
    if (url.endsWith("/messages") && request.method() === "POST") { asked = (request.postDataJSON() as { id: string }).id; return route.fulfill({ status: 202, json: {}, headers: api }); }
    const messages = asked ? [{ id: asked, role: "user", text: "Are you open?" }, { id: "out-1", role: "assistant", text: "Yes, until six." }] : [];
    if (url.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: `data: ${JSON.stringify({ messages })}\n\n`, headers: api });
    return route.fulfill({ json: { messages }, headers: api });
  });

  await page.goto("https://shop.example.test/");
  await page.getByRole("button", { name: "Open chat" }).click();
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill("Are you open?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Yes, until six.")).toBeVisible();

  const panel = await page.locator("naelao-chat .panel").boundingBox();
  const view = page.viewportSize()!;
  expect(panel!.x).toBeGreaterThanOrEqual(0);
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(view.width);
  expect(panel!.y + panel!.height).toBeLessThanOrEqual(view.height);
  if (view.width <= 480) expect(panel!.width).toBe(view.width);
  const serious = (await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  await box.press("Escape");
  await expect(page.getByRole("button", { name: "Open chat" })).toBeFocused();
});

// D22.M5.1 test 3: a 200-message conversation, then a reply streaming at 50 tokens a second, never blocks the page for
// 50 ms. The widget's stream sends whole replies today, so the token stream is fed to the element's own render path.
test("D12.M8 D22.M5.1: a 200-message conversation streaming at 50 tokens a second has no long task", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "long task timing is a Chromium API");
  const bundle = readFileSync(resolve(__dirname, "../../../apps/widget/dist/naelao-chat.js"), "utf8");
  await page.route("https://shop.example.test/**", (route) => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html lang="en"><head><title>Shop</title></head><body><script>${bundle}</script><naelao-chat></naelao-chat></body></html>` }));
  await page.goto("https://shop.example.test/");
  await page.getByRole("button", { name: "Open chat" }).click();

  const result = await page.evaluate(async () => {
    const chat = document.querySelector("naelao-chat") as unknown as {
      apply(update: { added: Array<{ id: string; role: string; content: string }>; replied: boolean; held: boolean }): boolean;
      renderMessages(): void; runStatus: string; streamingText: string; shadowRoot: ShadowRoot;
    };
    const long: number[] = [];
    const seen = new PerformanceObserver((list) => long.push(...list.getEntries().map((e) => e.duration)));
    seen.observe({ type: "longtask" });
    const tick = () => new Promise((done) => setTimeout(done, 20));
    const line = (i: number) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: `Message ${i}: **opening hours** are nine to six, Monday to Saturday.` });
    // Half arrive one at a time, as replies do; the rest at once, as history does.
    for (let i = 0; i < 100; i++) { chat.apply({ added: [line(i)], replied: true, held: false }); await tick(); }
    chat.apply({ added: Array.from({ length: 100 }, (_, i) => line(100 + i)), replied: true, held: false });
    chat.runStatus = "streaming";
    for (let i = 0; i < 250; i++) { chat.streamingText += "word "; chat.renderMessages(); await tick(); }
    long.push(...seen.takeRecords().map((e) => e.duration));
    seen.disconnect();
    const log = chat.shadowRoot.querySelector(".messages")!;
    return { long, rows: log.querySelectorAll(":scope > .msg-user, :scope > .msg-bot").length, tail: log.querySelector(".bot-bubble.streaming")?.textContent?.length };
  });

  expect(result.rows).toBe(200);
  expect(result.tail).toBe(1250);
  expect(result.long.filter((ms) => ms >= 50)).toEqual([]);
});
