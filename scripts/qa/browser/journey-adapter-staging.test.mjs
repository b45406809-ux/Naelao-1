import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { ensureSignedIn, isSettledReply, readEnvFile, registerViewport, runCase, validateActions } from "./journey-adapter-staging.mjs";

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
    getByText: () => ({ first: () => ({ waitFor: async () => { if (visits < dashboardAfter || events.at(-1)?.[0] === "goto" && events.at(-1)[1] === "/login") throw new Error("hidden"); } }) }),
    locator: (selector) => ({ first: () => ({ fill: async (value) => events.push(["fill", selector, value === "pw" ? "<password>" : value]) }) }),
    getByRole: (role, { name }) => ({ first: () => ({ click: async () => { events.push(["click", name]); visits = dashboardAfter; } }) }),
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
