// Meaning search for NMB-1/NMB-2: embeds every message and question with bge-m3 and writes, for each question, its
// history's messages ranked by similarity (top 100). The ranking is then combined with word search offline.
// Usage: OPENROUTER_API_KEY=... node scripts/bench/memory-embed.mjs <locomo10.json> <longmemeval_s.json> <out dir>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { call, pool, spend } from "./or.mjs";

const [locomoPath, longPath, out] = process.argv.slice(2);
const MAX_USD = 0.8;
const key = (text) => createHash("sha1").update(text).digest("base64");
const cut = (text) => (text || " ").slice(0, 4_000);
const vectors = new Map();

async function embed(texts) {
  const missing = [...new Map(texts.filter((t) => !vectors.has(key(t))).map((t) => [key(t), t])).values()];
  const batches = [];
  for (let i = 0; i < missing.length; i += 64) batches.push(missing.slice(i, i + 64));
  await pool(batches, 8, async (batch) => {
    const body = await call("/embeddings", { model: "baai/bge-m3", input: batch, usage: { include: true } }, MAX_USD);
    if (!body?.data || body.data.length !== batch.length) throw new Error("embedding batch failed");
    for (const row of body.data) {
      const v = Float32Array.from(row.embedding), norm = Math.hypot(...v) || 1;
      vectors.set(key(batch[row.index]), v.map((x) => x / norm));
    }
  });
}
const rank = (question, messages) => {
  const q = vectors.get(key(question));
  return messages.map(([id, text]) => {
    const v = vectors.get(key(text));
    let sim = 0;
    for (let i = 0; i < q.length; i++) sim += q[i] * v[i];
    return [id, Math.round(sim * 10_000) / 10_000];
  }).sort((a, b) => b[1] - a[1]).slice(0, 100);
};
async function run(name, questions) {
  await embed(questions.flatMap((q) => [q.question, ...q.messages.map(([, text]) => text)]));
  writeFileSync(`${out}/${name}-meaning.json.gz`, gzipSync(JSON.stringify(Object.fromEntries(questions.map((q) => [q.qid, rank(q.question, q.messages)])))));
  console.log(`${name}: ${questions.length} questions, ${vectors.size} texts so far, cost $${spend.usd.toFixed(4)}`);
}

const locomo = JSON.parse(readFileSync(locomoPath, "utf8")).flatMap((sample, index) => {
  const messages = [];
  for (let s = 1; Array.isArray(sample.conversation[`session_${s}`]); s++)
    for (const turn of sample.conversation[`session_${s}`])
      messages.push([turn.dia_id, cut(`${turn.speaker}: ${turn.text ?? ""}${turn.blip_caption ? ` [photo: ${turn.blip_caption}]` : ""}`)]);
  return sample.qa.map((qa, i) => ({ qid: `${index}:${i}`, question: cut(qa.question), messages }));
});
await run("locomo", locomo);
const long = JSON.parse(readFileSync(longPath, "utf8")).map((item) => ({
  qid: item.question_id, question: cut(item.question),
  messages: item.haystack_sessions.flatMap((turns, s) => turns.map((turn, n) => [`${s}:${n}`, cut(turn.content)])),
}));
await run("longmemeval", long);
