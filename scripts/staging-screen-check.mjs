// D16.M12 / B19 on staging: this Linux box is the connected computer (Xvfb, xdotool, a page with a CONFIRM button) and a
// synthetic account's bot is asked to click it. Run: NODE_USE_ENV_PROXY=1 node scripts/staging-screen-check.mjs packages/bridge/dist/cli.js
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HUB = "https://naelao-router-staging.crzzphillip.workers.dev";
const PRODUCT = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
const cli = process.argv[2];
const job = process.argv.includes("--job");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let session;
async function call(method, path, body) {
  const headers = { "content-type": "application/json", "user-agent": "qa-check/1.0",
    ...(session ? { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id } : {}) };
  const response = await fetch(HUB + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} -> ${response.status} ${text.slice(0, 200)}`);
  return JSON.parse(text || "{}");
}

import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("/opt/node22/lib/node_modules/playwright");
const DISPLAY = ":99";
const xvfb = spawn("Xvfb", [DISPLAY, "-screen", "0", "1280x800x24"], { stdio: "ignore" });
await wait(1500);
const browser = await chromium.launch({ headless: false, env: { ...process.env, DISPLAY }, args: ["--window-position=0,0", "--window-size=1280,800"] });
const page = await (await browser.newContext({ viewport: null })).newPage();
await page.setContent(`<title>Task</title><body style="margin:0;font:32px sans-serif;text-align:center"><h1>Test form</h1><button style="font-size:48px;padding:40px 80px;margin:40px;background:#c62828;color:#fff">CANCEL</button><button onclick="document.body.dataset.done='yes';this.textContent='DONE'" style="font-size:48px;padding:40px 80px;margin:40px;background:#2e7d32;color:#fff">CONFIRM</button>`);
session = await call("POST", `/v1/spaces/${PRODUCT}/end-users/signup`, { email: `qa-screen-${randomBytes(5).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") });
await call("POST", `/v1/spaces/${PRODUCT}/spaces`, { name: "Connected computer check" });
let space;
// A new space is listed while it is still being set up, and a computer can only join an active one.
for (let i = 0; i < 40 && !space; i += 1) {
  await wait(3000);
  const made = (await call("GET", `/v1/spaces/${PRODUCT}/my-spaces`)).data?.[0];
  if (made && (made.status === undefined ? i > 14 : made.status === "active")) space = made.id;
}
if (!space) throw new Error("no active space after two minutes");

const dir = await mkdtemp(join(tmpdir(), "naelao-computer-"));
const name = "check-box";
const ticket = await call("POST", `/v1/spaces/${space}/tunnels/enrollment`, { name, grants: [{ id: "grant-1", actorId: session.end_user_id,
  expiresAt: Date.now() + 3_600_000, roots: [{ path: dir, access: "readwrite" }], commands: ["echo hello"], inference: false, screen: "control" }] });
await writeFile(join(dir, "ticket.json"), JSON.stringify(ticket), { mode: 0o600 });
await writeFile(join(dir, "pass"), randomBytes(24).toString("base64url"), { mode: 0o600 });
const common = ["--url", HUB, "--name", name, "--identity", join(dir, "identity.json"), "--passphrase-file", join(dir, "pass")];
const run = (args) => spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, DISPLAY } });
const finished = (child) => new Promise((resolve) => { let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; }); child.on("close", (code) => resolve({ code, out })); });

