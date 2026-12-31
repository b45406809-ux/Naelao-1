#!/usr/bin/env node
// Staging-live adapter for scripts/qa/run-journeys.mjs (master spec 4.5). It executes a case's
// machine-readable `actions` through the real shell UI with Playwright. A case without actions
// returns `blocked` with its recorded `requires` reason, so every case has an explicit outcome.
//
// Usage: node scripts/qa/run-journeys.mjs --journey J1 --adapter scripts/qa/browser/journey-adapter-staging.mjs \
//          --output artifacts/e2e/journeys/<UTC>/J1.jsonl
//
// Action vocabulary (one object per step; unknown actions fail the case):
//   {"do":"persona","name":"owner_a"|"owner_b"|"anonymous"}   new browser context per persona (4.2)
//   {"do":"viewport","width":390,"height":844}
//   {"do":"goto","path":"/login"}                              path on the staging shell origin
//   {"do":"reload"}
//   {"do":"click","role":"button","name":"Sign in"}            or {"do":"click","text":"Bots"}
//   {"do":"fill","selector":"#login-email","value":"..."}      or "secret":"QA_ACCOUNT_1_EMAIL"
//   {"do":"press","key":"Enter"}
//   {"do":"wait_hydrated"}                                      waits until no control is disabled for hydration
//   {"do":"expect_text","text":"Dashboard","timeout_ms":30000}
//   {"do":"expect_no_text","text":"Sign in"}
//   {"do":"expect_url","pattern":"/login"}
//   {"do":"expect_hidden","role":"button","name":"WhatsApp"}
//   {"do":"send_message","text":"Reply with the single word: ok"}   composer rule 4.3.1
//   {"do":"await_reply","timeout_ms":120000}                   settled assistant text, not "is thinking"
//   {"do":"http","method":"GET","path":"/health/dependencies","api":true,"expect_status":200}
//   {"do":"screenshot","name":"after-login"}
//   {"do":"offline"} / {"do":"online"}                          cuts and restores the browser's network
//   {"do":"upload","selector":"input[type=file]","name":"a.pdf","size":1024,"mime":"application/pdf"}
//
// Viewport: NAELAO_JOURNEY_VIEWPORT=<id from journeys.json> runs every case at that size (default desktop-chromium).
import { createRequire } from "node:module";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { redact } from "./qa-accounts.mjs";

export const SHELL_ORIGIN = "https://naelao-shell-staging.pages.dev";
export const API_ORIGIN = "https://naelao-router-staging.crzzphillip.workers.dev";
const PERSONA_STATE = {
  owner_a: ".qa-storage-state/w0-signup-20261213T193625Z-1.json",
  owner_b: ".qa-storage-state/w0-owner-b-20261213T194000Z-1.json",
};
const PERSONA_ACCOUNT = { owner_a: "QA_ACCOUNT_1", owner_b: "QA_ACCOUNT_OWNER_B_1" };
const SIGNED_IN = /^Dashboard$/;

/**
 * A saved session can be revoked legitimately (J1.3 signs out, which advances the account's security
 * generation and ends every session). Sign in again through the real login form and save the fresh
 * state over the old file, so later cases start signed in. Passwords come only from the env file.
 */
export async function ensureSignedIn(page, context, { persona, statePath, secrets, origin = SHELL_ORIGIN }) {
  await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
  const signedIn = await page.getByText(SIGNED_IN).first().waitFor({ state: "visible", timeout: 20000 }).then(() => true, () => false);
  if (signedIn) return { refreshed: false };
  const prefix = PERSONA_ACCOUNT[persona];
  const email = secrets[`${prefix}_EMAIL`], password = secrets[`${prefix}_PASSWORD`];
  if (!email || !password) throw new Error(`persona_credentials_missing:${persona}`);
  await context.clearCookies();
  await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* opaque origin */ } });
  await page.goto(origin + "/login", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator("#login-email").first().fill(email, { timeout: 30000 });
  await page.locator("#login-password").first().fill(password, { timeout: 30000 });
  await page.getByRole("button", { name: "Sign in", exact: true }).first().click({ timeout: 30000 });
  const ok = await page.getByText(SIGNED_IN).first().waitFor({ state: "visible", timeout: 60000 }).then(() => true, () => false);
  if (!ok) throw new Error(`persona_sign_in_failed:${persona}`);
  await context.storageState({ path: resolve(statePath) });
  return { refreshed: true };
}

const KNOWN = new Set(["persona", "viewport", "goto", "reload", "click", "fill", "press", "wait_hydrated", "expect_text",
  "expect_no_text", "expect_url", "expect_hidden", "send_message", "await_reply", "http", "screenshot", "offline", "online", "upload"]);

const REGISTER = new URL("../../../docs/quality/journeys.json", import.meta.url);

export function registerViewport(id = "desktop-chromium") {
  const found = JSON.parse(readFileSync(REGISTER, "utf8")).viewports.find((v) => v.id === id);
  if (!found) throw new Error(`viewport_unknown:${id}`);
  return { width: found.width, height: found.height };
}

