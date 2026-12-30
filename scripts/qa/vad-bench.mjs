// D13.M1.1 (D13.8.3): speech-segment F1 of the call's voice detector on LibriSpeech recordings with pink noise.
// Model-free. Takes the audio folder that stt-accuracy-bench.mjs fills (MUSAN is not used).
// Usage: node --experimental-transform-types --no-warnings scripts/qa/vad-bench.mjs work-dir
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { noiseTracker } from "../../workers/agents/src/voice/openrouter-live-transcriber.ts";

const RATE = 16_000, FRAME = RATE / 50; // 20 ms, the phone's frame
const GAP_FRAMES = 25; // pauses under 500 ms stay inside a segment
const LEAD = RATE; // one second of noise before the speaker starts
const files = readdirSync(`${process.argv[2]}/audio`).filter((f) => f.endsWith(".flac"));

const pcm = (file) => {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { maxBuffer: 64e6 });
  return Float64Array.from({ length: raw.length >> 1 }, (_, i) => raw.readInt16LE(i * 2));
};
let seed = 5;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pink = (length) => {
  let b0 = 0, b1 = 0, b2 = 0;
  return Float64Array.from({ length }, () => {
    const white = rand() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046; b1 = 0.963 * b1 + white * 0.2965164; b2 = 0.57 * b2 + white * 1.0526913;
    return b0 + b1 + b2 + white * 0.1848;
  });
};
const levels = (samples) => Array.from({ length: Math.floor(samples.length / FRAME) }, (_, n) => {
  let sum = 0;
  for (let i = n * FRAME; i < (n + 1) * FRAME; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / FRAME);
});
function fill(flags) {
  let last = -Infinity;
  flags.forEach((on, i) => {
    if (!on) return;
    if (i - last <= GAP_FRAMES) flags.fill(true, last + 1, i);
    last = i;
  });
  return flags;
}

for (const snr of [20, 10, 5]) {
  let hit = 0, extra = 0, missed = 0;
  seed = 5;
  for (const file of files) {
    const speech = pcm(`${process.argv[2]}/audio/${file}`);
    const clean = new Float64Array(LEAD + speech.length);
    clean.set(speech, LEAD);
    const cleanLevels = levels(clean);
    const loudest = Math.max(...cleanLevels);
    const truth = fill(cleanLevels.map((level) => level > loudest * 0.05)); // within 26 dB of the loudest frame
    const active = cleanLevels.filter((level) => level > loudest * 0.05);
    const speechPower = active.reduce((sum, level) => sum + level * level, 0) / active.length;
    const noise = pink(clean.length);
    const noisePower = noise.reduce((sum, value) => sum + value * value, 0) / noise.length;
    const scale = Math.sqrt(speechPower / (noisePower * 10 ** (snr / 10)));
    const mixed = clean.map((value, i) => Math.max(-32768, Math.min(32767, value + noise[i] * scale)));
    const isSpeech = noiseTracker();
    const heard = fill(levels(mixed).map((level, n) => isSpeech(n * 20, level)));
    truth.forEach((is, i) => { if (is && heard[i]) hit++; else if (heard[i]) extra++; else if (is) missed++; });
  }
  const precision = hit / (hit + extra), recall = hit / (hit + missed);
  console.log(JSON.stringify({ snr_db: snr, files: files.length, precision: +precision.toFixed(3), recall: +recall.toFixed(3), f1: +(2 * precision * recall / (precision + recall)).toFixed(3) }));
}
