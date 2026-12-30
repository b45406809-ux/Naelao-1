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
