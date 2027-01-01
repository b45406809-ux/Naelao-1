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
//   {"do":"expect_visible","role":"navigation","name":"Naelao"}  or {"do":"expect_visible","selector":"..."}
//   {"do":"expect_no_request","method":"POST","pattern":"/uploads"}  nothing like it left the page since its persona opened
//   {"do":"send_message","text":"Reply with the single word: ok"}   composer rule 4.3.1
//   {"do":"await_reply","timeout_ms":120000}                   a new assistant answer under the sent message, Stop gone
//   {"do":"http","method":"GET","path":"/health/dependencies","api":true,"expect_status":200}
//   {"do":"screenshot","name":"after-login"}
//   {"do":"offline"} / {"do":"online"}                          cuts and restores the browser's network
//   {"do":"upload","selector":"input[type=file]","name":"a.pdf","size":1024,"mime":"application/pdf"}
//   {"do":"sleep","ms":61000}                                    waits, for a rate-limit window to pass
//   {"do":"new_address","as":"NEW_EMAIL","tag":"j11"}           a plus-address of NAELAO_QA_INBOX, and NEW_EMAIL_PASSWORD / _NEW_PASSWORD
//   {"do":"mail_link","to":"NEW_EMAIL","kind":"email_verification"|"password_reset"|"space_invitation","save":"LINK",
//     "different_from":"OLD","peek":true}                        waits for the mail's link (peek: reads once, may save nothing)
//   {"do":"expect_no_new_mail","to":"NEW_EMAIL","kind":"...","same_as":"LINK","wait_ms":60000}
//   {"do":"open_link","from":"LINK"}                             opens a saved mail link
//   {"do":"click_until_status","role":"button","name":"Resend","pattern":"/resend","status":429,"max":6}
//   {"do":"expect_request","method":"POST","pattern":"/run$","body_contains":"\"effort\":\"high\""}
//   {"do":"expect_count","selector":".x","count":10} / {"do":"expect_disabled","role":"switch","name":"..."}
//   {"do":"stub","method":"GET","pattern":"/context-usage$","json":{},"after":{"method":"POST","pattern":"/compact$","json":{}}}
//                                                                the browser test answers in the server's place
//   {"do":"cut_stream"}                                          once reply text is streaming: network off, stream closed with an error
//   {"do":"expect_one_reply"}                                    one copy of the sent message with exactly one answer under it
//   {"do":"use_space","from":"NAELAO_QA_SPACE_ID"}               makes that Space the active one for this tab
//   {"do":"expect_row","has":"NAELAO_QA_INVITEE_EMAIL","text":"Viewer"} / {"do":"remove_member","has":"..."}
// "secret", "has", "from" (use_space) name a value saved by this run, else one in .env.qa-accounts, else one in the environment.
// A case may list "needs_env"; with one missing it is blocked, not run.
//
// Mail links. The runner cannot read mail. NAELAO_MAIL_LINK_CMD is a command (split on spaces, no shell) that is run as
//   <command> <recipient address> <email_verification|password_reset|space_invitation>
// and prints on stdout the link from the NEWEST mail of that kind to that address, exactly as the mail has it.
// It exits non-zero or prints nothing while there is none, and should return within 30 seconds.
// NAELAO_QA_INBOX is the mailbox the command reads; sign-ups use plus-addresses of it. A link is opened only when it is
// on the staging shell origin and on the page its kind belongs to. Addresses and tokens are left out of logs and results.
// (Screenshots stay under the gitignored artifacts/ and can show the test addresses.)
//
// Viewport: NAELAO_JOURNEY_VIEWPORT=<id from journeys.json> runs every case at that size (default desktop-chromium).
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { qaPassword, redact } from "./qa-accounts.mjs";

