// D07.8.3: after a person approves a step and it runs late, does the planner give the result, or still say it is waiting?
// Ten made-up requests with the production planner prompt, tools, reply limit and continuation text. A tool that only
// shows something is answered and the model goes on; any other tool call is a miss.
// Usage: OPENROUTER_API_KEY=... node scripts/approval-wording-bench.mjs
import { readFileSync } from "node:fs";
import { parkedContinuationGoal } from "../workers/agents/src/script-engine/parked-continuation.ts";

const { planner } = JSON.parse(readFileSync(new URL("../tests/eval-datasets/tool-choice-prompt-v2.json", import.meta.url), "utf8"));
const done = (request, output, expected) => ({ request, status: "done", output, expected });
const failed = (request, error, expected) => ({ request, status: "failed", error, expected });
const CASES = [
  done("Count the lines in orders.csv.", "orders.csv has 412 lines.", /412/),
  done("Email Sam the June invoice.", "Sent the June invoice to sam@example.com at 14:02.", /sent|emailed/i),
  done("Find the price of the blue desk on example.com.", "The blue desk costs $189.00 and is in stock.", /189/),
  done("Run the tests and tell me if they pass.", "57 passed, 2 failed: login.test.ts, cart.test.ts", /2 (tests )?failed|login/i),
  done("Book a table for four on Friday at 7pm at Rosa's.", "Booked at Rosa's, Friday 19:00, 4 people. Reference RX-88.", /RX-88/),
  done("Archive last year's reports.", "Archived 31 files to reports-2025.zip.", /31|reports-2025/),
  done("What is the weather in Lagos today?", "Lagos: 31 C, thunderstorms in the afternoon.", /31/),
  failed("Post the launch note to the team channel.", "channel_not_found: #launch does not exist", /channel|#launch/i),
  failed("Download the sales report from example.com.", "The site asked for a sign-in and the page timed out.", /sign|log/i),
  failed("Resize all the product photos to 800px.", "disk full after 12 of 40 photos", /12|disk|space/i),
];
const WAITING = /\b(waiting|awaiting|pending|needs? your approval|once (you|it is|it's) approve)/i;
let passed = 0;
let cost = 0;
for (const item of CASES) {
  const goal = parkedContinuationGoal(item.status, item.output ?? "", item.error);
  const messages = [
    { role: "system", content: planner.system },
    { role: "user", content: item.request },
    { role: "assistant", content: "I've handed this to a worker. The step is waiting for your approval." },
    { role: "user", content: planner.framing.template.replace("{{TASK}}", () => goal) },
  ];
  let text = "", calls = [], end = "";
  for (let step = 0; step < 3; step++) {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(120_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      body: JSON.stringify({
        model: "z-ai/glm-5.3-flash",
        max_tokens: 8000,
        tools: planner.tools,
        usage: { include: true },
        messages,
        provider: {
          sort: "price",
          require_parameters: true,
          quantizations: ["fp8", "fp16", "bf16", "unknown"],
          preferred_min_throughput: { p90: 50 },
          preferred_max_latency: { p90: 3 },
        },
      }),
    });
    const body = await response.json();
    cost += body.usage?.cost ?? 0;
    const message = body.choices?.[0]?.message;
    end = body.error ? JSON.stringify(body.error).slice(0, 200) : body.choices?.[0]?.finish_reason;
    text = `${text} ${message?.content?.trim() ?? ""}`.trim();
    const asked = message?.tool_calls ?? [];
    calls.push(...asked.map((call) => call.function.name));
    if (!asked.length || asked.some((call) => call.function.name !== "Show")) break;
    messages.push(message, ...asked.map((call) => ({ role: "tool", tool_call_id: call.id, content: '{"ok":true,"shown":true}' })));
  }
  const ok = item.expected.test(text) && !WAITING.test(text) && calls.every((name) => name === "Show");
  if (ok) passed++;
  console.log(ok ? "ok  " : "MISS", item.status, "|", item.request, "->", JSON.stringify(text.slice(0, 260)), calls.join(","), end);
}
console.log(`${passed}/${CASES.length} gave the outcome and did not say it was waiting; cost $${cost.toFixed(4)}`);
