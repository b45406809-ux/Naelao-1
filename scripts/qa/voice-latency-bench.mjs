// B14 turn latency on staging: a synthetic owner calls their bot; each turn plays one recorded sentence in real
// time, then silence, and measures from the last speech sample sent to the first audio byte back.
// Usage: NODE_USE_ENV_PROXY=1 node scripts/qa/voice-latency-bench.mjs <dir with audio/*.flac> <out.json> [calls] [turns]
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, out, calls = "20", turns = "5"] = process.argv.slice(2);
const API = "https://naelao-router-staging.crzzphillip.workers.dev";
const PRODUCT = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let session;
async function call(method, path, body) {
  const response = await fetch(API + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: {
    "content-type": "application/json", ...(session ? { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id } : {}) } });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, "…")} ${response.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

// 100 ms of 16 kHz mono PCM16 per frame.
const FRAME = 3200;
const utterances = JSON.parse(readFileSync(join(dir, "utterances.json"), "utf8"))
  .filter((u) => u.text.split(" ").length >= 4 && u.text.split(" ").length <= 10);
function pcm(i) {
  const audio = execFileSync("ffmpeg", ["-v", "error", "-i", join(dir, "audio", `${i}.flac`), "-ar", "16000", "-ac", "1", "-f", "s16le", "-"], { maxBuffer: 20e6 });
  let end = audio.length - 2;
  while (end > 0 && Math.abs(audio.readInt16LE(end)) < 500) end -= 2; // trailing silence is not speech
  return audio.subarray(0, end + 2);
}

session = await call("POST", `/v1/spaces/${PRODUCT}/end-users/signup`, { email: `qa-voice-${randomBytes(5).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") });
await call("POST", `/v1/spaces/${PRODUCT}/spaces`, { name: "Voice latency check" });
await sleep(45_000);
const space = (await call("GET", `/v1/spaces/${PRODUCT}/my-spaces`)).data[0];
const spaceId = space.id ?? space.space_id;

const voice = await call("GET", `/v1/spaces/${spaceId}/assistant-voice`);
await call("PATCH", `/v1/spaces/${spaceId}/assistant-voice`, { preferences: { enabled: true }, revision: voice.revision ?? 0 });
const results = [];
let next = 0;
for (let c = 0; c < Number(calls); c++) {
  try {
    const sessionId = (await call("POST", `/v1/spaces/${spaceId}/sessions`, { metadata: { title: `Voice check ${c}` } })).id;
    const ticket = await call("POST", `/v1/spaces/${spaceId}/sessions/${sessionId}/voice-ticket`, {});
    const socket = new WebSocket(`${API.replace("https", "wss")}/agents/owner-voice-agent/${ticket.name}?ticket=${encodeURIComponent(ticket.ticket)}`);
    socket.binaryType = "arraybuffer";
    let firstAudio = null, lastAudio = 0, status = "", errors = [], heard = "";
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") { lastAudio = performance.now(); firstAudio ??= lastAudio; return; }
      const message = JSON.parse(event.data);
      if (message.type === "status") status = message.status;
      if (message.type === "error") errors.push(String(message.message).slice(0, 160));
      if (message.type === "transcript" && message.role === "user") heard = message.text;
    });
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", () => reject(new Error("socket_error")), { once: true }); });
    socket.send(JSON.stringify({ type: "hello", protocol_version: 1 }));
    socket.send(JSON.stringify({ type: "start_call", preferred_format: "pcm16" }));
    await sleep(3000);
    const silence = Buffer.alloc(FRAME);
    for (let t = 0; t < Number(turns); t++) {
      const i = utterances[next++ % utterances.length].i;
      const audio = pcm(i);
      // Wait until the previous reply has finished playing.
      for (let waited = 0; waited < 30_000 && performance.now() - lastAudio < 4000; waited += 100) { socket.send(silence); await sleep(100); }
      heard = ""; errors = [];
      let due = performance.now();
      const frame = async (bytes) => { socket.send(bytes); due += 100; await sleep(Math.max(0, due - performance.now())); };
      firstAudio = null;
      for (let at = 0; at < audio.length; at += FRAME) await frame(audio.subarray(at, at + FRAME));
      const spoke = performance.now();
      firstAudio = null;
      for (let waited = 0; waited < 20_000 && firstAudio === null && !errors.length; waited += 100) await frame(silence);
      const ms = firstAudio === null ? null : Math.round(firstAudio - spoke);
      results.push({ call: c, turn: t, ms, heard: !!heard, ...(errors.length ? { error: errors[0] } : {}), ...(ms === null ? { status } : {}) });
      console.log(JSON.stringify(results.at(-1)));
    }
    socket.send(JSON.stringify({ type: "end_call" }));
    socket.close();
  } catch (error) {
    results.push({ call: c, ms: null, error: String(error.message).slice(0, 200) });
    console.log(JSON.stringify(results.at(-1)));
  }
}
const timed = results.map((r) => r.ms).filter((ms) => ms !== null).sort((a, b) => a - b);
const at = (p) => timed[Math.ceil(timed.length * p) - 1] ?? null;
const summary = { calls: Number(calls), turns: results.length, answered: timed.length, p50: at(0.5), p95: at(0.95) };
writeFileSync(out, JSON.stringify({ summary, results }, null, 1));
console.log(JSON.stringify(summary));
process.exit(0);