export const SHELL_ORIGIN = "https://naelao-shell-staging.pages.dev";
export const API_ORIGIN = "https://naelao-router-staging.crzzphillip.workers.dev";
const PERSONA_STATE = {
  owner_a: ".qa-storage-state/w0-signup-20261213T193625Z-1.json",
  owner_b: ".qa-storage-state/w0-owner-b-20261213T194000Z-1.json",
};
const PERSONA_ACCOUNT = { owner_a: "QA_ACCOUNT_1", owner_b: "QA_ACCOUNT_OWNER_B_1" };
// Only a signed-in page has the app's sidebar (apps/shell/src/ui/shell/Sidebar.tsx).
const signedInMark = (page) => page.getByRole("navigation", { name: "Naelao", exact: true }).first();

/**
 * A saved session can be revoked legitimately (J1.3 signs out, which advances the account's security
 * generation and ends every session). Sign in again through the real login form and save the fresh
 * state over the old file, so later cases start signed in. Passwords come only from the env file.
 */
export async function ensureSignedIn(page, context, { persona, statePath, secrets, origin = SHELL_ORIGIN }) {
  await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
  const signedIn = await signedInMark(page).waitFor({ state: "visible", timeout: 20000 }).then(() => true, () => false);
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
  const ok = await signedInMark(page).waitFor({ state: "visible", timeout: 60000 }).then(() => true, () => false);
  if (!ok) throw new Error(`persona_sign_in_failed:${persona}`);
  await context.storageState({ path: resolve(statePath) });
  return { refreshed: true };
}

const KNOWN = new Set(["persona", "viewport", "goto", "reload", "click", "fill", "press", "wait_hydrated", "expect_text",
  "expect_no_text", "expect_url", "expect_hidden", "expect_visible", "expect_no_request", "send_message", "await_reply", "http", "screenshot", "offline", "online", "upload",
  "sleep", "new_address", "mail_link", "expect_no_new_mail", "open_link", "click_until_status", "expect_request", "expect_count", "expect_disabled",
  "stub", "cut_stream", "expect_one_reply", "use_space", "expect_row", "remove_member"]);

const MAIL_PAGES = { email_verification: "verify-email", password_reset: "reset-password", space_invitation: "accept-invitation" };
const text = (value) => typeof value === "string" && value.length > 0;
// The fields each newer action cannot do without.
const NEEDS = {
  sleep: (a) => Number.isInteger(a.ms) && a.ms >= 0,
  new_address: (a) => text(a.as) && /^[a-z0-9-]{1,32}$/.test(a.tag ?? ""),
  mail_link: (a) => text(a.to) && text(a.save),
  expect_no_new_mail: (a) => text(a.to) && text(a.same_as),
  open_link: (a) => text(a.from),
  click_until_status: (a) => text(a.pattern) && Number.isInteger(a.status) && Number.isInteger(a.max) && a.max > 0,
  expect_request: (a) => text(a.pattern),
  expect_count: (a) => text(a.selector) && Number.isInteger(a.count),
  stub: (a) => text(a.pattern) && a.json !== undefined,
  use_space: (a) => text(a.from),
  expect_row: (a) => text(a.has) && text(a.text),
  remove_member: (a) => text(a.has),
};

/** `local+tag@domain` of the test mailbox; any tag it already has is replaced. */
export function plusAddress(inbox, tag) {
  const m = /^([^@+\s]+)(?:\+[^@\s]*)?@([^@\s]+\.[^@\s]+)$/.exec(String(inbox ?? "").trim());
  if (!m) throw new Error("qa_inbox_invalid");
  return `${m[1]}+${tag}@${m[2]}`;
}

/** The link as it may be opened: on the shell's own origin and on the page its kind belongs to. Errors never quote it. */
export function checkMailLink(link, kind, origin = SHELL_ORIGIN) {
  let url;
  try { url = new URL(String(link).trim()); } catch { throw new Error(`mail_link_invalid:${kind}`); }
  if (url.origin !== new URL(origin).origin || !url.pathname.endsWith(`/${MAIL_PAGES[kind]}`)) throw new Error(`mail_link_refused:${kind} (another origin or page)`);
  return url.href;
}

