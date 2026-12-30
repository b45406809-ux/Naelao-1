import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tunnelHash } from "@naelao/agent-sdk";
import { connectBridge, enrollBridge } from "../src/runtime.mjs";

// D16.8.4: a long job has to survive the program's own limits. A stand-in hub enrolls the computer, sends one job with a
// 20 minute deadline, and gives a session so short that the program is due to reconnect while the job runs.
test("a job with a long deadline runs to the end, across the point where the session would be renewed", async (t) => {
  const command = process.env.JOB_SECONDS ? `sleep ${Number(process.env.JOB_SECONDS)} && echo finished` : "long";
  const dir = await mkdtemp(join(tmpdir(), "naelao-job-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "pass"), "a-long-enough-test-passphrase", { mode: 0o600 });
  await writeFile(join(dir, "ticket.json"), JSON.stringify({ tenantId: "t1", spaceId: "s1", name: "box", enrollmentToken: "x", expiresAt: Date.now() + 60_000 }));
  const machine = { tenantId: "t1", spaceId: "s1", machineId: "m1", name: "box", keyVersion: 1, sequence: 1 };
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => Response.json({ machine, ticket: "one-use" });
  const options = { url: "https://hub.example", name: "box", identityFile: join(dir, "identity.json"), enrollmentFile: join(dir, "ticket.json"),
    passphraseFile: join(dir, "pass"), allowDirs: [dir], allowCommands: [command], models: [], modelProfiles: [], capabilities: [] };
  await enrollBridge(options);

  // JOB_SECONDS runs the real sandbox for that long (the Agent37 check uses 600); otherwise a stand-in takes 1.6 s.
  const seconds = Number(process.env.JOB_SECONDS ?? 0);
  const params = { command: command }, roots = [{ path: dir, access: "readwrite" }];
  const payload = await tunnelHash(JSON.stringify(["exec", params, roots]));
  let answer;
  const answered = new Promise((done) => { answer = done; });
  class Socket extends EventTarget {
    readyState = 1;
    constructor() {
      super();
      setTimeout(() => this.deliver({ type: "ready", generation: 1, expiresAt: Date.now() + 15_000 }), 10);
      setTimeout(() => this.deliver({ type: "request", generation: 1, request_id: "job-1", op: "exec", params, execution_roots: roots, payload_hash: payload,
        invocation: { actorId: "u1", runId: "r1", requestId: "job-1", mode: "job", deadline: Date.now() + 20 * 60_000 } }), 30);
    }
    deliver(value) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(value) })); }
    send(text) { const frame = JSON.parse(text); if (frame.type === "response") answer(frame); }
    close(code) { if (this.readyState !== 1) return; this.readyState = 3; if (code === 1008) answer({ ok: false, error: "closed as a protocol error" }); this.dispatchEvent(new Event("close")); }
  }
  const standIn = (_params, { signal }) => new Promise((done, fail) => {
    const timer = setTimeout(() => done({ exitCode: 0 }), 1_600);
    signal.addEventListener("abort", () => { clearTimeout(timer); fail(new Error("stopped")); }, { once: true });
  });
  const started = Date.now();
  const run = connectBridge(options, { WebSocket: Socket, ...(seconds ? {} : { executeIsolated: standIn }) });
  const frame = await answered;
  process.emit("SIGTERM");
  await run;
  assert.equal(frame.ok, true, frame.error);
  assert.equal(frame.result.exitCode, 0);
  if (seconds) { assert.equal(frame.result.stdout.trim(), "finished"); assert.ok(Date.now() - started >= seconds * 1000); }
});

// Node raises "error" again when a socket that never opened is closed; the program used to close it from the handler
// and overflow the stack instead of trying again.
test("a refused connection is retried, not a crash", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "naelao-refused-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "pass"), "a-long-enough-test-passphrase", { mode: 0o600 });
  await writeFile(join(dir, "ticket.json"), JSON.stringify({ tenantId: "t1", spaceId: "s1", name: "box", enrollmentToken: "x", expiresAt: Date.now() + 60_000 }));
  const machine = { tenantId: "t1", spaceId: "s1", machineId: "m1", name: "box", keyVersion: 1, sequence: 1 };
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => Response.json({ machine, ticket: "one-use" });
  const options = { url: "https://hub.example", name: "box", identityFile: join(dir, "identity.json"), enrollmentFile: join(dir, "ticket.json"),
    passphraseFile: join(dir, "pass"), allowDirs: [dir], allowCommands: [], models: [], modelProfiles: [], capabilities: [] };
  await enrollBridge(options);
  let attempts = 0;
  class Refused extends EventTarget {
    readyState = 0;
    constructor() { super(); attempts += 1; setTimeout(() => this.dispatchEvent(new Event("error")), 5); }
    send() {}
    close() { this.dispatchEvent(new Event("error")); this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }
  const run = connectBridge(options, { WebSocket: Refused });
  while (attempts < 2) await new Promise((done) => setTimeout(done, 100));
  process.emit("SIGTERM");
  await run;
  assert.ok(attempts >= 2);
});

test("a session that heartbeats keep extending is not dropped at its first expiry", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "naelao-renew-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "pass"), "a-long-enough-test-passphrase", { mode: 0o600 });
  await writeFile(join(dir, "ticket.json"), JSON.stringify({ tenantId: "t1", spaceId: "s1", name: "box", enrollmentToken: "x", expiresAt: Date.now() + 60_000 }));
  const machine = { tenantId: "t1", spaceId: "s1", machineId: "m1", name: "box", keyVersion: 1, sequence: 1 };
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async () => Response.json({ machine, ticket: "one-use" });
  const options = { url: "https://hub.example", name: "box", identityFile: join(dir, "identity.json"), enrollmentFile: join(dir, "ticket.json"),
    passphraseFile: join(dir, "pass"), allowDirs: [dir], allowCommands: [], models: [], modelProfiles: [], capabilities: [] };
  await enrollBridge(options);
  const closes = [];
  class Socket extends EventTarget {
    readyState = 1;
    constructor() { super(); setTimeout(() => this.deliver({ type: "ready", generation: 1, expiresAt: Date.now() + 16_500 }), 10); }
    deliver(value) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(value) })); }
    send(text) { if (JSON.parse(text).type === "heartbeat") this.deliver({ type: "heartbeat_ack", generation: 1, expiresAt: Date.now() + 300_000 }); }
    close(code, reason) { if (this.readyState !== 1) return; this.readyState = 3; closes.push(reason); this.dispatchEvent(new Event("close")); }
  }
  const run = connectBridge(options, { WebSocket: Socket });
  // Without the acknowledgement's expiry the program would renew 1.5 s in.
  await new Promise((done) => setTimeout(done, 2_500));
  assert.deepEqual(closes, []);
  process.emit("SIGTERM");
  await run;
});

