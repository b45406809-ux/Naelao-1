import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { checkMailLink, ensureSignedIn, isSettledReply, makeScrubber, plusAddress, readEnvFile, readMailLink, registerViewport, runCase, validateActions } from "./journey-adapter-staging.mjs";

test("validateActions accepts the vocabulary and rejects unknown or incomplete steps", () => {
  assert.equal(validateActions([{ do: "persona", name: "owner_a" }, { do: "goto", path: "/" }]), null);
  assert.equal(validateActions([]), "actions_missing");
  assert.equal(validateActions([{ do: "teleport" }]), "action_0_unknown");
  assert.equal(validateActions([{ do: "click", role: "button", name: "Bots", nth: "last" }]), null);
  assert.equal(validateActions([{ do: "click", text: "x", nth: -1 }]), "action_0_nth_invalid");
  assert.equal(validateActions([{ do: "fill", selector: "#x" }]), "action_0_fill_value_missing");
  assert.equal(validateActions([{ do: "goto", path: "https://evil.example" }]), "action_0_goto_path_invalid");
  assert.equal(validateActions([{ do: "persona", name: "admin" }]), "action_0_persona_unknown");
});

test("a case without actions is blocked with its recorded owning wave", async () => {
  const out = await runCase({ journey: { id: "J9" }, case: { id: "J9.1", requires: { wave: "W7", reason: "dash account" } } });
  assert.equal(out.status, "blocked");
  assert.match(out.error, /W7: dash account/);
});

test("an invalid action list fails locally without launching a browser", async () => {
  const out = await runCase({ journey: { id: "J1" }, case: { id: "J1.x", actions: [{ do: "nope" }] } });
  assert.deepEqual([out.status, out.evidence, out.error], ["failed", "local", "action_0_unknown"]);
});

test("readEnvFile parses KEY=value lines only", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-env-"));
  const file = join(dir, "env");
  writeFileSync(file, "# comment\nQA_A=1\nlower=no\nQA_B=x=y\n");
  assert.deepEqual(readEnvFile(file), { QA_A: "1", QA_B: "x=y" });
  assert.deepEqual(readEnvFile(join(dir, "missing")), {});
});

test("every register case has actions or a recorded owning-wave dependency", () => {
  const register = JSON.parse(readFileSync("docs/quality/journeys.json", "utf8"));
  for (const journey of register.journeys) for (const item of journey.cases) {
    if (item.actions) assert.equal(validateActions(item.actions), null, item.id);
    else assert.match(item.requires?.wave ?? "", /^W[0-9]$/, item.id);
  }
});

function fakeBrowser({ dashboardAfter }) {
  const events = [];
  let visits = 0;
  const page = {
    goto: async (url) => { events.push(["goto", new URL(url).pathname]); visits += 1; },
    evaluate: async () => events.push(["clear-storage"]),
    locator: (selector) => ({ first: () => ({ fill: async (value) => events.push(["fill", selector, value === "pw" ? "<password>" : value]) }) }),
    // Only the app's sidebar says someone is signed in; no text on a page does.
    getByRole: (role, { name }) => ({ first: () => ({
      waitFor: async () => { if (role !== "navigation" || name !== "Naelao" || visits < dashboardAfter || events.at(-1)?.[0] === "goto" && events.at(-1)[1] === "/login") throw new Error("hidden"); },
      click: async () => { events.push(["click", name]); visits = dashboardAfter; },
    }) }),
  };
  const context = { clearCookies: async () => events.push(["clear-cookies"]), storageState: async ({ path }) => events.push(["save", path.endsWith("state.json")]) };
  return { page, context, events };
}

test("ensureSignedIn keeps a live session and re-signs-in through the form when it was revoked", async () => {
  const secrets = { QA_ACCOUNT_1_EMAIL: "a@example.com", QA_ACCOUNT_1_PASSWORD: "pw" };
  const live = fakeBrowser({ dashboardAfter: 1 });
  assert.deepEqual(await ensureSignedIn(live.page, live.context, { persona: "owner_a", statePath: "state.json", secrets, origin: "https://shell.test" }), { refreshed: false });
  assert.deepEqual(live.events, [["goto", "/"]]);

  const revoked = fakeBrowser({ dashboardAfter: 99 });
  assert.deepEqual(await ensureSignedIn(revoked.page, revoked.context, { persona: "owner_a", statePath: "state.json", secrets, origin: "https://shell.test" }), { refreshed: true });
  assert.deepEqual(revoked.events.map((e) => e[0]), ["goto", "clear-cookies", "clear-storage", "goto", "fill", "fill", "click", "save"]);
  assert.deepEqual(revoked.events[5], ["fill", "#login-password", "<password>"]);
  await assert.rejects(ensureSignedIn(fakeBrowser({ dashboardAfter: 99 }).page, revoked.context,
    { persona: "owner_b", statePath: "state.json", secrets, origin: "https://shell.test" }), /persona_credentials_missing:owner_b/);
});