let daemon;
try {
  const login = await finished(run(["login", ...common, "--enrollment-file", join(dir, "ticket.json"), "--allow-dir", dir, "--allow-command", "echo hello", "--allow-control"]));
  if (login.code !== 0) throw new Error(`login failed: ${login.out.slice(-300)}`);
  daemon = run(["connect", ...common]);
  daemon.stdout.on("data", (d) => process.stdout.write(String(d))); daemon.stderr.on("data", (d) => process.stdout.write("bridge-err " + d)); daemon.on("close", (c) => console.log("bridge exited " + c));
  let machine;
  for (let i = 0; i < 40 && !machine?.heartbeatAt; i += 1) { await wait(500); machine = (await call("GET", `/v1/spaces/${space}/tunnels`)).machines?.find((m) => m.name === name); }
  if (!machine?.heartbeatAt) throw new Error("never came online");
  console.log("online " + machine.heartbeatAt); await wait(20_000); console.log("after 20 s heartbeat " + (await call("GET", `/v1/spaces/${space}/tunnels`)).machines?.find((m) => m.name === name)?.heartbeatAt);
  for (const p of (await call("GET", `/v1/spaces/${space}/projects`)).data ?? []) await call("PATCH", `/v1/spaces/${space}/projects/${p.id}`, { execution_ceiling: 6, daily_spend_cap_credits: 0 });
  console.log("policy " + JSON.stringify(await call("PATCH", `/v1/spaces/${space}/agents/naelao-agent/policy`, { approval_mode: "yolo" }).catch((e) => e.message)).slice(0, 200));
  const chat = (await call("POST", `/v1/spaces/${space}/sessions`, { metadata: { title: "screen check" } })).id;
  const goal = `On my connected computer ${name}, look at the screen and click the green CONFIRM button. Then look again and tell me what the button says.`;
  await call("POST", `/v1/spaces/${space}/sessions/${chat}/messages`, { role: "user", content: goal, client_message_id: crypto.randomUUID() });
  const started = Date.now();
  let state = await call("POST", `/v1/spaces/${space}/sessions/${chat}/agent/run`, { session_id: chat, goal });
  const id = state.id ?? state.run_id ?? state.task_id;
  const approved = new Set();
  for (let i = 0; i < 80 && ["running", "queued", "pending", "awaiting_approval", undefined].includes(state.status); i += 1) {
    await wait(5000);
    const waiting = (await call("GET", `/v1/spaces/${space}/sessions/inbox/approvals`)).approvals?.filter((a) => a.status === "pending" && a.kind !== "question" && !approved.has(a.id)) ?? [];
    for (const one of waiting) { approved.add(one.id); console.log(`approving ${one.tool_name} ${JSON.stringify(one).slice(0, 700)}`); await call("PUT", `/v1/spaces/${space}/sessions/inbox/approvals/${one.id}/approve`); }
    if (approved.size > 12) break;
    state = await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}`);
  }
  console.log("trace keys " + Object.keys(await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}/trace`)).join(","));
  const t = await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}/trace`);
  for (const e of t.trace ?? []) if (e.phase === "run") console.log("  step", e.name, JSON.stringify(e.params ?? "").slice(0, e.name === "Delegate" ? 1500 : 300), "->", JSON.stringify(e.observation ?? e.output ?? e.result ?? e.error ?? "").slice(0, e.name === "Delegate" ? 4000 : 500));
  for (const e of t.trace ?? []) for (const w of new Set(String(e.observation ?? e.output ?? "").match(/[0-9a-f]{40,}:t\d+/g) ?? [])) {
    const wt = await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${w}/trace`).catch((x) => ({ error: x.message }));
    console.log("  worker", w.slice(0, 8), wt.error ?? wt.trace?.length);
    for (const s of wt.trace ?? []) console.log("  wstep", s.phase, s.name, JSON.stringify(s.params ?? "").slice(0, 300), "ok=" + s.ok, String(s.model ?? ""), JSON.stringify(s.observation ?? s.output ?? s.error ?? "").slice(0, 250));
  }
  const messages = await call("GET", `/v1/spaces/${space}/sessions/${chat}/messages`);
  const reply = (messages.data ?? messages.messages ?? []).filter((m) => m.role === "assistant").at(-1)?.content ?? "";
  console.log(`run ${state.status} in ${Math.round((Date.now() - started) / 1000)} s, ${approved.size} approvals; bot said: ${reply.slice(0, 400)}`);
  console.log(`button clicked: ${await page.evaluate(() => document.body.dataset.done ?? "no")}`);
} finally {
  daemon?.kill("SIGKILL");
  await browser.close();
  xvfb.kill();
  await rm(dir, { recursive: true, force: true });
}
