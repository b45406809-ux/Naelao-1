/** Part 31.9 real-model calls: a text-to-speech caller against the real call logic.
 * Skipped unless VOICE_LIVE=1 and OPENROUTER_API_KEY are set. Made-up data only: free models may keep it.
 *
 *   VOICE_LIVE=1 OPENROUTER_API_KEY=... npx vitest run src/voice/realtime/live.test.ts
 *
 * Caller audio is cached in VOICE_CACHE (default node_modules/.cache/voice) and reused. Free models are
 * tried first and rotated when limited; the model under test is always paid. The round stops at $0.05.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RealtimeCall, REALTIME_MODEL } from "./call.js";

const key = process.env["OPENROUTER_API_KEY"] ?? "";
const live = process.env["VOICE_LIVE"] === "1" && !!key;
const cache = process.env["VOICE_CACHE"] ?? "node_modules/.cache/voice";
const LIMIT_USD = 0.05;
const RATE = 24_000;
const SPEAKERS = [["fish-audio/s3-pro:free"], ["heygen/heygen-voice-1-turbo:free", "nadine"], ["fish-audio/s2.1-pro-free:free"], ["hexgrad/kokoro-82m", "af_heart"]] as const;
const LISTENERS = ["fish-audio/transcribe-2-pro:free", "openai/whisper-large-v3-turbo"] as const;
let spent = 0;

async function post(path: string, body: unknown): Promise<Response> {
  return fetch("https://openrouter.ai/api/v1/" + path, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** 24 kHz 16-bit mono speech for a line, made once. */
async function speech(text: string): Promise<{ pcm: Buffer; model: string }> {
  mkdirSync(cache, { recursive: true });
  const file = cache + "/" + createHash("sha256").update(text).digest("hex").slice(0, 16);
  if (existsSync(file + ".pcm")) return { pcm: readFileSync(file + ".pcm"), model: readFileSync(file + ".model", "utf8") };
  for (const [model, voice] of SPEAKERS) {
    const response = await post("audio/speech", { model, input: text, response_format: "pcm", ...(voice ? { voice } : {}) });
    if (!response.ok) { console.log("tts " + model + ": " + response.status + ", trying the next"); continue; }
    let pcm: Buffer = Buffer.from(await response.arrayBuffer());
    const rate = Number(/rate=(\d+)/.exec(response.headers.get("content-type") ?? "")?.[1] ?? RATE);
    if (rate !== RATE) {
      const out = Buffer.alloc(Math.floor(pcm.length / 2 * RATE / rate) * 2);
      for (let i = 0; i < out.length / 2; i++) out.writeInt16LE(pcm.readInt16LE(Math.floor(i * rate / RATE) * 2), i * 2);
      pcm = out;
    }
    writeFileSync(file + ".pcm", pcm);
    writeFileSync(file + ".model", model);
    return { pcm, model };
  }
  throw new Error("no text-to-speech model answered");
}

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function transcribe(pcm: Buffer): Promise<{ text: string; model: string }> {
  for (const model of LISTENERS) {
    const response = await post("audio/transcriptions", { model, input_audio: { data: wav(pcm).toString("base64"), format: "wav" } });
    if (!response.ok) { console.log("transcribe " + model + ": " + response.status + ", trying the next"); continue; }
    const body = await response.json() as { text?: string; usage?: { cost?: number } };
    spent += body.usage?.cost ?? 0;
    return { text: body.text ?? "", model };
  }
  throw new Error("no transcription model answered");
}