/** Runs the mail reader. "" means no such mail yet. */
export function readMailLink(command, address, kind) {
  const [program, ...args] = String(command).trim().split(/\s+/);
  return new Promise((done, fail) => execFile(program, [...args, address, kind], { timeout: 40000 }, (error, stdout) => {
    // A number is the command's own exit status; anything else means it could not be run or was stopped.
    if (error && typeof error.code !== "number") return fail(new Error("mail_reader_failed"));
    done(error ? "" : stdout.trim());
  }));
}

/** Takes the run's private values and any link token out of a line of text. */
export function makeScrubber(values) {
  return (line) => values().filter((v) => typeof v === "string" && v.length > 5).sort((a, b) => b.length - a.length)
    .reduce((out, value) => out.split(value).join("[redacted]"), String(line)).replace(/(token=)[^&\s"']+/gi, "$1[redacted]");
}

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
    if (NEEDS[a.do] && !NEEDS[a.do](a)) return `action_${i}_${a.do}_invalid`;
    if ((a.do === "mail_link" || a.do === "expect_no_new_mail") && !Object.hasOwn(MAIL_PAGES, a.kind)) return `action_${i}_mail_kind_unknown`;
    if (a.do === "upload" && (!a.selector || typeof a.name !== "string" || !Number.isInteger(a.size) || a.size < 0)) return `action_${i}_upload_invalid`;
    if (a.do === "expect_no_request" && (typeof a.pattern !== "string" || !a.pattern)) return `action_${i}_pattern_missing`;
    if (a.nth !== undefined && a.nth !== "last" && !(Number.isInteger(a.nth) && a.nth >= 0)) return `action_${i}_nth_invalid`;
  }
  return null;
}

// The bot is still working while its status line shows "is thinking" or a plan step
// ("<bot> · Ran Delegate · step 4"); only text without either is a settled reply.
export function isSettledReply(after) {
  return Boolean(after) && !/is thinking|· step \d+/i.test(after);
}

/**
 * Runs in the page. `reply` is the answer bubbles under the message just sent, empty while the Stop button shows;
 * `notices` is whatever the chat column says from that message on.
 */
function readReply({ prompt, seen }) {
  const log = [...document.querySelectorAll(".n-msgs")].pop();
  const rows = log ? [...log.querySelectorAll(".n-msg")] : [];
  const at = rows.findLastIndex((row) => row.querySelector(".n-said")?.innerText.trim() === prompt);
  // No new row: a refused send is taken back out of the log, and the reason shows outside it.
  if (at < 0 || seen.includes(rows[at].id)) return { reply: "", notices: [...(log?.parentElement.querySelectorAll(".n-note") ?? [])].filter((note) => !log.contains(note)).map((note) => note.innerText).join("\n") };
  const column = log.parentElement.innerText;
  const reply = document.querySelector('button[aria-label="Stop"]') ? ""
    : rows.slice(at + 1).map((row) => row.querySelector(".n-bubble")?.innerText.trim() ?? "").filter(Boolean).join("\n");
  return { reply, notices: column.slice(column.lastIndexOf(prompt) + prompt.length) };
}

/** Runs in the page before its own code: remembers each event stream so the test can cut a live one. */
function watchStreams() {
  const Real = window.EventSource;
  window.__qaStreams = [];
  window.EventSource = class extends Real {
    constructor(url, init) {
      super(url, init);
      const seen = { stream: this, text: false, over: false };
      this.addEventListener("message", (event) => {
        try { const data = JSON.parse(event.data); if (data.type === "delta" && data.content) seen.text = true; if (data.type === "done" || data.type === "error") seen.over = true; } catch { /* not a frame */ }
      });
      window.__qaStreams.push(seen);
    }
  };
}