test("isSettledReply treats a plan-step status line as still working", () => {
  assert.equal(isSettledReply(""), false);
  assert.equal(isSettledReply("w0-j01 bot is thinking"), false);
  // Observed 2026-12-14: the old check passed on this line while the run was still on step 4.
  assert.equal(isSettledReply("Copy\nw0-j01 bot is ran Delegate · step 4\nGLM 5.3 Flash"), false);
  assert.equal(isSettledReply("w0-j01 bot · Ran Delegate · step 4"), false);
  assert.equal(isSettledReply("All three commands ran successfully: 5 42 81\nCopy\nGLM 5.3 Flash"), true);
});

test("D22.W2: the viewport of a run comes from journeys.json", () => {
  assert.deepEqual(registerViewport("mobile-chromium"), { width: 360, height: 780 });
  assert.deepEqual(registerViewport(undefined), { width: 1280, height: 800 });
  assert.throws(() => registerViewport("watch"), /viewport_unknown/);
});

test("offline, online and upload are accepted and need their fields", () => {
  assert.equal(validateActions([{ do: "offline" }, { do: "online" }, { do: "upload", selector: "input[type=file]", name: "a.txt", size: 3 }]), null);
  assert.equal(validateActions([{ do: "upload", selector: "input" }]), "action_0_upload_invalid");
});

