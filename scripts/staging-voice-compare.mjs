// The same scripted calls through both voice designs on staging: live speech to speech, and
// speech to text, planner, text to speech. Delay is timed here; cost is read from staging's usage ledger.
// Needs the kept test account and CLOUDFLARE_API_TOKEN (read only use).
// Run: NODE_USE_ENV_PROXY=1 node scripts/staging-voice-compare.mjs [--design live|basic|both] [--script short|long]
import { execFileSync } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HUB = "https://naelao-router-staging.crzzphillip.workers.dev";
const PRODUCT = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
const D1 = "739edf99-bbd5-4038-9e75-20f04c6fa9cd"; // naelao-platform-staging
const arg = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1]; };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What the basic design says while its planner is still busy: not an answer.
const FILLER = /still working on your request/i;
const SCRIPTS = {
  short: [
    "Hello. What is seven plus five?",
    "Please have a worker make a file called plants dot text that lists three easy house plants.",
    "What did I just ask you to make?",
    "That is all, goodbye.",
  ],
  long: [
    "Hello. What is seven plus five?", "Name one fruit that is yellow.", "How many days are in a week?",
    "What colour is the sky on a clear day?", "Say one word that rhymes with cat.", "What is ten minus three?",
    "Name one animal that can swim.", "What comes after Tuesday?", "Is ice hot or cold?", "What is two times eight?",
    "Name one thing you find in a kitchen.", "Goodbye.",
  ],
};