/** Runs in the page: copies of the sent message, and answers under the last one. */
function countReplies(prompt) {
  const rows = [...([...document.querySelectorAll(".n-msgs")].pop()?.querySelectorAll(".n-msg") ?? [])];
  const mine = rows.map((row, i) => row.querySelector(".n-said")?.innerText.trim() === prompt ? i : -1).filter((i) => i >= 0);
  const answers = mine.length ? rows.slice(mine.at(-1) + 1).filter((row) => row.querySelector(".n-bubble")?.innerText.trim()).length : 0;
  return { sent: mine.length, answers, running: Boolean(document.querySelector('button[aria-label="Stop"]')) };
}

export async function runCase({ journey, case: item }, { now = () => new Date(), origin = SHELL_ORIGIN, viewport: startViewport } = {}) {
  if (!Array.isArray(item.actions)) {
    return { status: "blocked", evidence: "staging-live", assertions: [],
      error: item.requires ? `requires ${item.requires.wave ?? ""}: ${item.requires.reason ?? ""}`.trim() : "no machine-readable actions" };
  }
  const invalid = validateActions(item.actions);
  if (invalid) return { status: "failed", evidence: "local", assertions: [], error: invalid };

  const secrets = readEnvFile();
  const missing = (item.needs_env ?? []).filter((name) => !secrets[name] && !process.env[name]);
  if (missing.length) return { status: "blocked", evidence: "staging-live", assertions: [], error: `needs environment: ${missing.join(", ")}` };

  const { chromium } = createRequire(import.meta.url)("playwright");
  const stamp = now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const runDir = resolve(join("artifacts", "e2e", `journey-${item.id}`, stamp));
  mkdirSync(runDir, { recursive: true });
  // Values this run makes (addresses, passwords, mail links), then the env file, then the environment.
  const vars = {};
  const value = (name) => vars[name] ?? secrets[name] ?? process.env[name];
  const used = new Set();
  const need = (name) => { const found = value(name); if (!text(found)) throw new Error(`secret_missing:${name}`); used.add(found); return found; };
  const scrub = makeScrubber(() => [...used, ...Object.values(vars), ...Object.values(secrets), process.env.NAELAO_QA_INBOX]);
  const log = (entry) => appendFileSync(join(runDir, "run.jsonl"), scrub(JSON.stringify(redact({ at: new Date().toISOString(), ...entry }))) + "\n");
  const assertions = [];
  const browser = await chromium.launch();
  let context = null, page = null, viewport = startViewport ?? registerViewport(process.env.NAELAO_JOURNEY_VIEWPORT || undefined);
  const consoleErrors = [];
  let requests = [];
  const open = async (persona) => {
    if (context) await context.close();
    const state = PERSONA_STATE[persona];
    if (state && !existsSync(state)) throw new Error(`persona_state_missing:${persona}`);
    // A service worker would answer around the routes and stream watch that a fault case sets up.
    const faults = item.actions.some((a) => a.do === "stub" || a.do === "cut_stream");
    context = await browser.newContext({ ...(state ? { storageState: resolve(state) } : {}), viewport, deviceScaleFactor: 1, ...(faults ? { serviceWorkers: "block" } : {}) });
    if (item.actions.some((a) => a.do === "cut_stream")) await context.addInitScript(watchStreams);
    page = await context.newPage();
    requests = [];
    page.on("request", (r) => requests.push({ method: r.method(), path: new URL(r.url()).pathname, body: r.postData() ?? "" }));
    page.on("response", (r) => { if (r.status() === 403 && /\/stream$/.test(new URL(r.url()).pathname)) page.__streamRefused = true; });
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
  const check = (name, ok, detail) => { assertions.push({ step, name, ok, ...(detail === undefined ? {} : { detail }) }); };
  // Nothing private leaves in a result, whichever step wrote it.
  const clean = () => assertions.map((a) => ({ ...a, name: scrub(a.name), ...(a.detail === undefined ? {} : { detail: scrub(a.detail) }) }));
  const mail = async (a) => {
    const command = process.env.NAELAO_MAIL_LINK_CMD;
    if (!command) throw new Error("secret_missing:NAELAO_MAIL_LINK_CMD");
    const link = await readMailLink(command, need(a.to), a.kind);
    return link ? checkMailLink(link, a.kind, origin) : "";
  };
  const memberRow = async (name) => {
    const who = need(name);
    // A long list is paged and gets a search field.
    const find = page.getByPlaceholder("Find someone").first();
    if (await find.isVisible().catch(() => false)) await find.fill(who);
    return page.locator(".n-row").filter({ hasText: who }).first();
  };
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
          const typed = typeof a.secret === "string" ? need(a.secret) : a.value;
          if (typeof typed !== "string") throw new Error("secret_missing:value");
          await page.locator(a.selector).first().fill(typed, { timeout: a.timeout_ms ?? 30000 });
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
        case "expect_visible": {
          const ok = await locate(a).waitFor({ state: "visible", timeout: a.timeout_ms ?? 30000 }).then(() => true, () => false);
          const name = `visible: ${a.role ?? ""} ${a.name ?? a.text ?? a.selector}`.replace("  ", " ");
          assertions.push({ step, name, ok });
          if (!ok) throw new Error(`expect_visible_failed:${a.name ?? a.text ?? a.selector}`);
          break;
        }
        case "expect_no_request": {
          await page.waitForTimeout(a.settle_ms ?? 1500);
          const re = new RegExp(a.pattern);
          const sent = requests.find((r) => (!a.method || r.method === a.method) && re.test(r.path));
          assertions.push({ step, name: `no request: ${a.method ?? "any"} ${a.pattern}`, ok: !sent, ...(sent ? { detail: `${sent.method} ${sent.path}` } : {}) });
          if (sent) throw new Error(`expect_no_request_failed:${a.pattern}`);
          break;
        }
        case "send_message": {
          const box = page.locator(".n-compose textarea").first();
          // A phone shows one side of a session at a time.
          const chat = page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name: "Chat", exact: true });
          await box.or(chat).first().waitFor({ state: "attached", timeout: 30000 });
          if (!(await box.isVisible()) && await chat.isVisible()) await chat.click();
          await box.waitFor({ state: "visible", timeout: 30000 });
          // Let the chat's history arrive, so an earlier run's same message is not taken for this one.
          await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
          page.__seen = await page.locator(".n-msg[id]").evaluateAll((rows) => rows.map((row) => row.id));
          await box.fill(a.text);
          await box.press("Enter");
          page.__lastPrompt = a.text;
          page.__sentAt = Date.now();
          break;
        }
        case "await_reply": {
          const sentAt = page.__sentAt ?? Date.now();
          let after = "", settled = 0, failure = "";
          while (Date.now() - sentAt < (a.timeout_ms ?? 120000)) {
            const chat = await page.evaluate(readReply, { prompt: page.__lastPrompt ?? "", seen: page.__seen ?? [] }).catch(() => ({ reply: "", notices: "" }));
            const failed = /(Agent run failed|run failed|something went wrong|could not be verified|temporarily unavailable).*/i.exec(chat.notices);
            if (failed) { failure = failed[0].slice(0, 200); break; }
            after = chat.reply;
            settled = isSettledReply(after) ? settled + 1 : 0;
            if (settled >= 2) break;
            await page.waitForTimeout(2000);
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
        case "sleep": await page.waitForTimeout(a.ms); break;
        case "new_address": {
          const unique = `${a.tag}-${stamp.toLowerCase()}-${Math.random().toString(36).slice(2, 6)}`;
          vars[a.as] = plusAddress(process.env.NAELAO_QA_INBOX, unique);
          vars[`${a.as}_PASSWORD`] = qaPassword();
          vars[`${a.as}_NEW_PASSWORD`] = qaPassword();
          break;
        }
        case "mail_link": {
          const started = Date.now(), limit = a.timeout_ms ?? 120000;
          let link = "";
          for (;;) {
            link = await mail(a);
            if (a.peek || (link && link !== vars[a.different_from])) break;
            if (Date.now() - started >= limit) break;
            await page.waitForTimeout(Math.min(5000, Math.max(100, limit / 10)));
          }
          vars[a.save] = link;
          if (a.peek) break;
          const ok = Boolean(link) && link !== vars[a.different_from];
          check(`${a.different_from ? "newer " : ""}${a.kind} mail arrived with its link`, ok);
          if (!ok) throw new Error(`mail_link_not_received:${a.kind}`);
          break;
        }
        case "expect_no_new_mail": {
          await page.waitForTimeout(a.wait_ms ?? 60000);
          const ok = (await mail(a)) === need(a.same_as);
          check(`no newer ${a.kind} mail after ${Math.round((a.wait_ms ?? 60000) / 1000)}s`, ok);
          if (!ok) throw new Error(`expect_no_new_mail_failed:${a.kind}`);
          break;
        }
        case "open_link": await page.goto(need(a.from), { waitUntil: "domcontentloaded", timeout: 60000 }); break;
        case "click_until_status": {
          const re = new RegExp(a.pattern), seen = [];
          while (seen.length < a.max && seen.at(-1) !== a.status) {
            const [response] = await Promise.all([
              page.waitForResponse((r) => r.request().method() !== "OPTIONS" && re.test(new URL(r.url()).pathname), { timeout: a.timeout_ms ?? 30000 }),
              locate(a).click({ timeout: a.timeout_ms ?? 30000 }),
            ]);
            seen.push(response.status());
          }
          const ok = seen.at(-1) === a.status;
          check(`${a.pattern} answers ${a.status} within ${a.max} clicks`, ok, seen.join(","));
          if (!ok) throw new Error(`status_not_seen:${a.status}`);
          break;
        }
        case "expect_request": {
          const re = new RegExp(a.pattern), until = Date.now() + (a.timeout_ms ?? 10000);
          const match = () => requests.find((r) => r.method !== "OPTIONS" && (!a.method || r.method === a.method) && re.test(r.path) && (!a.body_contains || r.body.includes(a.body_contains)));
          while (!match() && Date.now() < until) await page.waitForTimeout(200);
          const ok = Boolean(match());
          check(`request sent: ${a.method ?? "any"} ${a.pattern}${a.body_contains ? ` with ${a.body_contains}` : ""}`, ok);
          if (!ok) throw new Error(`expect_request_failed:${a.pattern}`);
          break;
        }
        case "expect_count": {
          const all = page.locator(a.selector), until = Date.now() + (a.timeout_ms ?? 30000);
          while ((await all.count()) !== a.count && Date.now() < until) await page.waitForTimeout(500);
          const got = await all.count();
          check(`${a.count} of ${a.selector}`, got === a.count, String(got));
          if (got !== a.count) throw new Error(`expect_count_failed:${a.selector} (${got})`);
          break;
        }
        case "expect_disabled": {
          const ok = await locate(a).waitFor({ state: "visible", timeout: a.timeout_ms ?? 30000 }).then(() => locate(a).isDisabled(), () => false);
          check(`disabled: ${a.name ?? a.selector ?? a.text}`, ok);
          if (!ok) throw new Error(`expect_disabled_failed:${a.name ?? a.selector ?? a.text}`);
          break;
        }
        case "stub": {
          const re = new RegExp(a.pattern);
          let changed = false;
          if (a.after) page.on("request", (r) => { if (r.method() === a.after.method && new RegExp(a.after.pattern).test(new URL(r.url()).pathname)) changed = true; });
          await page.route((url) => re.test(url.pathname), (route) => a.method && route.request().method() !== a.method ? route.fallback()
            : route.fulfill({ status: a.status ?? 200, headers: { "access-control-allow-origin": "*" }, json: changed ? a.after.json : a.json }));
          check(`stubbed by the test (not the server): ${a.method ?? "any"} ${a.pattern}`, true);
          break;
        }
        case "cut_stream": {
          // A plan without live streaming gets 403 on the stream and polls instead; the network is then cut
          // while the reply is still running, and the check name says which of the two paths was exercised.
          const deadline = Date.now() + (a.timeout_ms ?? 60000);
          let path = null;
          while (!path && Date.now() < deadline) {
            if (await page.evaluate(() => { const last = window.__qaStreams?.at(-1); return Boolean(last && last.text && !last.over); })) path = "stream";
            else if (page.__streamRefused && await page.locator('button[aria-label="Stop"]').count()) path = "poll";
            else await page.waitForTimeout(50);
          }
          check(path === "poll" ? "reply was running when cut (no live streaming on this plan, polling only)" : "reply text was streaming when cut", Boolean(path));
          if (!path) throw new Error(page.__streamRefused ? "stream_refused_reply_already_done" : "stream_not_caught");
          await context.setOffline(true);
          if (path === "stream") await page.evaluate(() => { const { stream } = window.__qaStreams.at(-1); stream.close(); stream.dispatchEvent(new Event("error")); });
          break;
        }
        case "expect_one_reply": {
          const prompt = page.__lastPrompt ?? "";
          await page.waitForFunction((sent) => [...document.querySelectorAll(".n-said")].some((row) => row.innerText.trim() === sent), prompt, { timeout: a.timeout_ms ?? 30000 }).catch(() => {});
          // A second copy arrives late, if it arrives.
          await page.waitForTimeout(a.settle_ms ?? 3000);
          const got = await page.evaluate(countReplies, prompt);
          const ok = got.sent === 1 && got.answers === 1 && !got.running;
          check("one message and one reply", ok, `${got.sent} sent, ${got.answers} answers`);
          if (!ok) throw new Error(`expect_one_reply_failed (${got.sent} sent, ${got.answers} answers)`);
          break;
        }
        case "use_space": {
          const id = need(a.from);
          const ok = await page.waitForFunction((space) => {
            const key = Object.keys(localStorage).find((k) => k.startsWith("naelao_product_session:"));
            if (key) sessionStorage.setItem(`naelao:active-space:${key.slice(key.indexOf(":") + 1)}`, JSON.stringify({ id: space, name: null }));
            return Boolean(key);
          }, id, { timeout: 30000 }).then(() => true, () => false);
          if (!ok) throw new Error("use_space_needs_a_signed_in_page");
          break;
        }
        case "expect_row": {
          const row = await memberRow(a.has);
          const ok = await row.getByText(a.text, { exact: true }).first().waitFor({ state: "visible", timeout: a.timeout_ms ?? 30000 }).then(() => true, () => false);
          check(`row of ${a.has} shows ${a.text}`, ok);
          if (!ok) throw new Error(`expect_row_failed:${a.text}`);
          break;
        }
        case "remove_member": {
          const row = await memberRow(a.has);
          await row.getByRole("button", { name: /^More for / }).click({ timeout: 30000 });
          await page.getByRole("menuitem", { name: "Remove", exact: true }).click({ timeout: 30000 });
          await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click({ timeout: 30000 });
          const ok = await row.waitFor({ state: "detached", timeout: 30000 }).then(() => true, () => false);
          check(`${a.has} removed`, ok);
          if (!ok) throw new Error("remove_member_failed");
          break;
        }
        default: throw new Error(`action_unknown:${a.do}`);
      }
      log({ case: item.id, step, do: a.do, ok: true });
    }
    if (page) await page.screenshot({ path: join(runDir, "final.png") }).catch(() => {});
    return { status: "passed", evidence: "staging-live", assertions: clean(), error: null };
  } catch (error) {
    const message = scrub(String(error?.message ?? error).split("\n")[0]).slice(0, 300);
    log({ case: item.id, step, ok: false, error: message, consoleErrors: consoleErrors.slice(0, 5) });
    if (page) await page.screenshot({ path: join(runDir, `error-step-${step}.png`) }).catch(() => {});
    return { status: "failed", evidence: "staging-live", assertions: clean(), error: `step ${step} (${item.actions[step]?.do}): ${message}` };
  } finally {
    await browser.close();
  }
}
