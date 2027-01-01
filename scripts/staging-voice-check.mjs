// Spec Part 31 on staging: a made-up owner calls their bot through the app's own routes; the key stays in staging.
// The caller's voice is made on this machine (ffmpeg's flite), so no key is needed here and no test route exists.
// Needs VOICE_REALTIME="on" on naelao-agents-staging. Run: NODE_USE_ENV_PROXY=1 node scripts/staging-voice-check.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";

const HUB = "https://naelao-router-staging.crzzphillip.workers.dev";
const PRODUCT = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
const RATE = 24_000;
const setupOnly = process.argv.includes("--setup-only");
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
const words = join(tmpdir(), `naelao-voice-words-${process.pid}.txt`);
// Read from a file, so the words may hold any punctuation.
const speech = (text) => {
  writeFileSync(words, text);
  return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `flite=textfile=${words}:voice=slt`, "-ar", String(RATE), "-ac", "1", "-f", "s16le", "-"], { maxBuffer: 8 << 20 });
};

// A kept made-up account (its plan allows voice calls; the Free plan allows none). Its file is not in the repository.
const account = JSON.parse(await readFile(process.env.VOICE_ACCOUNT ?? "/mnt/project-files/qa/staging-voice-test-account.json", "utf8"));
session = await call("POST", `/v1/spaces/${PRODUCT}/end-users/login`, { email: account.email, password: account.password });
const space = account.space_id;
const voice = await call("GET", `/v1/spaces/${space}/assistant-voice`);
await call("PATCH", `/v1/spaces/${space}/assistant-voice`, { preferences: { enabled: true, maxCallMinutes: 5 }, revision: voice.revision ?? 0 });
const chat = await call("POST", `/v1/spaces/${space}/sessions`, {});

/** One call. Says each line in turn, waiting for the bot to finish, then hangs up. */
async function talk(label, lines) {
  const ticket = await call("POST", `/v1/spaces/${space}/sessions/${chat.id}/voice-ticket`, {});
  if (setupOnly) return console.log(`${label}: ticket ok, mode=${ticket.mode ?? "basic"}`);
  if (ticket.mode !== "realtime") throw new Error("live voice is off on staging");
  const socket = new WebSocket(`${HUB.replace("https", "wss")}/voice-realtime/${ticket.name}?ticket=${encodeURIComponent(ticket.ticket)}`);
  const seen = { lines: [], jobs: [], notices: [], audio: new Map(), ended: undefined, ready: false, heardAt: 0 };
  const send = (message) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.type === "ready") seen.ready = true;
    else if (event.type === "audio") { seen.heardAt = Date.now(); seen.audio.set(event.item_id, (seen.audio.get(event.item_id) ?? 0) + Buffer.from(event.data, "base64").length / 2 / RATE); }
    else if (event.type === "spoken") setTimeout(() => send({ type: "played", item_id: event.item_id, ms: Math.round(seen.audio.get(event.item_id) * 1000) }), (seen.audio.get(event.item_id) ?? 0) * 1000);
    else if (event.type === "line") seen.lines.push(`${event.role}: ${event.text}`);
    else if (event.type === "job") seen.jobs.push(event.status);
    else if (event.type === "notice") seen.notices.push(`notice: ${event.code} ${event.message ?? ""}`);
    else if (event.type === "ended") { seen.ended = event.reason; if (event.detail) console.log("OpenRouter said:", JSON.stringify(event.detail, null, 1)); }
  };
  socket.onclose = () => { seen.ended ??= "closed"; };
  // The microphone never stops: the words, then silence, 40 ms at a time.
  let queued = Buffer.alloc(0);
  const microphone = setInterval(() => {
    const piece = Buffer.alloc(1920);
    queued.copy(piece);
    queued = queued.subarray(1920);
    if (seen.ready) send({ type: "audio", data: piece.toString("base64") });
  }, 40);
  const until = async (done, ms) => { for (const end = Date.now() + ms; Date.now() < end && !seen.ended && !done();) await wait(250); return done(); };
  try {
    if (!await until(() => seen.ready, 20_000)) throw new Error(`no live voice: ${seen.ended}`);
    for (const line of lines) {
      const before = seen.heardAt;
      queued = speech(line);
      await until(() => seen.heardAt > before && Date.now() - seen.heardAt > 4_000 && !queued.length, 45_000);
      await wait(2_000);
    }
    send({ type: "end" });
    await until(() => false, 3_000);
  } finally { clearInterval(microphone); socket.close(); }
  console.log(`${label}: ended=${seen.ended} jobs=${seen.jobs.join(",") || "none"} spoken_seconds=${[...seen.audio.values()].reduce((a, b) => a + b, 0).toFixed(1)}`);
  for (const line of [...seen.lines, ...seen.notices]) console.log(`  ${line}`);
  return seen;
}

if (process.argv.includes("--one")) { await talk("one call", ["Hello. Please hand a task to a worker: list my files. Then say goodbye and hang up."]); process.exit(0); }
const small = await talk("small talk", ["Hello. What is seven plus five?"]);
const task = await talk("delegate", ["Please write a short thank you note to my neighbour Sam for watering the plants."]);
const look = await talk("look up", ["What did I just ask you to write? Check the chat."]);
const bye = await talk("goodbye", ["That is all, goodbye."]);
if (!setupOnly) {
  const saved = (await call("GET", `/v1/spaces/${space}/sessions/${chat.id}/messages?limit=50`));
  const failures = [
    !small.lines.some((line) => /twelve|12/i.test(line)) && "no answer to small talk",
    small.jobs.length && "small talk started a job",
    !task.jobs.length && "nothing was handed to a worker",
    !look.lines.some((line) => line.startsWith("assistant:")) && "no reply to the look up",
    bye.ended !== "done" && "saying goodbye did not end the call",
    !(saved.data ?? saved.messages ?? saved).length && "nothing was saved in the chat",
  ].filter(Boolean);
  console.log(failures.length ? `FAIL: ${failures.join("; ")}` : "PASS");
  process.exitCode = failures.length ? 1 : 0;
}
