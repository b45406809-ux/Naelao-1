// Temporary (token cut, 2026-12-31): sends the old and new first-step requests to OpenRouter and prints, per variant,
// how many tasks picked an accepted tool, the tokens and the cost. Stops at MAX_USD.
import { readFileSync } from "node:fs";

const MAX_USD = 0.18;
const variants = { old: process.argv[2], new: process.argv[3] };
const rows = Object.fromEntries(Object.entries(variants).map(([name, file]) => [name, JSON.parse(readFileSync(file, "utf8"))]));
const total = Object.fromEntries(Object.keys(rows).map((name) => [name, { run: 0, passed: 0, failed: [], input: 0, cached: 0, output: 0, usd: 0 }]));
let spent = 0;

async function send(body) {
  const { stream: _stream, stream_options: _options, user: _user, ...request } = body;
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ ...request, usage: { include: true } }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

// Old and new alternate task by task, so a stop or a slow provider hits both alike.
for (let index = 0; index < rows.old.length && spent < MAX_USD; index++) {
  const results = {};
  for (const name of Object.keys(rows)) {
    const row = rows[name][index];
    try { results[name] = { row, reply: await send(row.body) }; } catch (error) { console.log(`${row.id} ${name} error ${error.message}`); }
  }
  for (const { reply } of Object.values(results)) spent += reply.usage?.cost ?? 0;
  if (Object.keys(results).length !== 2) continue;
  for (const [name, { row, reply }] of Object.entries(results)) {
    const chosen = reply.choices?.[0]?.message?.tool_calls?.[0]?.function?.name ?? "none";
    const sum = total[name];
    sum.run++;
    if (row.accepted.includes(chosen)) sum.passed++; else sum.failed.push(`${row.id}:${chosen}`);
    sum.input += reply.usage?.prompt_tokens ?? 0;
    sum.cached += reply.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    sum.output += reply.usage?.completion_tokens ?? 0;
    sum.usd += reply.usage?.cost ?? 0;
    console.log(`${row.id} ${row.role} ${name} chose ${chosen} ${row.accepted.includes(chosen) ? "pass" : "FAIL"} in=${reply.usage?.prompt_tokens}`);
  }
}
console.log(`RESULT ${JSON.stringify(total)} spent=${spent.toFixed(4)}`);
