#!/usr/bin/env node
// Journey J01 (master spec 4.5): signup -> first Space -> first bot -> first chat -> reply shown.
// Staging-live T2 run through the real UI. Model output is not judged; the run must reach a
// terminal, explained state. Uses a saved signed-in session from scripts/qa/browser/signup.mjs.
//
// Usage: node scripts/qa/browser/journey-j01.mjs --state .qa-storage-state/<file>.json --suite w0-j01
import { createRequire } from "node:module";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { redact } from "./qa-accounts.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const ORIGIN = "https://naelao-shell-staging.pages.dev";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const statePath = arg("state");
const suite = arg("suite", "w0-j01");
const spaceName = arg("space", `W0 lab ${suite}`);
if (!statePath) throw new Error("--state is required");

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const runDir = resolve(join("artifacts", "e2e", suite, stamp));
mkdirSync(runDir, { recursive: true });
const logPath = join(runDir, "run.jsonl");
const log = (entry) => appendFileSync(logPath, JSON.stringify(redact({ at: new Date().toISOString(), ...entry })) + "\n");

const browser = await chromium.launch();
const context = await browser.newContext({ storageState: resolve(statePath), viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) });
const controls = () => page.evaluate(() => ({
  url: location.pathname,
  inputs: [...document.querySelectorAll("input,textarea,select")].filter((e) => e.offsetParent).map((e) => ({ tag: e.tagName, type: e.type, ph: e.placeholder, aria: e.getAttribute("aria-label") })),
  buttons: [...document.querySelectorAll("button,[role=button],a")].filter((e) => e.offsetParent).map((b) => (b.innerText || b.getAttribute("aria-label") || "").trim()).filter(Boolean).slice(0, 40),
}));

let stage = "start";
try {
  stage = "open-shell";
  await page.goto(`${ORIGIN}/discover`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.getByText("Dashboard", { exact: true }).first().waitFor({ state: "visible", timeout: 90000 });
  log({ stage, ok: true });

  stage = "create-space";
  // First-Space dialog only appears for an account with no Space yet (master spec 4.2: reuse
  // the existing QA Space rather than creating volume). Log which path ran.
  const firstSpace = await page.getByRole("button", { name: "Create a Space", exact: true }).waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  if (firstSpace) {
    await page.getByRole("button", { name: "Create a Space", exact: true }).click();
    await page.getByPlaceholder("What is this Space for?").fill(spaceName);
    await shot("01-create-space");
    await page.getByRole("button", { name: "Create Space", exact: true }).click();
    await page.waitForTimeout(4000);
  }
  log({ stage, ok: true, path: firstSpace ? "created-first-space" : "reused-existing-space", spaceName: firstSpace ? spaceName : null, url: new URL(page.url()).pathname });
  await shot("02-after-create-space");

  stage = "open-bots";
  // The sidebar's Bots control comes first in the DOM; Discover also has a "Bots" tab.
  await page.getByRole("button", { name: "Bots", exact: true }).first().click();
  await page.waitForTimeout(3000);
  await shot("03-bots");
  log({ stage, ok: true, controls: await controls() });

  stage = "hire-bot";
  // Tiny, fixed job text keeps any model call to the minimum (master spec N5, Part 3.3.5).
  await page.getByRole("button", { name: "Hire a bot", exact: true }).click();
  await page.getByLabel("Bot name", { exact: true }).fill(`${suite} bot`);
  await page.getByLabel("Job", { exact: true }).fill("Reply in one short sentence.");
  await shot("04-hire-bot");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForTimeout(5000);
  await shot("05-after-continue");
  stage = "hire-bot-apps";
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForTimeout(4000);
  await shot("06-review");
  log({ stage, ok: true, controls: await controls() });

  stage = "create-bot";
  await page.getByRole("button", { name: "Create Bot", exact: true }).click();
  await page.waitForTimeout(6000);
  await shot("07-after-create-bot");
  log({ stage, ok: true, url: new URL(page.url()).pathname, controls: await controls() });

  stage = "first-chat";
  await page.locator(`button[aria-label="${suite} bot"]`).first().click();
  await page.waitForTimeout(4000);
  await page.getByRole("button", { name: new RegExp(`Open chat with ${escapeRe(`${suite} bot`)}`) }).first().click();
  await page.waitForTimeout(5000);
  await shot("08-chat-open");
  log({ stage, ok: true, url: new URL(page.url()).pathname });

  stage = "send-message";
  // Composer rule (master spec 4.3.1): click the Message pill, then fill the visible textarea.
  await page.getByRole("button", { name: "Message", exact: true }).first().click().catch(() => {});
  const box = page.locator("textarea:visible").first();
  await box.waitFor({ state: "visible", timeout: 30000 });
  // One tiny prompt (master spec 3.3.5); its usage is read from the app's own usage rows later.
  const prompt = "Reply with the single word: ok";
  await box.fill(prompt);
  await page.keyboard.press("Enter");
  const sentAt = Date.now();
  log({ stage, ok: true, promptChars: prompt.length });

  stage = "await-reply";
  // Terminal state: the prompt appears in the chat and some text follows it, or the bounded wait
  // ends. Either way the chat text after the prompt is logged (no secrets are on this page).
  let afterPrompt = "";
  let failureText = "";
  let settledPolls = 0;
  while (Date.now() - sentAt < 120000) {
    const text = await page.locator("main, body").first().innerText().catch(() => "");
    const idx = text.lastIndexOf(prompt);
    afterPrompt = idx >= 0 ? text.slice(idx + prompt.length).trim() : "";
    // The UI shows "<bot> is thinking" while a run is pending; that is not a reply.
    const thinking = /is thinking/i.test(afterPrompt);
    const failed = /Agent run failed|run failed|something went wrong|could not be verified|temporarily unavailable/i.test(afterPrompt);
    if (failed) { failureText = afterPrompt.slice(0, 300); break; }
    const hasReply = afterPrompt.length > 0 && !thinking && !afterPrompt.includes(prompt);
    settledPolls = hasReply ? settledPolls + 1 : 0;
    if (settledPolls >= 2) break;
    await page.waitForTimeout(3000);
  }
  const replied = settledPolls >= 2;
  await shot(replied ? "09-reply" : "09-no-reply");
  log({ stage, ok: replied, waitedMs: Date.now() - sentAt, afterPrompt: afterPrompt.slice(0, 300), failureText: failureText || undefined, url: new URL(page.url()).pathname });
  } catch (error) {
  log({ stage, ok: false, error: String(error?.message ?? error).split("\n")[0].slice(0, 300), url: new URL(page.url()).pathname, consoleErrors: consoleErrors.slice(0, 5) });
  await shot(`error-${stage}`).catch(() => {});
} finally {
  await browser.close();
}
console.log(JSON.stringify({ suite, runDir, lastStage: stage }, null, 1));
