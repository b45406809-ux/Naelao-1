#!/usr/bin/env node
// Staging browser signup driver (master spec 4.2). Creates throwaway QA accounts through the
// real signup UI, skips email verification, saves per-account storage state and records the
// outcome. Staging only; refuses any other origin.
//
// Usage:
//   node scripts/qa/browser/signup.mjs --suite w0-signup --count 1 [--domain example.com]
//
// Writes credentials ONLY to the gitignored .env.qa-accounts and storage state ONLY to the
// gitignored .qa-storage-state/. Never prints a password. Screenshots and a run log go to
// artifacts/e2e/<suite>/<timestamp>/ (gitignored).
import { createRequire } from "node:module";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
import { qaAddress, qaPassword, redact, envBlock, QA_ADDRESS_DOMAIN, QA_FALLBACK_DOMAIN } from "./qa-accounts.mjs";

const ORIGIN = "https://naelao-shell-staging.pages.dev";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const suite = arg("suite", "");
const count = Number(arg("count", "1"));
const domain = arg("domain", QA_ADDRESS_DOMAIN);
const label = arg("label", "");
if (!suite) throw new Error("--suite is required");
if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error("--count must be 1-5");
if (![QA_ADDRESS_DOMAIN, QA_FALLBACK_DOMAIN].includes(domain)) throw new Error("--domain must be example.com or example.invalid");

const when = new Date();
const stamp = when.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const runDir = resolve(join("artifacts", "e2e", suite, stamp));
const stateDir = resolve(".qa-storage-state");
mkdirSync(runDir, { recursive: true });
mkdirSync(stateDir, { recursive: true });
const logPath = join(runDir, "run.jsonl");
const log = (entry) => appendFileSync(logPath, JSON.stringify(redact({ at: new Date().toISOString(), ...entry })) + "\n");

const browser = await chromium.launch();
const results = [];
try {
  for (let n = 1; n <= count; n++) {
    const email = qaAddress({ suite, when, n, domain });
    const password = qaPassword();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
    const shot = (name) => page.screenshot({ path: join(runDir, `${n}-${name}.png`) });
    let outcome = "unknown";
    let detail = "";
    try {
      await page.goto(`${ORIGIN}/signup`, { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.locator("#signup-password").waitFor({ timeout: 60000 });
      // Hydration: the submit stays disabled until the form is ready (master spec 4.3.6).
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === "Create account");
        return b && !b.disabled;
      }, null, { timeout: 60000 });
      await page.locator("#signup-name").fill(`QA ${suite} ${n}`);
      await page.locator("#signup-email").fill(email);
      await page.locator("#signup-password").fill(password);
      await shot("before-submit");
      await page.getByRole("button", { name: "Create account", exact: true }).click();
      // Success = leaving /signup. Failure = the page stays and shows an error.
      await page.waitForURL((u) => !u.pathname.startsWith("/signup"), { timeout: 60000 }).then(
        () => { outcome = "signed-up"; },
        async () => {
          outcome = "not-redirected";
          detail = (await page.locator("[role=alert], .error, [data-error]").allInnerTexts().catch(() => [])).join(" | ").slice(0, 300);
        },
      );
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      if (outcome === "signed-up") {
        // Wait for the signed-in app shell, not the loading splash (master spec 4.3.3).
        const shell = await page.getByText("Dashboard", { exact: true }).first()
          .waitFor({ state: "visible", timeout: 90000 }).then(() => true, () => false);
        if (!shell) { outcome = "shell-not-ready"; detail = `url=${new URL(page.url()).pathname}`; }
      }
      if (outcome === "signed-up" || outcome === "shell-not-ready") {
        // Credentials are kept as soon as the account exists, so a later check cannot orphan it.
        const envPath = resolve(".env.qa-accounts");
        if (!existsSync(envPath)) writeFileSync(envPath, "");
        appendFileSync(envPath, envBlock(label ? `${label}_${n}` : String(n), { email, password }));
      }
      await shot(outcome);
      if (outcome === "signed-up") {
        await context.storageState({ path: join(stateDir, `${suite}-${stamp}-${n}.json`) });
        // Email banner is expected; it is not verified (master spec 4.2, owner 2026-12-13).
        // Email verification is intentionally not performed (owner instruction 2026-12-13).
      }
    } catch (error) {
      outcome = "error";
      detail = String(error?.message ?? error).split("\n")[0].slice(0, 300);
      await shot("error").catch(() => {});
    }
    log({ suite, n, email, outcome, detail, url: page.url(), consoleErrors: consoleErrors.slice(0, 5) });
    results.push({ n, email, outcome, detail });
    await context.close();
  }
} finally {
  await browser.close();
}
// Print only addresses and outcomes, never passwords.
console.log(JSON.stringify({ suite, runDir, results }, null, 1));
