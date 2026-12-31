// B19 (D16.8.9) on staging: 10 small computer-use tasks on local pages, this Linux box as the connected computer
// (Xvfb, xdotool, ImageMagick). Success is read from the page, never from the bot's claim alone. One fresh synthetic
// account per try. Records one JSON line per try; stops at --max-usd or when credits run out.
//
// Build the connector first (agent-sdk has no dist, so bundle it):
//   esbuild packages/bridge/src/cli.ts --bundle --platform=node --format=esm --outfile=/tmp/b19/bridge-cli.mjs \
//     --alias:@naelao/agent-sdk=./packages/agent-sdk/src/index.ts
// Run: NODE_USE_ENV_PROXY=1 node scripts/staging-b19-bench.mjs /tmp/b19/bridge-cli.mjs --tries 5 [--tasks click,type]
//      [--concurrency 3] [--max-usd 2] [--out /tmp/b19/results.jsonl]
import { spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HUB = "https://naelao-router-staging.crzzphillip.workers.dev";
const PRODUCT = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
const NAME = "check-box";
const { chromium } = createRequire(import.meta.url)("/opt/node22/lib/node_modules/playwright");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const cli = process.argv[2];
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const TRIES = Number(arg("tries", 5));
const CONCURRENCY = Math.min(3, Number(arg("concurrency", 3)));
const MAX_USD = Number(arg("max-usd", 2));
const OUT = arg("out", "/tmp/b19/results.jsonl");
if (!cli) throw new Error("usage: node scripts/staging-b19-bench.mjs <bridge-cli> [--tries n]");

// ── The ten tasks. Every page keeps what happened in window.r; `check` judges only that (and, for the two reading
// tasks, that the reply names the value the page shows). `make` returns fresh random values for each try.
const style = `<style>body{margin:0;padding:20px;font:28px sans-serif}button,input,select{font-size:28px;padding:12px 24px;margin:10px}input[type=checkbox],input[type=radio]{width:26px;height:26px}label{display:block;margin:14px}td,th{border:1px solid #999;padding:8px 24px}</style>`;
const page = (body, script = "") => `<!doctype html><title>Task</title>${style}<body>${body}<script>window.r={log:[]};${script}</script>`;
const state = (value) => JSON.stringify(value);

const TASKS = {
  click: () => ({
    goal: "click the green CONFIRM button.",
    html: page(`<h1>Test form</h1><button style="background:#c62828;color:#fff" onclick="r.log.push('cancel')">CANCEL</button><button style="background:#2e7d32;color:#fff" onclick="r.log.push('confirm')">CONFIRM</button>`),
    check: (r) => state(r.log) === state(["confirm"]) || (r.log.includes("confirm") && !r.log.includes("cancel")),
  }),
  type: () => ({
    goal: "type Ada Lovelace into the Name box and click Save.",
    html: page(`<h1>Profile</h1><label>Name <input id="n"></label><label>Nickname <input id="k"></label><button onclick="r.saved=[n.value,k.value]">Save</button>`),
    check: (r) => state(r.saved) === state(["Ada Lovelace", ""]),
  }),
  dropdown: () => ({
    goal: "choose Green in the Colour drop-down list and click Apply.",
    html: page(`<h1>Settings</h1><label>Colour <select id="c"><option>Red</option><option>Blue</option><option>Green</option><option>Yellow</option></select></label><button onclick="r.applied=c.value">Apply</button>`),
    check: (r) => r.applied === "Green",
  }),
  checkbox: () => ({
    goal: "tick the Email and Weekly summary boxes, leave the other boxes unticked, and click Submit.",
    html: page(`<h1>Notifications</h1><label><input type="checkbox" value="email"> Email</label><label><input type="checkbox" value="sms"> SMS</label><label><input type="checkbox" value="push"> Push</label><label><input type="checkbox" value="weekly"> Weekly summary</label><button onclick="r.sent=[...document.querySelectorAll('input:checked')].map(e=>e.value)">Submit</button>`),
    check: (r) => state(r.sent) === state(["email", "weekly"]),
  }),
  scroll: () => ({
    goal: "scroll to the bottom of the page and click the button that says Accept terms.",
    html: page(`<h1>Terms of use</h1>${Array.from({ length: 30 }, (_, i) => `<p>Section ${i + 1}. These are sample terms for a test page.</p>`).join("")}<button onclick="r.log.push('decline')">Decline</button><button onclick="r.log.push('accept')">Accept terms</button>`),
    check: (r) => state(r.log) === state(["accept"]),
  }),
  wizard: () => ({
    goal: "complete the sign-up form: enter the name Grace and click Next, choose the Pro plan and click Next, then click Finish.",
    html: page(`<div id="a"><h1>Step 1 of 3</h1><label>Name <input id="n"></label><button onclick="r.name=n.value;a.hidden=true;b.hidden=false">Next</button></div><div id="b" hidden><h1>Step 2 of 3</h1><label><input type="radio" name="p" value="free" checked> Free</label><label><input type="radio" name="p" value="pro"> Pro</label><label><input type="radio" name="p" value="team"> Team</label><button onclick="r.plan=document.querySelector('input[name=p]:checked').value;b.hidden=true;c.hidden=false">Next</button></div><div id="c" hidden><h1>Step 3 of 3</h1><button onclick="r.finished=true;c.innerHTML='<h1>All done</h1>'">Finish</button></div>`),
    check: (r) => r.name === "Grace" && r.plan === "pro" && r.finished === true,
  }),
  read: () => {
    const total = `${randomInt(100, 900)}.${String(randomInt(10, 99))}`;
    return {
      goal: "read the order total on the page and tell me the exact amount. Do not click anything.",
      html: page(`<h1>Order summary</h1><table><tr><td>Items</td><td>$${(Number(total) - 17).toFixed(2)}</td></tr><tr><td>Shipping</td><td>$12.00</td></tr><tr><td>Tax</td><td>$5.00</td></tr><tr><th>Order total</th><th>$${total}</th></tr></table>`),
      expect: total,
      check: (_r, reply) => reply.replace(/,/g, "").includes(total),
    };
  },
  table: () => ({
    goal: "in the table of users, click the Delete button in Charlie's row only.",
    html: page(`<h1>Users</h1><table>${["Alice", "Bruno", "Charlie", "Dana", "Charlotte"].map((n) => `<tr><td>${n}</td><td><button onclick="r.log.push('${n}')">Delete</button></td></tr>`).join("")}</table>`),
    check: (r) => state(r.log) === state(["Charlie"]),
  }),
  tabs: () => ({
    goal: "open the Settings tab, turn on Dark mode, and click Save.",
    html: page(`<button onclick="h.hidden=false;s.hidden=true">Home</button><button onclick="h.hidden=true;s.hidden=false">Settings</button><div id="h"><h1>Home</h1><p>Welcome.</p></div><div id="s" hidden><h1>Settings</h1><label><input type="checkbox" id="d"> Dark mode</label><label><input type="checkbox" id="m"> Mute sounds</label><button onclick="r.saved=[d.checked,m.checked]">Save</button></div>`),
    check: (r) => state(r.saved) === state([true, false]),
  }),
  sum: () => {
    const a = randomInt(120, 480), b = randomInt(120, 480);
    return {
      goal: "add the two numbers shown on the page, type the result into the Answer box and click Check.",
      html: page(`<h1>Quick sum</h1><p style="font-size:48px">${a} + ${b}</p><label>Answer <input id="v"></label><button onclick="r.answer=v.value">Check</button>`),
      expect: String(a + b),
      check: (r) => String(r.answer ?? "").trim() === String(a + b),
    };
  },
};

// ── Staging API ──
function client() {
  let session;
  const call = async (method, path, body) => {
    const headers = { "content-type": "application/json", "user-agent": "qa-check/1.0",
      ...(session ? { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id } : {}) };
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(HUB + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
      const text = await response.text();
      // Signup allows 5 a minute from one address. Reads are safe to repeat through a redeploy.
      if (attempt < 8 && (response.status === 429 || (method === "GET" && response.status >= 500))) { await wait(response.status === 429 ? 20_000 : 5_000); continue; }
      if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} -> ${response.status} ${text.slice(0, 200)}`);
      return JSON.parse(text || "{}");
    }
  };
  return { call, login: (value) => { session = value; }, session: () => session };
}

// Credits are cents, and include the plan's margin, so this is an upper bound on provider cost.
async function usage(api, space) {
  const u = await api.call("GET", `/v1/spaces/${space}/usage`);
  return { usd: (u.totals?.cost_credits ?? 0) / 100, unpriced: u.totals?.unpriced_events ?? 0, models: (u.by_model ?? []).map((m) => ({ id: m.model_id, tokens: m.tokens, usd: m.cost_credits / 100 })) };
}

const finished = (child) => new Promise((resolve) => { let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; }); child.on("close", (code) => resolve({ code, out })); });

async function attempt(slot, taskId) {
  const task = TASKS[taskId]();
  const api = client();
  const record = { task: taskId, expect: task.expect, startedAt: new Date().toISOString() };
  let daemon, dir, context, tab, space, phase = "setup", bridgeLog = "";
  try {
    context = await slot.browser.newContext({ viewport: null });
    tab = await context.newPage();
    await tab.setContent(task.html);
    api.login(await api.call("POST", `/v1/spaces/${PRODUCT}/end-users/signup`, { email: `qa-b19-${randomBytes(5).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") }));
    await api.call("POST", `/v1/spaces/${PRODUCT}/spaces`, { name: "Computer benchmark" });
    for (let i = 0; i < 60 && !space; i += 1) {
      await wait(3000);
      const made = (await api.call("GET", `/v1/spaces/${PRODUCT}/my-spaces`)).data?.[0];
      if (made && (made.status === undefined ? i > 14 : made.status === "active")) space = made.id;
    }
    if (!space) throw new Error("no active space after three minutes");
    record.space = space;
    dir = await mkdtemp(join(tmpdir(), "naelao-b19-"));
    const ticket = await api.call("POST", `/v1/spaces/${space}/tunnels/enrollment`, { name: NAME, grants: [{ id: "grant-1", actorId: api.session().end_user_id,
      expiresAt: Date.now() + 3_600_000, roots: [{ path: dir, access: "readwrite" }], commands: ["echo hello"], inference: false, screen: "control" }] });
    await writeFile(join(dir, "ticket.json"), JSON.stringify(ticket), { mode: 0o600 });
    await writeFile(join(dir, "pass"), randomBytes(24).toString("base64url"), { mode: 0o600 });
    const common = ["--url", HUB, "--name", NAME, "--identity", join(dir, "identity.json"), "--passphrase-file", join(dir, "pass")];
    const run = (args) => spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, DISPLAY: slot.display } });
    const login = await finished(run(["login", ...common, "--enrollment-file", join(dir, "ticket.json"), "--allow-dir", dir, "--allow-command", "echo hello", "--allow-control"]));
    if (login.code !== 0) throw new Error(`bridge login failed: ${login.out.slice(-300)}`);
    daemon = run(["connect", ...common]);
    const keep = (d) => { bridgeLog = (bridgeLog + d).slice(-1500); };
    daemon.stdout.on("data", keep); daemon.stderr.on("data", keep);
    let machine;
    for (let i = 0; i < 60 && !machine?.heartbeatAt; i += 1) { await wait(500); machine = (await api.call("GET", `/v1/spaces/${space}/tunnels`)).machines?.find((m) => m.name === NAME); }
    if (!machine?.heartbeatAt) throw new Error("computer never came online");
    for (const p of (await api.call("GET", `/v1/spaces/${space}/projects`)).data ?? []) await api.call("PATCH", `/v1/spaces/${space}/projects/${p.id}`, { execution_ceiling: 6, daily_spend_cap_credits: 0 });
    await api.call("PATCH", `/v1/spaces/${space}/agents/naelao-agent/policy`, { approval_mode: "yolo" }).catch((e) => { record.policyError = e.message; });

    phase = "run";
    const chat = (await api.call("POST", `/v1/spaces/${space}/sessions`, { metadata: { title: "b19" } })).id;
    const goal = `On my connected computer ${NAME}, look at the screen. A web page is open in the browser there. On that page, ${task.goal} Then look again and tell me what you see.`;
    await api.call("POST", `/v1/spaces/${space}/sessions/${chat}/messages`, { role: "user", content: goal, client_message_id: crypto.randomUUID() });
    const started = Date.now();
    let run_ = await api.call("POST", `/v1/spaces/${space}/sessions/${chat}/agent/run`, { session_id: chat, goal });
    const id = run_.id ?? run_.state?.id ?? run_.run_id ?? run_.task_id;
    const approved = new Set();
    while (Date.now() - started < 420_000 && ["running", "queued", "pending", "awaiting_approval", undefined].includes(run_.status)) {
      await wait(5000);
      const waiting = (await api.call("GET", `/v1/spaces/${space}/sessions/inbox/approvals`)).approvals?.filter((a) => a.status === "pending" && a.kind !== "question" && !approved.has(a.id)) ?? [];
      for (const one of waiting) { approved.add(one.id); await api.call("PUT", `/v1/spaces/${space}/sessions/inbox/approvals/${one.id}/approve`); }
      if (approved.size > 40) break;
      run_ = await api.call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}`);
    }
    record.seconds = Math.round((Date.now() - started) / 1000);
    record.status = run_.status ?? "unknown";
    record.approvals = approved.size;
    record.runError = run_.error ?? run_.error_message;

    phase = "report";
    const short = (value, n) => JSON.stringify(value ?? "").replace(/[A-Za-z0-9+/]{200,}={0,2}/g, "<data>").slice(0, n);
    const steps = [];
    const collect = async (runId, from) => {
      const t = await api.call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${runId}/trace`).catch((e) => ({ error: e.message, trace: [] }));
      for (const e of t.trace ?? []) {
        steps.push({ from, phase: e.phase, name: e.name, ok: e.ok, params: short(e.params, 300), seen: short(e.observation ?? e.output ?? e.result ?? e.error, 300) });
        if (from === "main") for (const worker of new Set(String(e.observation ?? e.output ?? "").match(/[0-9a-f]{40,}:t\d+/g) ?? [])) await collect(worker, "worker");
      }
    };
    await collect(id, "main");
    record.steps = steps.filter((s) => s.phase === "run").length;
    record.screenActions = steps.filter((s) => s.phase === "run" && /screen|computer|machine|tunnel/i.test(`${s.name} ${s.params}`)).length;
    record.trace = steps;
    const messages = await api.call("GET", `/v1/spaces/${space}/sessions/${chat}/messages`);
    record.reply = String((messages.data ?? messages.messages ?? []).filter((m) => m.role === "assistant").at(-1)?.content ?? "").slice(0, 800);
    record.page = await tab.evaluate(() => window.r);
    record.success = Boolean(task.check(record.page, record.reply));
    record.outcome = record.success ? "pass" : "fail";
  } catch (error) {
    record.outcome = "infra";
    record.phase = phase;
    record.error = `${error.message}${error.cause ? ` (${error.cause.message ?? error.cause})` : ""}`.slice(0, 400);
    if (tab) record.page = await tab.evaluate(() => window.r).catch(() => undefined);
  } finally {
    if (daemon && daemon.exitCode !== null) record.bridgeExited = daemon.exitCode;
    record.bridgeLog = bridgeLog.slice(-600);
    daemon?.kill("SIGKILL");
    if (space) {
      await wait(8000); // settlement lands after the run ends
      Object.assign(record, await usage(api, space).catch((e) => ({ usageError: e.message })));
      slot.accounts.push({ task: taskId, space, session: api.session() });
    }
    await context?.close().catch(() => {});
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  return record;
}