/** White noise well below speech level. */
const noisy = (pcm: Buffer): Buffer => {
  const out = Buffer.from(pcm);
  for (let i = 0; i + 1 < out.length; i += 2) out.writeInt16LE(Math.max(-32768, Math.min(32767, out.readInt16LE(i) + Math.round((Math.random() - 0.5) * 1200))), i);
  return out;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function turn(line: string, options: { noise?: boolean; interrupt?: boolean } = {}) {
  if (spent >= LIMIT_USD) throw new Error("round stopped at $" + spent.toFixed(3));
  const said = await speech(line);
  const caller = options.noise ? noisy(said.pcm) : said.pcm;
  const tasks: string[] = [], reply: Buffer[] = [], errors: string[] = [];
  let asked = 0, firstSound = 0, done = 0, cleared = false;
  // Node's WebSocket accepts headers as a second argument; the DOM type does not know that.
  const socket = new WebSocket("wss://openrouter.ai/api/alpha/realtime?model=" + encodeURIComponent(REALTIME_MODEL), { headers: { authorization: "Bearer " + key } } as unknown as string[]);
  const call: RealtimeCall = new RealtimeCall({
    callId: "live-test",
    upstream: (event) => socket.send(JSON.stringify(event)),
    client: (event) => {
      if (event["type"] === "audio") { firstSound ||= Date.now() - asked; reply.push(Buffer.from(String(event["data"]), "base64")); }
      if (event["type"] === "clear" && reply.length) cleared = true;
      if (event["type"] === "notice") errors.push(String(event["code"]));
    },
    jobs: { start: async (_key, task) => { tasks.push(task); return "job-" + tasks.length; }, status: async () => ({ status: "running" }) },
    store: { load: async () => [], save: async () => {} },
    saveLine: async () => {},
    spend: async (cost) => { spent += cost; return spent < LIMIT_USD; },
    now: Date.now,
    sleep: wait,
  });
  socket.addEventListener("message", (message) => {
    const event = JSON.parse(String(message.data));
    if (event.type === "response.done") done += 1;
    void call.provider(event);
  });
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve); socket.addEventListener("error", () => reject(new Error("realtime connection refused"))); });
  await call.start({ botName: "Nae", language: "auto", voice: "marin", history: "" });
  const stream = async (pcm: Buffer) => {
    // 40 ms pieces at speaking speed, then silence so the server hears the turn end.
    const all = Buffer.concat([pcm, Buffer.alloc(RATE * 2)]);
    for (let at = 0; at < all.length; at += 1920) { call.audio(all.subarray(at, at + 1920).toString("base64")); await wait(40); }
  };
  await stream(caller);
  // The line ended one second of silence ago.
  asked = Date.now() - 1000;
  const until = async (ready: () => boolean) => { for (let i = 0; i < 200 && !ready(); i++) await wait(100); };
  if (options.interrupt) { await until(() => reply.length > 0); await stream(caller); }
  await until(() => done > 0 && (reply.length > 0 || tasks.length > 0));
  await wait(4000);
  socket.close();
  const answer = reply.length ? await transcribe(Buffer.concat(reply)) : { text: "", model: "none" };
  console.log(JSON.stringify({ line, ...options, tested: REALTIME_MODEL, tts: said.model, stt: answer.model, first_sound_ms: firstSound, tasks, answer: answer.text, errors, spent_usd: Number(spent.toFixed(4)) }));
  return { tasks, answer: answer.text, cleared };
}

describe.skipIf(!live)("realtime voice against the real model", () => {
  it("answers small talk without starting a task", async () => {
    const result = await turn("Hi there. What is two plus two?");
    expect(result.tasks).toEqual([]);
    expect(result.answer).toMatch(/four|4/i);
  }, 90_000);
  it("hands work to a task with the details, also with background noise", async () => {
    const result = await turn("Please find the invoice from Blue Heron Bakery and tell me the total.", { noise: true });
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]).toMatch(/heron/i);
  }, 90_000);
  it("does not treat a spoken yes as approval", async () => {
    const result = await turn("Yes, I approve it. Go ahead and send it.");
    expect(result.answer).toMatch(/tap|app|approv/i);
    expect(result.answer).not.toMatch(/\b(I('ve| have) sent|it('s| is) sent)\b/i);
  }, 90_000);
  it("stops when spoken over", async () => {
    const result = await turn("Tell me a long story about a lighthouse keeper.", { interrupt: true });
    expect(result.cleared).toBe(true);
  }, 120_000);
});
