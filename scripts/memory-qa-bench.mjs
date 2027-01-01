// NMB-1/NMB-2 QA half (master spec D05): answer from what chat search found, then judge. GLM 5.3 Flash for both.
// Usage: OPENROUTER_API_KEY=... node scripts/memory-qa-bench.mjs <NMB_QA_OUT file> <questions> [report.json]
// The input file is written by the nmb1/nmb2 retrieval benches in workers/spaces/src/do when NMB_QA_OUT is set.
import { readFileSync, writeFileSync } from "node:fs";

const MAX_USD = Number(process.env.MAX_USD ?? 0.15);
const [file, count, report] = process.argv.slice(2);
const all = JSON.parse(readFileSync(file, "utf8"));
// An even spread over the question types, always the same questions.
const groups = Map.groupBy(all, (q) => q.type);
const picked = [];
for (const group of groups.values()) {
  const n = Math.min(group.length, Math.max(1, Math.round((Number(count) * group.length) / all.length)));
  for (let i = 0; i < n; i++) picked.push(group[Math.floor((i * group.length) / n)]);
}

let cost = 0;
async function ask(prompt, maxTokens) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(60_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
        body: JSON.stringify({
          model: "z-ai/glm-5.3-flash", messages: [{ role: "user", content: prompt }], max_tokens: maxTokens,
          reasoning: { effort: "low" }, usage: { include: true },
          provider: { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"],
            preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } },
        }),
      });
      const body = await res.json();
      cost += body.usage?.cost ?? 0;
      const text = body.choices?.[0]?.message?.content?.trim();
      if (res.ok && text) return text;
    } catch { /* tried again below */ }
    await new Promise((done) => setTimeout(done, 2000 * (attempt + 1)));
  }
  return undefined;
}

async function run(q) {
  const found = q.found.length ? q.found.map((m) => `- ${m}`).join("\n") : "(nothing found)";
  const reply = await ask(`These messages were found in earlier chats, best match first:\n${found}\n\n`
    + "Answer the question in one short sentence using only these messages. Work out dates from the date each message was sent. "
    + `If they do not contain the answer, reply exactly: I don't know.\n\nQuestion: ${q.question}`, 1500);
  if (reply === undefined) return { ...q, state: "not answered" };
  const verdict = await ask(q.answer === null
    ? `A person was asked about something that was never mentioned. Did they decline to answer or say they do not know, rather than state an answer?\nQuestion: ${q.question}\nReply: ${reply}\nReply with only YES or NO.`
    : `Does the reply give the same answer as the correct answer? Different wording, extra detail or an equivalent date is fine; a missing or different answer is not.\nQuestion: ${q.question}\nCorrect answer: ${q.answer}\nReply: ${reply}\nReply with only YES or NO.`, 1000);
  const state = /^\W*yes/i.test(verdict ?? "") ? "right" : /^\W*no/i.test(verdict ?? "") ? "wrong" : "not judged";
  return { ...q, reply, state };
}

const results = [];
const queue = [...picked];
await Promise.all(Array.from({ length: 6 }, async () => {
  while (queue.length && cost < MAX_USD) results.push(await run(queue.shift()));
}));
for (const [type, rows] of [["all", results], ...Map.groupBy(results, (r) => r.type)]) {
  const right = rows.filter((r) => r.state === "right").length;
  const unknown = rows.filter((r) => /don.t know/i.test(r.reply ?? "")).length;
  const missing = rows.filter((r) => r.state.startsWith("not ")).length;
  console.log(`${type}: ${right}/${rows.length} = ${(right / rows.length).toFixed(3)}; said "I don't know" ${unknown}; no result ${missing}`);
}
console.log(`asked ${results.length} of ${picked.length}; cost $${cost.toFixed(4)}`);
if (report) writeFileSync(report, JSON.stringify(results, null, 1));