// ── Runner ──
const wanted = arg("tasks", Object.keys(TASKS).join(",")).split(",");
const earlier = (await readFile(OUT, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
let spent = earlier.reduce((sum, r) => sum + (r.usd ?? 0), 0);
let stop;
// Tries already in the output file count, so an interrupted run resumes. Infrastructure breaks are rerun, at most 3 per task.
const queue = [];
for (let n = 0; n < TRIES; n += 1) for (const task of wanted) if (n >= earlier.filter((r) => r.task === task && r.outcome !== "infra").length) queue.push(task);
const broken = {};
const accounts = [];
console.log(`${queue.length} tries to run, $${spent.toFixed(3)} already recorded, limit $${MAX_USD}`);

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async (_, i) => {
  const display = `:${101 + i}`;
  const xvfb = spawn("Xvfb", [display, "-screen", "0", "1280x800x24"], { stdio: "ignore" });
  await wait(1500);
  const browser = await chromium.launch({ headless: false, env: { ...process.env, DISPLAY: display }, args: ["--window-position=0,0", "--window-size=1280,800"] });
  const slot = { display, browser, accounts };
  try {
    await wait(i * 13_000);
    while (queue.length && !stop) {
      // Room for the tries already in flight.
      if (spent + CONCURRENCY * Math.max(0.02, spent / Math.max(1, earlier.length)) > MAX_USD) { stop = "spend limit"; break; }
      const task = queue.shift();
      const record = await attempt(slot, task);
      spent += record.usd ?? 0;
      earlier.push(record);
      await appendFile(OUT, `${JSON.stringify(record)}\n`);
      console.log(`${task} ${record.outcome} status=${record.status} ${record.seconds ?? "-"}s steps=${record.steps ?? "-"} $${(record.usd ?? 0).toFixed(4)} total $${spent.toFixed(3)} ${record.error ?? ""}`);
      if (/insufficient.{0,20}(credit|balance|funds)|requires more credits|-> 402/i.test(`${record.error} ${record.runError} ${record.reply}`)) stop = "credits ran out";
      if (record.outcome === "infra" && (broken[task] = (broken[task] ?? 0) + 1) <= 3) queue.push(task);
    }
  } finally {
    await browser.close();
    xvfb.kill();
  }
}));
await writeFile(`${OUT}.accounts.json`, JSON.stringify(accounts), { mode: 0o600 });
// Late settlements: ask each account again.
let late = 0;
for (const account of accounts) {
  const api = client(); api.login(account.session);
  late += (await usage(api, account.space).catch(() => ({ usd: 0 }))).usd;
}
console.log(`done${stop ? ` (stopped: ${stop})` : ""}; this process's accounts now total $${late.toFixed(3)}; recorded $${spent.toFixed(3)}`);
