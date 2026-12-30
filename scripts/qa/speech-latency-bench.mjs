// D13.8.9: how long OpenRouter speech models take, to choose the call's recognition and voice.
// Recognition: whole request for short recordings. Speech: first audio byte of the stream.
// Usage: NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=... node scripts/qa/speech-latency-bench.mjs utterance-dir out.json
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [dir, output] = process.argv.slice(2), key = process.env.OPENROUTER_API_KEY;
if (!dir || !output || !key) { console.error("usage: OPENROUTER_API_KEY=... node speech-latency-bench.mjs utterance-dir out.json"); process.exit(2); }
const STT = (process.env.STT ?? "").split(",").filter(Boolean), TTS = (process.env.TTS ?? "").split(",").filter(Boolean); // tts: model@voice
const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
const utterances = JSON.parse(readFileSync(`${dir}/utterances.json`, "utf8")).slice(0, 8);
const wav = (i) => execFileSync("ffmpeg", ["-v", "error", "-i", `${dir}/audio/${i}.flac`, "-ar", "16000", "-ac", "1", "-f", "wav", "-"], { maxBuffer: 20e6 }).toString("base64");
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const words = (text) => text.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter(Boolean).join(" ");
const results = [];
const post = (path, body) => fetch(`https://openrouter.ai/api/v1/${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });

for (const model of STT) {
  const times = []; let exact = 0; let error;
  for (const u of utterances) {
    const data = wav(u.i), from = performance.now();
    const response = await post("audio/transcriptions", { model, input_audio: { data, format: "wav" } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) { error = `${response.status} ${JSON.stringify(body).slice(0, 150)}`; break; }
    times.push(Math.round(performance.now() - from));
    if (words(body.text ?? "") === words(u.text)) exact++;
  }
  results.push({ kind: "stt", model, p50: times.length ? median(times) : null, max: Math.max(0, ...times), exact: `${exact}/${times.length}`, ...(error ? { error } : {}) });
  console.log(JSON.stringify(results.at(-1)));
}
for (const entry of TTS) {
  const [model, voice] = entry.split("@"), times = []; let error;
  for (let n = 0; n < 6; n++) {
    const from = performance.now();
    const response = await post("audio/speech", { model, input: ["Two plus two is four.", "Tuesday comes after Monday.", "Paris is the capital of France."][n % 3], response_format: "pcm", ...(voice ? { voice } : {}) });
    if (!response.ok) { error = `${response.status} ${(await response.text()).slice(0, 150)}`; break; }
    const reader = response.body.getReader();
    await reader.read();
    times.push(Math.round(performance.now() - from));
    while (!(await reader.read()).done);
  }
  results.push({ kind: "tts", model, voice: voice ?? null, p50_first_audio: times.length ? median(times) : null, max: Math.max(0, ...times), ...(error ? { error } : {}) });
  console.log(JSON.stringify(results.at(-1)));
}
writeFileSync(output, JSON.stringify(results, null, 1));