test("offline, online and upload drive a real page", async (t) => {
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(
    '<p id="s">online</p><input type="file"><p id="f"></p><script>addEventListener("offline",()=>s.textContent="gone");addEventListener("online",()=>s.textContent="back");document.querySelector("input").onchange=(e)=>f.textContent=e.target.files[0].name+" "+e.target.files[0].size</script>'));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const cwd = process.cwd();
  process.chdir(mkdtempSync(join(tmpdir(), "qa-run-"))); // the adapter writes artifacts/ under the working folder
  try {
    const out = await runCase({ journey: { id: "J3" }, case: { id: "J3.local", actions: [
      { do: "goto", path: "/" }, { do: "offline" }, { do: "expect_text", text: "gone", timeout_ms: 5000 },
      { do: "online" }, { do: "expect_text", text: "back", timeout_ms: 5000 },
      { do: "upload", selector: "input[type=file]", name: "a.txt", size: 3 }, { do: "expect_text", text: "a.txt 3", timeout_ms: 5000 },
    ] } }, { origin: `http://127.0.0.1:${server.address().port}`, viewport: { width: 360, height: 780 } });
    if (/Executable doesn't exist|Cannot find module/.test(out.error ?? "")) return t.skip("no browser installed");
    assert.equal(out.error, null);
    assert.equal(out.status, "passed");
  } catch (error) {
    if (/Executable doesn't exist|Cannot find module/.test(String(error))) return t.skip("no browser installed");
    throw error;
  } finally {
    process.chdir(cwd);
    server.close();
  }
});

/** Runs actions against one local page. Returns null where no browser is installed. */
async function runOnPage(t, html, actions) {
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const cwd = process.cwd();
  process.chdir(mkdtempSync(join(tmpdir(), "qa-run-")));
  try {
    const out = await runCase({ journey: { id: "J3" }, case: { id: "J3.local", actions: [{ do: "goto", path: "/" }, ...actions] } },
      { origin: `http://127.0.0.1:${server.address().port}`, viewport: { width: 1280, height: 800 } });
    if (/Executable doesn't exist|Cannot find module/.test(out.error ?? "")) { t.skip("no browser installed"); return null; }
    return out;
  } catch (error) {
    if (/Executable doesn't exist|Cannot find module/.test(String(error))) { t.skip("no browser installed"); return null; }
    throw error;
  } finally {
    process.chdir(cwd);
    server.closeAllConnections();
    server.close();
  }
}

// The chat as apps/shell/src/ui draws it: a message log, the composer under it, and a canvas with its own words.
const chatPage = (reply) => `<div class="n-msgs"><div class="n-msg" id="m1"><div class="n-said">ping</div></div><div class="n-msg" id="m2"><div class="n-bubble">old answer</div></div></div>
<form class="n-compose"><textarea></textarea></form><aside>Canvas words</aside>
<script>document.querySelector("textarea").onkeydown=(e)=>{if(e.key!=="Enter")return;e.preventDefault();const log=document.querySelector(".n-msgs");
log.insertAdjacentHTML("beforeend",'<div class="n-msg" id="m3"><div class="n-said">'+e.target.value+'</div></div>');e.target.value="";${reply}};</script>`;

test("await_reply needs a new answer in the chat, not words elsewhere or an earlier answer", async (t) => {
  const actions = [{ do: "send_message", text: "ping" }, { do: "await_reply", timeout_ms: 8000 }];
  const silent = await runOnPage(t, chatPage(""), actions);
  if (!silent) return;
  assert.equal(silent.status, "failed");
  assert.match(silent.error, /reply_timeout/);
  const answered = await runOnPage(t, chatPage(`log.insertAdjacentHTML("beforeend",'<div class="n-msg" id="m4"><div class="n-bubble">pong</div></div>')`), actions);
  assert.equal(answered.error, null);
  assert.equal(answered.assertions[0].detail, "pong");
  // While the Stop button shows, the reply is still being written.
  const streaming = await runOnPage(t, chatPage(`log.insertAdjacentHTML("beforeend",'<div class="n-msg" id="m4"><div class="n-bubble">po</div></div>');document.body.insertAdjacentHTML("beforeend",'<button aria-label="Stop">x</button>')`), actions);
  assert.match(streaming.error, /reply_timeout/);
  const broken = await runOnPage(t, chatPage(`log.insertAdjacentHTML("afterend",'<p class="n-note">The run failed</p>')`), actions);
  assert.match(broken.error, /reply_failed/);
  // A send the server refused: the app takes the message back out of the chat and says why under it.
  const refused = await runOnPage(t, chatPage(`document.getElementById("m3").remove();log.insertAdjacentHTML("afterend",'<div class="n-note bad">The included model connection is temporarily unavailable.</div>')`), actions);
  assert.match(refused.error, /reply_failed/);
});

test("expect_visible and expect_no_request check controls by role and what the page sent", async (t) => {
  assert.equal(validateActions([{ do: "expect_no_request" }]), "action_0_pattern_missing");
  const html = `<nav aria-label="Naelao">n</nav><button onclick="fetch('/x/uploads',{method:'POST'})">Attach</button>`;
  const quiet = await runOnPage(t, html, [{ do: "expect_visible", role: "navigation", name: "Naelao" }, { do: "expect_no_request", method: "POST", pattern: "/uploads" }]);
  if (!quiet) return;
  assert.equal(quiet.error, null);
  assert.equal(quiet.assertions.length, 2);
  const sent = await runOnPage(t, html, [{ do: "click", role: "button", name: "Attach" }, { do: "expect_no_request", method: "POST", pattern: "/uploads" }]);
  assert.match(sent.error, /expect_no_request_failed/);
  const missing = await runOnPage(t, html, [{ do: "expect_visible", role: "button", name: "Sign out", timeout_ms: 1000 }]);
  assert.match(missing.error, /expect_visible_failed/);
});

test("new actions are accepted with their fields and refused without them", () => {
  const good = [
    { do: "new_address", as: "NEW_EMAIL", tag: "j11" },
    { do: "mail_link", to: "NEW_EMAIL", kind: "email_verification", save: "LINK" },
    { do: "expect_no_new_mail", to: "NEW_EMAIL", kind: "email_verification", same_as: "LINK" },
    { do: "open_link", from: "LINK" },
    { do: "click_until_status", role: "button", name: "Resend", pattern: "/resend", status: 429, max: 6 },
    { do: "sleep", ms: 10 },
    { do: "use_space", from: "NAELAO_QA_SPACE_ID" },
    { do: "expect_row", has: "NAELAO_QA_INVITEE_EMAIL", text: "Viewer" },
    { do: "remove_member", has: "NAELAO_QA_INVITEE_EMAIL" },
    { do: "expect_request", method: "POST", pattern: "/run$", body_contains: "x" },
    { do: "expect_count", selector: ".a", count: 10 },
    { do: "expect_disabled", role: "switch", name: "x" },
    { do: "stub", method: "GET", pattern: "/u$", json: {} },
    { do: "cut_stream" },
    { do: "expect_one_reply" },
  ];
  assert.equal(validateActions(good), null);
  for (const [action, error] of [
    [{ do: "new_address" }, "action_0_new_address_invalid"],
    [{ do: "mail_link", to: "A", kind: "newsletter", save: "B" }, "action_0_mail_kind_unknown"],
    [{ do: "open_link" }, "action_0_open_link_invalid"],
    [{ do: "click_until_status", name: "x", pattern: "/x" }, "action_0_click_until_status_invalid"],
    [{ do: "stub", pattern: "/u" }, "action_0_stub_invalid"],
    [{ do: "expect_count", selector: ".a" }, "action_0_expect_count_invalid"],
  ]) assert.equal(validateActions([action]), error);
});

test("plusAddress makes a plus-address of the inbox and replaces an older tag", () => {
  assert.equal(plusAddress("inbox@example.com", "j11-abc"), "inbox+j11-abc@example.com");
  assert.equal(plusAddress("inbox+old@example.com", "x"), "inbox+x@example.com");
  assert.throws(() => plusAddress("nonsense", "x"), /qa_inbox_invalid/);
});

test("a mail link is opened only on the shell origin and on the page its kind belongs to", () => {
  const origin = "https://shell.test";
  assert.equal(checkMailLink(" https://shell.test/verify-email#token=abc\n", "email_verification", origin), "https://shell.test/verify-email#token=abc");
  assert.ok(checkMailLink("https://shell.test/p/x/reset-password#token=a", "password_reset", origin));
  assert.ok(checkMailLink("https://shell.test/accept-invitation#token=a", "space_invitation", origin));
  for (const bad of ["https://evil.test/verify-email#token=a", "http://shell.test/verify-email#token=a", "https://shell.test.evil.test/verify-email", "https://shell.test/login#token=a", "not a url"])
    assert.throws(() => checkMailLink(bad, "email_verification", origin), /mail_link_(refused|invalid)/);
  try { checkMailLink("https://evil.test/verify-email#token=SECRET", "email_verification", origin); } catch (e) { assert.doesNotMatch(e.message, /SECRET/); }
});

test("the scrubber hides addresses, links and tokens", () => {
  const scrub = makeScrubber(() => ["inbox+j11@example.com", "inbox@example.com"]);
  assert.equal(scrub("sent to inbox+j11@example.com at https://s.test/x#token=abc123"), "sent to [redacted] at https://s.test/x#token=[redacted]");
});

function mailCommand(body) {
  const dir = mkdtempSync(join(tmpdir(), "qa-mail-"));
  const file = join(dir, "reader.mjs");
  writeFileSync(file, body);
  return `${process.execPath} ${file}`;
}

test("readMailLink gives the command the address and kind, and reads nothing as no mail yet", async () => {
  const echo = mailCommand("console.log('https://s.test/?to=' + process.argv[2] + '&kind=' + process.argv[3])");
  assert.equal(await readMailLink(echo, "a+b@example.com", "password_reset"), "https://s.test/?to=a+b@example.com&kind=password_reset");
  assert.equal(await readMailLink(mailCommand("process.exit(1)"), "a@example.com", "password_reset"), "");
});

/** Runs actions against a local server with the given handler and env. */
async function runOnServer(t, handler, actions, { env = {}, item = {} } = {}) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cwd = process.cwd();
  process.chdir(mkdtempSync(join(tmpdir(), "qa-run-")));
  const before = { ...process.env };
  Object.assign(process.env, typeof env === "function" ? env(origin) : env);
  try {
    // Without the browser package the adapter throws instead of reporting.
    const out = await runCase({ journey: { id: "J1" }, case: { id: "J1.local", actions, ...item } }, { origin, viewport: { width: 1280, height: 800 } })
      .catch((error) => { if (error.code !== "MODULE_NOT_FOUND") throw error; return { error: error.message }; });
    if (/Executable doesn't exist|Cannot find module/.test(out.error ?? "")) { t.skip("no browser installed"); return null; }
    return out;
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    process.chdir(cwd);
    server.closeAllConnections();
    server.close();
  }
}
const htmlHandler = (html) => (_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html);

test("a case whose environment is missing is blocked, not failed", async () => {
  delete process.env.QA_TEST_ABSENT;
  const out = await runCase({ journey: { id: "J1" }, case: { id: "J1.x", needs_env: ["QA_TEST_ABSENT"], actions: [{ do: "goto", path: "/" }] } });
  assert.equal(out.status, "blocked");
  assert.match(out.error, /QA_TEST_ABSENT/);
});

test("sign-up address, mail link and open_link drive a page, and nothing private is reported", async (t) => {
  const html = `<input id="e"><button onclick="document.body.dataset.to=e.value">Send</button><p id="o"></p><script>o.textContent=location.pathname+location.hash</script>`;
  const actions = [
    { do: "goto", path: "/" }, { do: "new_address", as: "NEW_EMAIL", tag: "j11" }, { do: "fill", selector: "#e", secret: "NEW_EMAIL" },
    { do: "mail_link", to: "NEW_EMAIL", kind: "email_verification", save: "LINK", timeout_ms: 5000 },
    { do: "expect_no_new_mail", to: "NEW_EMAIL", kind: "email_verification", same_as: "LINK", wait_ms: 100 },
    { do: "open_link", from: "LINK" }, { do: "expect_text", text: "/verify-email#token=t1", timeout_ms: 5000 },
  ];
  const ok = await runOnServer(t, htmlHandler(html), actions, { env: (origin) => ({ NAELAO_QA_INBOX: "inbox@example.com", NAELAO_MAIL_LINK_CMD: mailCommand(`console.log('${origin}/verify-email#token=t1')`) }) });
  if (!ok) return;
  assert.equal(ok.error, null);
  const foreign = await runOnServer(t, htmlHandler(html), actions, { env: { NAELAO_QA_INBOX: "inbox@example.com", NAELAO_MAIL_LINK_CMD: mailCommand("console.log('https://evil.test/verify-email#token=t1')") } });
  assert.match(foreign.error, /mail_link_refused/);
  // The link must be a newer one when the case says so.
  const stale = await runOnServer(t, htmlHandler(html), [...actions.slice(0, 4), { do: "mail_link", to: "NEW_EMAIL", kind: "email_verification", save: "NEXT", different_from: "LINK", timeout_ms: 1500 }],
    { env: (origin) => ({ NAELAO_QA_INBOX: "inbox@example.com", NAELAO_MAIL_LINK_CMD: mailCommand(`console.log('${origin}/verify-email#token=t1')`) }) });
  assert.match(stale.error, /mail_link_not_received/);
  assert.doesNotMatch(JSON.stringify([ok, foreign, stale]), /inbox\+|token=t1/);
});

test("click_until_status, expect_request, expect_disabled, expect_count and stub see what the page does", async (t) => {
  let hits = 0;
  const html = `<button onclick="fetch('/resend',{method:'POST',body:JSON.stringify({effort:'high'})})">Resend</button><button role="switch" aria-label="Own key" disabled></button><i class="a"></i><i class="a"></i><p id="u"></p>
    <button onclick="fetch('/usage').then(r=>r.json()).then(j=>u.textContent='full '+j.percent_full)">Read</button><button onclick="fetch('/compact',{method:'POST'})">Compact</button>`;
  const handler = (req, res) => req.url === "/resend" ? res.writeHead(++hits > 2 ? 429 : 200).end("{}") : res.writeHead(200, { "content-type": "text/html" }).end(html);
  const out = await runOnServer(t, handler, [
    { do: "stub", method: "GET", pattern: "/usage$", json: { percent_full: 75 }, after: { method: "POST", pattern: "/compact$", json: { percent_full: 10 } } },
    { do: "stub", method: "POST", pattern: "/compact$", json: { ok: true } },
    { do: "goto", path: "/" },
    { do: "click_until_status", role: "button", name: "Resend", pattern: "/resend", status: 429, max: 5 },
    { do: "expect_request", method: "POST", pattern: "/resend", body_contains: "\"effort\":\"high\"" },
    { do: "expect_disabled", role: "switch", name: "Own key" },
    { do: "expect_count", selector: ".a", count: 2 },
    { do: "click", role: "button", name: "Read" }, { do: "expect_text", text: "full 75", timeout_ms: 5000 },
    { do: "click", role: "button", name: "Compact" }, { do: "expect_request", method: "POST", pattern: "/compact$" },
    { do: "click", role: "button", name: "Read" }, { do: "expect_text", text: "full 10", timeout_ms: 5000 },
  ]);
  if (!out) return;
  assert.equal(out.error, null);
  assert.equal(hits, 3);
  const never = await runOnServer(t, htmlHandler(html), [{ do: "goto", path: "/" }, { do: "click_until_status", role: "button", name: "Resend", pattern: "/resend", status: 429, max: 2 }]);
  assert.match(never.error, /status_not_seen/);
});

// A chat that reads its answer from an event stream and falls back to polling when the stream errors.
const streamPage = (onError) => `<div class="n-msgs"></div><form class="n-compose"><textarea></textarea></form>
<script>document.querySelector("textarea").onkeydown=(e)=>{if(e.key!=="Enter")return;e.preventDefault();const log=document.querySelector(".n-msgs");
log.insertAdjacentHTML("beforeend",'<div class="n-msg" id="m1"><div class="n-said">'+e.target.value+'</div></div>');e.target.value="";
document.body.insertAdjacentHTML("beforeend",'<button aria-label="Stop">x</button>');
const show=(text,id)=>log.insertAdjacentHTML("beforeend",'<div class="n-msg" id="'+id+'"><div class="n-bubble">'+text+'</div></div>');
const done=()=>document.querySelector('[aria-label="Stop"]')?.remove();
const es=new EventSource("/stream");es.onmessage=()=>{};
es.onerror=()=>{es.close();const t=setInterval(()=>fetch("/poll").then(r=>r.text()).then(a=>{clearInterval(t);${onError}}).catch(()=>{}),200)};};</script>`;
const streamHandler = (html, { delta = true } = {}) => (req, res) => {
  if (req.url === "/stream") { res.writeHead(200, { "content-type": "text/event-stream" }); if (delta) res.write('data: {"type":"delta","content":"one"}\n\n'); return; }
  if (req.url === "/poll") return res.writeHead(200).end("one two");
  res.writeHead(200, { "content-type": "text/html" }).end(html);
};

test("cut_stream drops a live reply and expect_one_reply counts the answers", async (t) => {
  const actions = [{ do: "goto", path: "/" }, { do: "send_message", text: "count" }, { do: "cut_stream", timeout_ms: 5000 }, { do: "sleep", ms: 300 },
    { do: "online" }, { do: "await_reply", timeout_ms: 15000 }, { do: "expect_one_reply" }];
  const good = await runOnServer(t, streamHandler(streamPage(`show(a,"m2");done()`)), actions);
  if (!good) return;
  assert.equal(good.error, null);
  const doubled = await runOnServer(t, streamHandler(streamPage(`show(a,"m2");show(a,"m3");done()`)), actions);
  assert.match(doubled.error, /expect_one_reply_failed/);
  const quiet = await runOnServer(t, streamHandler(streamPage(`done()`), { delta: false }), actions.slice(0, 2).concat({ do: "cut_stream", timeout_ms: 1500 }));
  assert.match(quiet.error, /stream_not_caught/);
  // A plan without streaming: the stream is refused, so the cut lands while the page polls.
  const polled = streamHandler(streamPage(`show(a,"m2");done()`));
  let polls = 0;
  const free = await runOnServer(t, (req, res) => req.url === "/stream" ? res.writeHead(403).end("{}")
    : req.url === "/poll" && ++polls < 8 ? req.socket.destroy() : polled(req, res), actions);
  assert.equal(free.error, null);
  assert.ok(free.assertions.some((a) => JSON.stringify(a).includes("polling only")));
});

test("use_space, expect_row and remove_member work on a members list", async (t) => {
  const html = `<div class="n-row"><span>invitee@example.com</span><span>Viewer</span><button aria-label="More for Invitee" onclick="document.querySelector('[role=menu]').hidden=false">...</button></div>
<div role="menu" hidden><button role="menuitem" onclick="ask.hidden=false">Remove</button></div><div id="ask" role="dialog" hidden><button onclick="document.querySelector('.n-row').remove();ask.remove();document.querySelector('[role=menu]').remove()">Remove</button></div>
<p id="s"></p><script>localStorage.setItem("naelao_product_session:prod","{}");s.textContent="space "+sessionStorage.getItem("naelao:active-space:prod")</script>`;
  const out = await runOnServer(t, htmlHandler(html), [
    { do: "goto", path: "/" }, { do: "use_space", from: "QA_TEST_SPACE" }, { do: "reload" }, { do: "expect_text", text: "sp-1", timeout_ms: 5000 },
    { do: "expect_row", has: "QA_TEST_INVITEE", text: "Viewer" }, { do: "remove_member", has: "QA_TEST_INVITEE" },
  ], { env: { QA_TEST_SPACE: "sp-1", QA_TEST_INVITEE: "invitee@example.com" } });
  if (!out) return;
  assert.equal(out.error, null);
});
