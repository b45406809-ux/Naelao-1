// D16 on staging: a synthetic account enrolls a computer, the connector program signs in and stays connected, the
// list shows it online, and revoking it stops it. Prints no token. Arguments: the connector's bundled cli.mjs, and
// optionally --job to have the account's bot start a long job on the computer (one cheap model turn or two).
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

session = await call("POST", `/v1/spaces/${PRODUCT}/end-users/signup`, { email: `qa-computer-${randomBytes(5).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") });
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
  expiresAt: Date.now() + 3_600_000, roots: [{ path: dir, access: "readwrite" }], commands: ["echo hello"], inference: false, ...(job ? { shellAccess: "sandboxed", externalUse: ["capability"] } : {}) }] });
await writeFile(join(dir, "ticket.json"), JSON.stringify(ticket), { mode: 0o600 });
await writeFile(join(dir, "pass"), randomBytes(24).toString("base64url"), { mode: 0o600 });
const common = ["--url", HUB, "--name", name, "--identity", join(dir, "identity.json"), "--passphrase-file", join(dir, "pass")];
const run = (args) => spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
const finished = (child) => new Promise((resolve) => { let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; }); child.on("close", (code) => resolve({ code, out })); });

let daemon, result = "FAILED";
try {
  const login = await finished(run(["login", ...common, "--enrollment-file", join(dir, "ticket.json"), "--allow-dir", dir, "--allow-command", "echo hello",
    ...(job ? ["--allow-sandboxed-shell"] : [])]));
  if (login.code !== 0) throw new Error(`login failed: ${login.out.slice(-300)}`);
  console.log("enrolled");
  const listed = async () => (await call("GET", `/v1/spaces/${space}/tunnels`)).machines?.find((m) => m.name === name);
  const started = Date.now();
  daemon = run(["connect", ...common]);
  const daemonDone = finished(daemon);
  let machine;
  for (let i = 0; i < 40; i += 1) { await wait(500); machine = await listed(); if (machine?.heartbeatAt) break; }
  if (!machine?.heartbeatAt) { daemon.kill("SIGTERM"); throw new Error(`never came online: ${(await daemonDone).out.slice(-300)}`); }
  console.log(`online after ${((Date.now() - started) / 1000).toFixed(1)} s`);
  // Two heartbeats later it is still connected.
  const first = machine.heartbeatAt;
  await wait(35_000);
  machine = await listed();
  if (!(machine.heartbeatAt > first)) throw new Error("the connection did not stay up");
  console.log("still connected after 35 s");
  if (job) {
    const chat = (await call("POST", `/v1/spaces/${space}/sessions`, { metadata: { title: "computer job check" } })).id;
    if (process.env.TRACE) console.log(`projects ${JSON.stringify((await call("GET", `/v1/spaces/${space}/projects`)), (k, v) => ["id", "name", "kind", "daily_spend_cap_credits", "projects", "data"].includes(k) || /^\d*$/.test(k) ? v : undefined)}`);
    // Running commands on an outside computer needs the project's highest execution level, set as its owner would.
    const projects = (await call("GET", `/v1/spaces/${space}/projects`)).data ?? [];
    for (const project of projects) await call("PATCH", `/v1/spaces/${space}/projects/${project.id}`, { execution_ceiling: 6, daily_spend_cap_credits: 0 });
    // MODEL=openrouter/...:free runs the bot on another model (the account's plan has to allow it).
    if (process.env.MODEL) console.log(`model ${JSON.stringify(await call("PATCH", `/v1/spaces/${space}/model-config`, { model: process.env.MODEL })).slice(0, 200)}`);
    const ask = async (goal) => {
      await call("POST", `/v1/spaces/${space}/sessions/${chat}/messages`, { role: "user", content: goal, client_message_id: crypto.randomUUID() });
      const run = await call("POST", `/v1/spaces/${space}/sessions/${chat}/agent/run`, { session_id: chat, goal });
      const id = run.id ?? run.run_id ?? run.task_id;
      let state = run;
      // A command outside the computer's named ones waits for the person (D16.M3.2): approve it as they would, and
      // keep waiting while the run carries on.
      const approved = new Set();
      for (let i = 0; i < 60 && ["running", "queued", "pending", "awaiting_approval", undefined].includes(state.status); i += 1) {
        await wait(5000);
        const waiting = (await call("GET", `/v1/spaces/${space}/sessions/inbox/approvals`)).approvals?.filter((a) => a.status === "pending" && a.kind !== "question" && !approved.has(a.id)) ?? [];
        for (const one of waiting) {
          await call("PUT", `/v1/spaces/${space}/sessions/inbox/approvals/${one.id}/approve`);
          approved.add(one.id);
          console.log(`approved: ${JSON.stringify(one).slice(0, 600)}`);
          // Each approval is another paid model turn; a bot that keeps asking is stuck, so stop and report.
          if (approved.size > 6) {
            if (process.env.TRACE) console.log(`TRACE ${JSON.stringify(await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}/trace`)).slice(0, Number(process.env.TRACE_BYTES ?? 12000))}`);
            throw new Error("the bot asked for more than 6 approvals for one job");
          }
        }
        state = await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}`);
      }
      const messages = await call("GET", `/v1/spaces/${space}/sessions/${chat}/messages`);
      const reply = (messages.data ?? messages.messages ?? []).filter((m) => m.role === "assistant").at(-1)?.content ?? "";
      if (process.env.TRACE) console.log(`TRACE ${JSON.stringify(await call("GET", `/v1/spaces/${space}/sessions/${chat}/agent/runs/${id}/trace`)).slice(0, Number(process.env.TRACE_BYTES ?? 12000))}`);
      console.log(`run ${state.status}${state.status === "failed" ? ` (${JSON.stringify(state.error ?? state.error_code ?? state.failure_reason ?? state.result ?? null).slice(0, 300)})` : ""}; bot said: ${reply.slice(0, Number(process.env.SAID ?? 500))}`);
      return reply;
    };
    // The job prints a token backwards: the bot can only say that by reading the job's output, not by quoting the command.
    const token = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    await writeFile(join(dir, "w6-token"), `${token}\n`);
    await ask(`Run the command \`sleep 90; rev ${join(dir, "w6-token")}\` on my connected computer ${name}, as a long job. Just start it and tell me it started. Do not read the file yourself.`);
    await wait(100_000);
    const answer = await ask("Check that job now and tell me exactly what it printed. Do not run anything else.");
    if (!answer.includes([...token].reverse().join(""))) throw new Error("the bot did not report the job's output");
    console.log("long job: started by the bot and its output read in a later turn");
  }
  await call("POST", `/v1/spaces/${space}/tunnels/${machine.machineId}/revoke`, {});
  const stopped = await Promise.race([daemonDone, wait(70_000).then(() => null)]);
  console.log(stopped ? "revoked: the program stopped" : "revoked: the program is still running (it may retry and be refused)");
  const after = await listed();
  if (after?.status !== "revoked") throw new Error(`status after revoke: ${after?.status}`);
  if (!stopped) throw new Error("the program did not stop after being revoked");
  result = "passed";
} finally {
  daemon?.kill("SIGKILL");
  await rm(dir, { recursive: true, force: true });
  console.log(`connected computer on staging: ${result}`);
}
