// B16 (D13.8.9): word error rate of the speech-to-text models on 200 LibriSpeech test utterances,
// clean, with noise at 10 dB signal-to-noise, and at telephone quality (8 kHz).
// Usage: NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=... node scripts/qa/stt-accuracy-bench.mjs work-dir
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const MODELS = (process.env.MODELS ?? "openai/whisper-large-v3-turbo,qwen/qwen3-asr-0.6b").split(",");
const UTTERANCES = Number(process.env.UTTERANCES ?? 200);
const key = process.env.OPENROUTER_API_KEY, dir = process.argv[2];
if (!key || !dir) { console.error("usage: OPENROUTER_API_KEY=... node stt-accuracy-bench.mjs work-dir"); process.exit(2); }
mkdirSync(`${dir}/audio`, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** test-clean has 2,620 utterances; take them evenly so many speakers are heard. */
async function utterances() {
  const list = `${dir}/utterances.json`;
  if (existsSync(list)) return JSON.parse(readFileSync(list, "utf8"));
  const out = [];
  for (let i = 0; i < UTTERANCES; i++) {
    const offset = Math.floor((i * 2620) / UTTERANCES);
    let row;
    for (let attempt = 0; attempt < 6 && !row; attempt++) {
      const response = await fetch(`https://datasets-server.huggingface.co/rows?dataset=openslr/librispeech_asr&config=clean&split=test&offset=${offset}&length=1`);
      if (response.ok) row = (await response.json()).rows?.[0]?.row;
      else await sleep(5_000 * (attempt + 1));
    }
    if (!row) throw new Error(`no row ${offset}`);
    const audio = await fetch(row.audio[0].src);
    if (!audio.ok) throw new Error(`audio ${audio.status}`);
    writeFileSync(`${dir}/audio/${i}.flac`, Buffer.from(await audio.arrayBuffer()));
    out.push({ i, id: row.id, text: row.text });
    if (i % 50 === 49) console.log(`fetched ${i + 1}`);
  }
  writeFileSync(list, JSON.stringify(out));
  return out;
}

const pcm = (file, rate) => {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(rate), "-f", "s16le", "-"], { maxBuffer: 64 * 1024 * 1024 });
  return Int16Array.from({ length: raw.length >> 1 }, (_, i) => raw.readInt16LE(i * 2));
};
function wav(samples, rate) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0); out.writeUInt32LE(36 + samples.length * 2, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, i) => out.writeInt16LE(sample, 44 + i * 2));
  return out;
}
let seed = 5;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
/** Pink noise (Paul Kellet's filter), scaled to sit `snr` dB under the speech. */
function noisy(samples, snr) {
  let b0 = 0, b1 = 0, b2 = 0;
  const noise = Float64Array.from(samples, () => {
    const white = rand() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046; b1 = 0.963 * b1 + white * 0.2965164; b2 = 0.57 * b2 + white * 1.0526913;
    return b0 + b1 + b2 + white * 0.1848;
  });
  const power = (list) => list.reduce((sum, value) => sum + value * value, 0) / list.length;
  const scale = Math.sqrt(power(samples) / (power(noise) * 10 ** (snr / 10)));
  return Int16Array.from(samples, (value, i) => Math.max(-32768, Math.min(32767, Math.round(value + noise[i] * scale))));
}
const CONDITIONS = {
  clean: (file) => wav(pcm(file, 16_000), 16_000),
  noise10dB: (file) => wav(noisy(pcm(file, 16_000), 10), 16_000),
  telephone8k: (file) => wav(pcm(file, 8_000), 8_000),
};

const words = (text) => text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
function errors(reference, heard) {
  let row = Array.from({ length: heard.length + 1 }, (_, i) => i);
  for (let i = 1; i <= reference.length; i++) {
    const next = [i];
    for (let j = 1; j <= heard.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (reference[i - 1] === heard[j - 1] ? 0 : 1));
    row = next;
  }
  return row[heard.length];
}

let cost = 0;
async function transcribe(model, audio) {
  let last = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
        method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({ model, input_audio: { data: audio.toString("base64"), format: "wav" }, language: "en" }),
      });
      const body = await response.json();
      if (!response.ok || typeof body.text !== "string") throw new Error(`${response.status} ${JSON.stringify(body.error ?? body).slice(0, 160)}`);
      cost += body.usage?.cost ?? 0;
      return body.text;
    } catch (error) { last = String(error).slice(0, 200); await sleep(/429/.test(last) ? 15_000 : 2_000); }
  }
  console.error(`${model}: ${last}`);
  return null;
}

const list = await utterances();
const table = [];
for (const model of MODELS) for (const [condition, make] of Object.entries(CONDITIONS)) {
  seed = 5;
  const audio = list.map((u) => make(`${dir}/audio/${u.i}.flac`));
  let next = 0, wrong = 0, total = 0, failed = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < list.length) {
      const i = next++;
      const heard = await transcribe(model, audio[i]);
      if (heard === null) { failed++; continue; }
      const reference = words(list[i].text);
      wrong += errors(reference, words(heard));
      total += reference.length;
    }
  }));
  table.push({ model, condition, utterances: list.length - failed, failed, words: total, wer: Number((wrong / Math.max(1, total)).toFixed(4)) });
  console.log(`${model} ${condition} wer=${table.at(-1).wer} failed=${failed} cost=$${cost.toFixed(4)}`);
}
writeFileSync(`${dir}/b16.json`, JSON.stringify({ cost, table }, null, 1));