/** Parse KEY=value lines; values are returned, never printed. */
export function readEnvFile(path = ".env.qa-accounts") {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Validate a case's action list without running it (used by tests and the register check). */
export function validateActions(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return "actions_missing";
  for (const [i, a] of actions.entries()) {
    if (!a || typeof a.do !== "string" || !KNOWN.has(a.do)) return `action_${i}_unknown`;
    if (a.do === "fill" && !a.selector) return `action_${i}_fill_selector_missing`;
    if (a.do === "fill" && typeof a.value !== "string" && typeof a.secret !== "string") return `action_${i}_fill_value_missing`;
    if (a.do === "goto" && (typeof a.path !== "string" || !a.path.startsWith("/"))) return `action_${i}_goto_path_invalid`;
    if (a.do === "persona" && !["owner_a", "owner_b", "anonymous"].includes(a.name)) return `action_${i}_persona_unknown`;
    if (a.do === "upload" && (!a.selector || typeof a.name !== "string" || !Number.isInteger(a.size) || a.size < 0)) return `action_${i}_upload_invalid`;
    if (a.nth !== undefined && a.nth !== "last" && !(Number.isInteger(a.nth) && a.nth >= 0)) return `action_${i}_nth_invalid`;
  }
  return null;
}

// The bot is still working while its status line shows "is thinking" or a plan step
// ("<bot> · Ran Delegate · step 4"); only text without either is a settled reply.
export function isSettledReply(after) {
  return Boolean(after) && !/is thinking|· step \d+/i.test(after);
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function runCase({ journey, case: item }, { now = () => new Date(), origin = SHELL_ORIGIN, viewport: startViewport } = {}) {
  if (!Array.isArray(item.actions)) {
    return { status: "blocked", evidence: "staging-live", assertions: [],
      error: item.requires ? `requires ${item.requires.wave ?? ""}: ${item.requires.reason ?? ""}`.trim() : "no machine-readable actions" };
  }
  const invalid = validateActions(item.actions);
  if (invalid) return { status: "failed", evidence: "local", assertions: [], error: invalid };

  const { chromium } = createRequire(import.meta.url)("playwright");
  const stamp = now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const runDir = resolve(join("artifacts", "e2e", `journey-${item.id}`, stamp));
  mkdirSync(runDir, { recursive: true });
  const log = (entry) => appendFileSync(join(runDir, "run.jsonl"), JSON.stringify(redact({ at: new Date().toISOString(), ...entry })) + "\n");
  const secrets = readEnvFile();
  const assertions = [];
  const browser = await chromium.launch();
  let context = null, page = null, viewport = startViewport ?? registerViewport(process.env.NAELAO_JOURNEY_VIEWPORT || undefined);
  const consoleErrors = [];
  const open = async (persona) => {
    if (context) await context.close();
    const state = PERSONA_STATE[persona];
    if (state && !existsSync(state)) throw new Error(`persona_state_missing:${persona}`);
    context = await browser.newContext({ ...(state ? { storageState: resolve(state) } : {}), viewport, deviceScaleFactor: 1 });
    page = await context.newPage();
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
    if (state) {
      const { refreshed } = await ensureSignedIn(page, context, { persona, statePath: state, secrets, origin });
      log({ persona, session_refreshed: refreshed });
    }
  };
  // `nth`: "last" or a 0-based index, for layouts that render the same control twice (phone tab bar + drawer).
  const pick = (all, a) => a.nth === "last" ? all.last() : Number.isInteger(a.nth) ? all.nth(a.nth) : all.first();
  const locate = (a) => pick(a.role ? page.getByRole(a.role, { name: a.name, exact: a.exact ?? true })
    : a.selector ? page.locator(a.selector) : page.getByText(a.text, { exact: a.exact ?? false }), a);
  let step = -1;
  try {
    for (const a of item.actions) {
      step += 1;
      if (!page && a.do !== "persona" && a.do !== "viewport" && a.do !== "http") await open("anonymous");
      switch (a.do) {
        case "persona": await open(a.name); break;
        case "viewport": viewport = { width: a.width, height: a.height }; if (page) await page.setViewportSize(viewport); break;
        case "goto": await page.goto(origin + a.path, { waitUntil: "domcontentloaded", timeout: 60000 }); break;
        case "reload": await page.reload({ waitUntil: "domcontentloaded" }); break;
        case "click": await locate(a).click({ timeout: a.timeout_ms ?? 30000 }); break;
        case "fill": {
          const value = typeof a.secret === "string" ? secrets[a.secret] : a.value;
          if (typeof value !== "string" || !value) throw new Error(`secret_missing:${a.secret ?? "value"}`);
          await page.locator(a.selector).first().fill(value, { timeout: a.timeout_ms ?? 30000 });
          break;
        }
        case "press": await page.keyboard.press(a.key); break;
        case "wait_hydrated":
          await page.waitForFunction(() => document.readyState === "complete" && ![...document.querySelectorAll("form button[type=submit]")].some((b) => b.disabled), null, { timeout: a.timeout_ms ?? 30000 }).catch(() => {});
          await page.waitForTimeout(500);
          break;
        case "expect_text": {
          const ok = await page.getByText(a.text, { exact: a.exact ?? false }).first().waitFor({ state: "visible", timeout: a.timeout_ms ?? 30000 }).then(() => true, () => false);
          assertions.push({ step, name: `text visible: ${a.text}`, ok });
          if (!ok) throw new Error(`expect_text_failed:${a.text}`);
          break;
        }
        case "expect_no_text": {
          await page.waitForTimeout(a.settle_ms ?? 1500);
          const ok = !(await page.getByText(a.text, { exact: a.exact ?? false }).first().isVisible().catch(() => false));
          assertions.push({ step, name: `text absent: ${a.text}`, ok });
          if (!ok) throw new Error(`expect_no_text_failed:${a.text}`);
          break;
        }
        case "expect_url": {
          const re = new RegExp(a.pattern);
          const ok = await page.waitForURL((u) => re.test(new URL(u).pathname), { timeout: a.timeout_ms ?? 30000 }).then(() => true, () => false);
          assertions.push({ step, name: `url matches ${a.pattern}`, ok, detail: new URL(page.url()).pathname });
          if (!ok) throw new Error(`expect_url_failed:${a.pattern}`);
          break;
        }
        case "expect_hidden": {
          await page.waitForTimeout(a.settle_ms ?? 1500);
          const ok = !(await locate(a).isVisible().catch(() => false));
          assertions.push({ step, name: `hidden: ${a.role ?? ""} ${a.name ?? a.text ?? a.selector}`.trim(), ok });
          if (!ok) throw new Error("expect_hidden_failed");
          break;
        }
        case "send_message": {
          await page.getByRole("button", { name: "Message", exact: true }).first().click().catch(() => {});
          const box = page.locator("textarea:visible").first();
          await box.waitFor({ state: "visible", timeout: 30000 });
          await box.fill(a.text);
          await page.keyboard.press("Enter");
          page.__lastPrompt = a.text;
          page.__sentAt = Date.now();
          break;
        }
        case "await_reply": {
          const prompt = page.__lastPrompt ?? "";
          const sentAt = page.__sentAt ?? Date.now();
          let after = "", settled = 0, failure = "";
          while (Date.now() - sentAt < (a.timeout_ms ?? 120000)) {
            const text = await page.locator("main, body").first().innerText().catch(() => "");
            const idx = text.lastIndexOf(prompt);
            after = idx >= 0 ? text.slice(idx + prompt.length).trim() : "";
            if (/Agent run failed|run failed|something went wrong|could not be verified|temporarily unavailable/i.test(after)) { failure = after.slice(0, 200); break; }
            settled = isSettledReply(after) ? settled + 1 : 0;
            if (settled >= 2) break;
            await page.waitForTimeout(3000);
          }
          const ok = settled >= 2;
          assertions.push({ step, name: "assistant reply settled", ok, detail: (failure || after).slice(0, 200) });
          if (!ok) throw new Error(failure ? "reply_failed" : "reply_timeout");
          break;
        }
        case "http": {
          const res = await fetch((a.api ? API_ORIGIN : origin) + a.path, { method: a.method ?? "GET", signal: AbortSignal.timeout(20000) });
          const body = await res.text();
          const ok = res.status === (a.expect_status ?? 200) && (!a.expect_body || body.includes(a.expect_body));
          assertions.push({ step, name: `${a.method ?? "GET"} ${a.path} → ${a.expect_status ?? 200}`, ok, detail: `${res.status} ${body.slice(0, 160)}` });
          if (!ok) throw new Error(`http_failed:${a.path}`);
          break;
        }
        case "screenshot": await page.screenshot({ path: join(runDir, `${a.name}.png`) }); break;
        case "offline": await context.setOffline(true); break;
        case "online": await context.setOffline(false); break;
        case "upload":
          await page.locator(a.selector).first().setInputFiles({ name: a.name, mimeType: a.mime ?? "text/plain", buffer: Buffer.alloc(a.size, "a") }, { timeout: a.timeout_ms ?? 30000 });
          break;
        default: throw new Error(`action_unknown:${a.do}`);
      }
      log({ case: item.id, step, do: a.do, ok: true });
    }
    if (page) await page.screenshot({ path: join(runDir, "final.png") }).catch(() => {});
    return { status: "passed", evidence: "staging-live", assertions, error: null };
  } catch (error) {
    const message = String(error?.message ?? error).split("\n")[0].slice(0, 300);
    log({ case: item.id, step, ok: false, error: message, consoleErrors: consoleErrors.slice(0, 5) });
    if (page) await page.screenshot({ path: join(runDir, `error-step-${step}.png`) }).catch(() => {});
    return { status: "failed", evidence: "staging-live", assertions, error: `step ${step} (${item.actions[step]?.do}): ${message}` };
  } finally {
    await browser.close();
  }
}
