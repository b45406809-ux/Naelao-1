// ScaleDown Extract on past messages (NMB-1 LoCoMo, conversations 6-10, which nothing here was tuned on): people,
// dates, events, preferences and facts for each message, to search beside its own text. Public data only.
// Usage: OPENROUTER_API_KEY=... node scripts/bench/memory-facts.mjs <locomo10.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { pool } from "./or.mjs";

const [path, out] = process.argv.slice(2);
const MAX_USD = 0.12;
const ENTITIES = {
  person: "A person, pet or organisation the message is about, by name",
  date: "When something happened or will happen, worked out as a calendar date from the date the message was sent",
  event: "Something the speaker did, attended, bought or plans to do",
  preference: "Something the speaker likes, dislikes, wants or prefers",
  fact: "A lasting fact about the speaker, such as a job, home, family, health or belonging",
};
const stats = { calls: 0, failed: 0, usd: 0, ms: 0 };
const errors = new Set();

async function extract(text) {
  const started = Date.now();
  stats.calls++;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(60_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      body: JSON.stringify({ model: "scaledown/extract", messages: [{ role: "user", content: text }], usage: { include: true },
        provider: { options: { scaledown: { entities: ENTITIES } } } }),
    });
    const json = await res.json();
    stats.usd += json.usage?.cost ?? 0;
    stats.ms += Date.now() - started;
    if (!res.ok || json.error) throw new Error(`${res.status} ${json.error?.message ?? ""}`);
    return JSON.parse(json.choices[0].message.content).entities ?? [];
  } catch (error) {
    stats.failed++;
    errors.add(String(error).slice(0, 160));
    return undefined;
  }
}

const messages = JSON.parse(readFileSync(path, "utf8")).flatMap((sample, index) => {
  if (index < 5) return [];
  const rows = [];
  for (let s = 1; Array.isArray(sample.conversation[`session_${s}`]); s++)
    for (const turn of sample.conversation[`session_${s}`])
      rows.push({ key: `${index}/${turn.dia_id}`, text: `Sent on ${sample.conversation[`session_${s}_date_time`]}. ${turn.speaker} says: ${turn.text ?? ""}${turn.blip_caption ? ` [photo: ${turn.blip_caption}]` : ""}` });
  return rows;
});
const facts = {};
const run = (rows) => pool(rows, 24, async (row) => {
  if (stats.usd >= MAX_USD) return;
  const found = await extract(row.text);
  if (found) facts[row.key] = found;
});
const report = (label) => console.log(`FACTS ${label}: ${Object.keys(facts).length}/${messages.length} messages done; calls ${stats.calls}, failed ${stats.failed}; mean ${Math.round(stats.ms / stats.calls)} ms; cost $${stats.usd.toFixed(4)}`);

// A small sample first, to see that it answers and what the rest will cost.
await run(messages.slice(0, 100));
report("sample");
const projected = (stats.usd / Math.max(1, stats.calls - stats.failed)) * messages.length;
console.log(`FACTS projected cost $${projected.toFixed(4)}; example ${JSON.stringify(Object.values(facts)[3] ?? null).slice(0, 500)}`);
if (stats.failed <= 60 && projected <= MAX_USD) {
  await run(messages.slice(100));
  report("first pass");
  await run(messages.filter((row) => !facts[row.key]));
  report("after one retry");
}
for (const error of [...errors].slice(0, 3)) console.log(`FACTS error: ${error}`);
writeFileSync(out, JSON.stringify(facts));
