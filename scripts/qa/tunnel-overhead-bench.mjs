// B18, the connector program's share: 1,000 `echo` requests through the real program with a stand-in hub in this
// process, against running the same command directly; then the time to reconnect after the connection drops.
// Naelao's hub and the network are not in it. Run: node scripts/qa/tunnel-overhead-bench.mjs
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tunnelHash } from "../../packages/agent-sdk/dist/index.js";
import { connectBridge, enrollBridge } from "../../packages/bridge/src/runtime.mjs";

const N = Number(process.env.N ?? 1000), command = "echo hello";
const dir = await mkdtemp(join(tmpdir(), "naelao-b18-"));
await writeFile(join(dir, "pass"), "a-long-enough-test-passphrase", { mode: 0o600 });
await writeFile(join(dir, "ticket.json"), JSON.stringify({ tenantId: "t1", spaceId: "s1", name: "box", enrollmentToken: "x", expiresAt: Date.now() + 60_000 }));
globalThis.fetch = async () => Response.json({ machine: { tenantId: "t1", spaceId: "s1", machineId: "m1", name: "box", keyVersion: 1, sequence: 1 }, ticket: "one-use" });
const options = { url: "https://hub.example", name: "box", identityFile: join(dir, "identity.json"), enrollmentFile: join(dir, "ticket.json"),
  passphraseFile: join(dir, "pass"), allowDirs: [dir], allowCommands: [command], models: [], modelProfiles: [], capabilities: [] };
await enrollBridge(options);

let socket, opened, answer;
const connected = () => new Promise((done) => { opened = done; });
class Socket extends EventTarget {
  readyState = 1;
  constructor() { super(); socket = this; setImmediate(() => { this.deliver({ type: "ready", generation: 1, expiresAt: Date.now() + 3_600_000 }); setImmediate(opened); }); }
  deliver(value) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(value) })); }
  send(text) { const frame = JSON.parse(text); if (frame.type === "response") answer(frame); }
  close() { if (this.readyState !== 1) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
}
const params = { command }, roots = [{ path: dir, access: "readwrite" }];
const payload = await tunnelHash(JSON.stringify(["exec", params, roots]));
const direct = () => new Promise((done) => spawn("/bin/sh", ["-c", command], { cwd: dir, stdio: "pipe" }).on("close", done));
const at = (list, share) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))];

let ready = connected();
const run = connectBridge(options, { WebSocket: Socket });
await ready;
const through = [], alone = [];
for (let i = 0; i < N; i += 1) {
  let from = performance.now();
  await direct();
  alone.push(performance.now() - from);
  const done = new Promise((resolve) => { answer = resolve; });
  from = performance.now();
  socket.deliver({ type: "request", generation: 1, request_id: `r-${i}`, op: "exec", params, execution_roots: roots, payload_hash: payload,
    invocation: { actorId: "u1", runId: "run1", requestId: `r-${i}`, deadline: Date.now() + 30_000 } });
  const frame = await done;
  through.push(performance.now() - from);
  if (!frame.ok || !frame.result?.stdout?.includes("hello")) throw new Error(`request ${i}: ${frame.error ?? JSON.stringify(frame.result)}`);
}
const reconnects = [];
for (let i = 0; i < 5; i += 1) {
  ready = connected();
  const from = performance.now();
  socket.close();
  await ready;
  reconnects.push(performance.now() - from);
}
process.emit("SIGTERM");
await run;
await rm(dir, { recursive: true, force: true });
const ms = (value) => Math.round(value * 10) / 10;
console.log(JSON.stringify({ requests: N, direct_p50: ms(at(alone, 0.5)), direct_p95: ms(at(alone, 0.95)), through_p50: ms(at(through, 0.5)), through_p95: ms(at(through, 0.95)),
  added_p50: ms(at(through, 0.5) - at(alone, 0.5)), added_p95: ms(at(through, 0.95) - at(alone, 0.95)), reconnect_ms: reconnects.map(Math.round) }));
