// Measures GLM 5.3 Flash on OpenRouter under different provider-routing settings, with an
// agent-shaped request (system prompt of agent size, tools, forced tool call). Prints timings,
// the provider OpenRouter picked and whether the tool call was right. Never prints the key.
// Usage: OPENROUTER_API_KEY=... node scripts/openrouter-routing-probe.mjs [trials]

const key = process.env.OPENROUTER_API_KEY;
if (!key) { console.error("OPENROUTER_API_KEY missing"); process.exit(1); }
const trials = Number(process.argv[2] ?? 3);
// "routing" compares provider-routing variants; "tiers" measures the product's speed tiers and
// thinking levels (cost, latency, reasoning tokens) so the UI's cost multipliers are evidence-based.
const mode = process.argv[3] ?? "routing";
const MODEL = "z-ai/glm-5.3-flash";

const NO_4BIT = ["fp8", "fp16", "bf16", "unknown"];
const STANDARD = { sort: "price", require_parameters: true, quantizations: NO_4BIT, preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } };
const TIER_VARIANTS = {
  speed_standard: { provider: STANDARD },
  speed_fast_capped_latency: { provider: { sort: "latency", require_parameters: true, quantizations: NO_4BIT, max_price: { prompt: 0.16, completion: 0.5 } } },
  speed_very_fast: { provider: { sort: "latency", require_parameters: true, quantizations: NO_4BIT } },
  speed_ultra: { provider: { sort: "throughput", require_parameters: true, quantizations: NO_4BIT } },
  think_default: { provider: STANDARD },
  think_effort_low: { provider: STANDARD, reasoning: { effort: "low" } },
  think_budget_512: { provider: STANDARD, reasoning: { max_tokens: 512 } },
  think_budget_2048: { provider: STANDARD, reasoning: { max_tokens: 2048 } },
  think_budget_8192: { provider: STANDARD, reasoning: { max_tokens: 8192 } },
  think_enabled: { provider: STANDARD, reasoning: { enabled: true } },
  think_effort_high_zai: { provider: { only: ["z-ai"], require_parameters: true }, reasoning: { effort: "high" } },
};
const ROUTING_VARIANTS = {
  current_price: { sort: "price", require_parameters: true },
  price_no_fp4: { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"] },
  price_fast_pref: { sort: "price", require_parameters: true, preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } },
  price_no_fp4_fast_pref: { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } },
  throughput: { sort: "throughput", require_parameters: true },
};
const VARIANTS = mode === "tiers" ? TIER_VARIANTS : Object.fromEntries(Object.entries(ROUTING_VARIANTS).map(([k, provider]) => [k, { provider }]));

// ~8k tokens of agent-like instructions so prompt processing matches a real run.
const filler = Array.from({ length: 160 }, (_, i) =>
  `Rule ${i + 1}: when working in a project workspace, prefer the smallest correct change, read files before editing them, keep answers short, and report what you changed.`).join("\n");
const system = `You are a project assistant that completes tasks by calling tools. Call exactly one tool per turn.\n${filler}`;
const tools = [
  { type: "function", function: { name: "write_file", description: "Create or overwrite a file in the workspace.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "run_shell", description: "Run a shell command in the workspace.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } },
  { type: "function", function: { name: "final_answer", description: "Reply to the user and end the task.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } },
];
const user = mode === "tiers"
  ? "A shop sells pens at 3 for $2 and notebooks at $5 each, with 10% off orders over $20. Work out the cheapest total for 7 pens and 3 notebooks, then save just the final dollar amount (like $21.60) to notes/total.md."
  : "Create a file notes/todo.md whose content is exactly the line '- buy milk'.";

function judge(call) {
  if (mode === "tiers") {
    // 7 pens = 2 sets of 3 ($4) + 1 pen; a single pen at 2/3 dollar = 4.6667 -> pens 4.67, notebooks 15, total 19.67 (no discount).
    if (!call || call.function?.name !== "write_file") return `wrong_tool:${call?.function?.name ?? "none"}`;
    try { const a = JSON.parse(call.function.arguments); return /19\.6[67]/.test(a.content ?? "") ? "ok" : `wrong_args:${(a.content ?? "").slice(0, 40)}`; } catch { return "bad_json"; }
  }
  if (!call || call.function?.name !== "write_file") return `wrong_tool:${call?.function?.name ?? "none"}`;
  try {
    const a = JSON.parse(call.function.arguments);
    return a.path?.replace(/^\.?\//, "") === "notes/todo.md" && a.content?.trim() === "- buy milk" ? "ok" : `wrong_args:${call.function.arguments.slice(0, 80)}`;
  } catch { return "bad_json"; }
}

async function once(name, extra) {
  const started = Date.now();
  let firstByte = 0, providerName = "?", usage = {}, text = "", calls = {};
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-title": "naelao-routing-probe" },
    body: JSON.stringify({ model: MODEL, stream: true, max_tokens: 12000, tool_choice: "required", tools, ...extra,
      usage: { include: true }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    signal: AbortSignal.timeout(120_000),
  }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
  if (!res.ok) return { name, ok: false, status: res.status, ms: Date.now() - started, err: (await res.text()).slice(0, 200) };
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    if (!firstByte) firstByte = Date.now() - started;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:") || line === "data: [DONE]") continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
      if (j.provider) providerName = j.provider;
      if (j.usage) usage = j.usage;
      const d = j.choices?.[0]?.delta ?? {};
      if (d.content) text += d.content;
      for (const tc of d.tool_calls ?? []) {
        const c = (calls[tc.index ?? 0] ??= { function: { name: "", arguments: "" } });
        if (tc.function?.name) c.function.name += tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      }
    }
  }
  const ms = Date.now() - started;
  const out = usage.completion_tokens ?? 0;
  return { name, ok: true, provider: providerName, ms, ttfb_ms: firstByte, in_tok: usage.prompt_tokens, out_tok: out,
    reasoning_tok: usage.completion_tokens_details?.reasoning_tokens ?? 0,
    tok_per_s: out && ms > firstByte ? Math.round(out / ((ms - firstByte) / 1000)) : null, cost: usage.cost, verdict: judge(calls[0]) };
}

const rows = [];
for (let t = 0; t < trials; t++) for (const [name, extra] of Object.entries(VARIANTS)) {
  const r = await once(name, extra); rows.push(r); console.log(JSON.stringify(r));
}
console.log("\nSUMMARY");
for (const name of Object.keys(VARIANTS)) {
  const rs = rows.filter((r) => r.name === name); const ok = rs.filter((r) => r.ok);
  const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
  console.log(`${name.padEnd(24)} median_ms=${med(ok.map((r) => r.ms))} max_ms=${Math.max(0, ...ok.map((r) => r.ms))} ttfb=${med(ok.map((r) => r.ttfb_ms))} correct=${rs.filter((r) => r.verdict === "ok").length}/${rs.length} cost=${med(ok.map((r) => r.cost))} out_tok=${med(ok.map((r) => r.out_tok))} reasoning_tok=${med(ok.map((r) => r.reasoning_tok))} providers=${[...new Set(ok.map((r) => r.provider))].join(",")}`);
}