let session;
async function call(method, path, body) {
  const headers = { "content-type": "application/json", "user-agent": "qa-check/1.0",
    ...(session ? { authorization: `Bearer ${session.session_token}`, "x-naelao-end-user-id": session.end_user_id } : {}) };
  const response = await fetch(HUB + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} -> ${response.status} ${text.slice(0, 200)}`);
  return JSON.parse(text || "{}");
}
async function cloudflare(path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, { method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return (await response.json()).result;
}
const cfAccount = (await cloudflare("/accounts"))[0].id;
/** Everything this test account was charged for since `from`. */
const spent = async (space, from) => (await cloudflare(`/accounts/${cfAccount}/d1/database/${D1}/query`, {
  sql: "SELECT event_type,model_id,quantity,provider_cost_micros,recorded_at FROM usage_events WHERE space_id=? AND julianday(recorded_at)>=julianday(?) ORDER BY rowid",
  params: [space, from],
}))[0].results;

const words = join(tmpdir(), `naelao-voice-words-${process.pid}.txt`);
const speech = (text, rate) => {
  writeFileSync(words, text);
  return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `flite=textfile=${words}:voice=slt`, "-ar", String(rate), "-ac", "1", "-f", "s16le", "-"], { maxBuffer: 8 << 20 });
};

/** One call of either design. Each line is said once the bot has finished its last reply. */
async function talk(design, lines, space, chat) {
  const ticket = await call("POST", `/v1/spaces/${space}/sessions/${chat}/voice-ticket`, {});
  const live = design === "live";
  if (live && ticket.mode !== "realtime") throw new Error("live voice is off on staging");
  const rate = live ? 24_000 : 16_000;
  const path = live ? `/voice-realtime/${ticket.name}` : `/agents/${ticket.agent.toLowerCase().replaceAll("_", "-")}/${ticket.name}`;
  const socket = new WebSocket(`${HUB.replace("https", "wss")}${path}?ticket=${encodeURIComponent(ticket.ticket)}`);
  socket.binaryType = "arraybuffer";
  const seen = { lines: [], jobs: [], notices: [], usage: [], ready: false, ended: undefined, audioAt: 0, firstAudioAt: 0, status: "", playing: 0, format: "mp3", sampleRate: 16_000, seconds: 0 };
  const send = (message) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
  const heard = (seconds) => {
    seen.audioAt = Date.now(); seen.firstAudioAt ||= Date.now();
    seen.seconds += seconds; seen.playing = Math.max(seen.playing, Date.now()) + seconds * 1000;
  };
  const audioSeconds = new Map();
  socket.onopen = () => { if (!live) { send({ type: "hello", protocol_version: 1 }); send({ type: "start_call" }); } };
  socket.onmessage = ({ data }) => {
    if (typeof data !== "string") {
      // MP3 here is 64 kbit/s or close to it, which is near enough to know when playback ends.
      return heard(seen.format === "pcm16" ? data.byteLength / 2 / seen.sampleRate : data.byteLength / 8000);
    }
    const event = JSON.parse(data);
    if (event.type === "ready") seen.ready = true;
    else if (event.type === "audio_config") { seen.format = event.format; seen.sampleRate = event.sampleRate ?? seen.sampleRate; }
    else if (event.type === "status") { seen.status = event.status; if (event.status === "listening") seen.ready = true; }
    else if (event.type === "audio") { const s = Buffer.from(event.data, "base64").length / 2 / 24_000; audioSeconds.set(event.item_id, (audioSeconds.get(event.item_id) ?? 0) + s); heard(s); }
    else if (event.type === "spoken") { const s = audioSeconds.get(event.item_id) ?? 0; setTimeout(() => send({ type: "played", item_id: event.item_id, ms: Math.round(s * 1000) }), s * 1000); }
    else if (event.type === "line" || event.type === "transcript") seen.lines.push(`${event.role}: ${event.text}`);
    else if (event.type === "transcript_end") { seen.lines.push(`assistant: ${event.text}`); if (!FILLER.test(event.text)) seen.answerAt ||= Date.now(); }
    else if (event.type === "job") seen.jobs.push(event.status);
    else if (event.type === "usage") seen.usage.push({ cost_usd: event.cost_usd, usage: event.usage });
    else if (event.type === "notice" || event.type === "error") seen.notices.push(`${event.type}: ${event.code ?? ""} ${event.message ?? ""}`);
    else if (event.type === "ended") seen.ended = event.reason;
  };
  socket.onclose = ({ code, reason }) => { seen.ended ??= `closed ${code} ${reason}`; };
  let queued = Buffer.alloc(0), spokeUntil = 0;
  const microphone = setInterval(() => {
    const piece = Buffer.alloc(rate / 25 * 2); // 40 ms
    if (queued.length) { queued.copy(piece); queued = queued.subarray(piece.length); if (!queued.length) spokeUntil = Date.now(); }
    if (seen.ready && socket.readyState === WebSocket.OPEN) live ? send({ type: "audio", data: piece.toString("base64") }) : socket.send(piece);
  }, 40);
  const until = async (done, ms) => { for (const end = Date.now() + ms; Date.now() < end && !seen.ended && !done();) await wait(100); return done(); };
  const turns = [];
  const from = new Date(Date.now() - 2_000).toISOString();
  const started = Date.now();
  try {
    if (!await until(() => seen.ready, 25_000)) throw new Error(`no ${design} voice: ${seen.ended} ${seen.notices.join("; ")}`);
    await until(() => false, 1_000);
    for (const line of lines) {
      if (seen.ended) break;
      const said = seen.lines.length, replied = seen.seconds, used = seen.usage.length;
      spokeUntil = 0; queued = speech(line, rate);
      await until(() => spokeUntil, 30_000);
      seen.firstAudioAt = 0; seen.answerAt = 0;
      // Done when it has been quiet for five seconds and what arrived has had time to play.
      await until(() => seen.firstAudioAt && (live || seen.answerAt) && Date.now() - seen.audioAt > 5_000 && Date.now() > seen.playing && !["thinking", "speaking"].includes(seen.status), 60_000);
      turns.push({ said: line, delay_ms: seen.firstAudioAt ? seen.firstAudioAt - spokeUntil : null,
        // Live speech is the answer itself; the basic design may first say it is still working.
        answer_ms: live ? (seen.firstAudioAt ? seen.firstAudioAt - spokeUntil : null) : (seen.answerAt ? seen.answerAt - spokeUntil : null), spoken_seconds: +(seen.seconds - replied).toFixed(1), heard: seen.lines.slice(said), usage: seen.usage.slice(used) });
      await wait(1_000);
    }
    send({ type: live ? "end" : "end_call" });
    await until(() => false, 3_000);
  } finally { clearInterval(microphone); socket.close(); }
  const minutes = (Date.now() - started) / 60_000;
  await wait(20_000); // the ledger is written after each reply
  const rows = await spent(space, from);
  const cost = rows.reduce((sum, row) => sum + (row.provider_cost_micros ?? 0), 0) / 1e6;
  return { design, minutes: +minutes.toFixed(2), cost_usd: +cost.toFixed(5), usd_per_minute: +(cost / minutes).toFixed(5), ended: seen.ended, jobs: seen.jobs, notices: seen.notices, turns,
    charges: rows.map((row) => [row.event_type, row.model_id, row.quantity, (row.provider_cost_micros ?? 0) / 1e6]) };
}

const account = JSON.parse(await readFile(process.env.VOICE_ACCOUNT ?? "/mnt/project-files/qa/staging-voice-test-account.json", "utf8"));
session = await call("POST", `/v1/spaces/${PRODUCT}/end-users/login`, { email: account.email, password: account.password });
const space = account.space_id;
const voice = await call("GET", `/v1/spaces/${space}/assistant-voice`);
await call("PATCH", `/v1/spaces/${space}/assistant-voice`, { preferences: { enabled: true, maxCallMinutes: 10 }, revision: voice.revision ?? 0 });
const design = arg("design", "both");
for (const one of design === "both" ? ["live", "basic"] : [design]) {
  // A fresh chat for each, so neither starts with the other's history.
  const chat = await call("POST", `/v1/spaces/${space}/sessions`, {});
  try {
    const result = await talk(one, SCRIPTS[arg("script", "short")], space, chat.id);
    console.log(JSON.stringify(result, null, 1));
    appendFileSync(arg("out", join(tmpdir(), "voice-compare.jsonl")), JSON.stringify({ at: new Date().toISOString(), script: arg("script", "short"), ...result }) + "\n");
  } catch (error) { console.log(`${one}: ${error.message}`); }
}
process.exit(0);
