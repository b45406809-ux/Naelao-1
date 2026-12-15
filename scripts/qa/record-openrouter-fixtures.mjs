#!/usr/bin/env node
// W0.4: record the providers/openrouter/*.json fixtures named in master spec 3.4 with three tiny live
// GLM 5.3 Flash calls (cheapest-provider routing), then derive the failure shapes that cannot be
// provoked on purpose (usage.cost absent, malformed tool JSON, 429, 5xx, truncated stream) from them.
// Every live call asks for usage accounting, so each one settles from its own measured usage.cost.
// Derived fixtures say so (`recorded: false`, `derived_from`). Paid calls run only against a
// ledger reservation that is already on the remote default branch (same gate as the routing probe).
//
//   node scripts/qa/record-openrouter-fixtures.mjs quote
//   node scripts/qa/record-openrouter-fixtures.mjs run <reservation-id> <reservation-commit> <out-dir>
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyRemoteReservation } from "./run-openrouter-routing-probe.mjs";
import { settleSpend, markSpendUncertain } from "./spend-ledger.mjs";

export const MODEL = "z-ai/glm-5.3-flash";
// Mirrors OPENROUTER_CHEAPEST_PROVIDER_ROUTING in packages/billing-core (pinned by the test).
export const PROVIDER_ROUTING = Object.freeze({ sort: "price", require_parameters: true,
  quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } });
const MAX_TOKENS = 64;
// GLM 5.3 Flash list price is well under $1/M tokens; 3 calls x (~200 in + 64 out) stays far below this.
export const RESERVATION_MAX_USD = 0.02;
const LEDGER_PATH = "docs/quality/spend-ledger.jsonl";

const TOOL = { type: "function", function: { name: "get_time", description: "Current local time in a city.",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } };

export const LIVE_CASES = Object.freeze([
  { name: "normal", body: { messages: [{ role: "user", content: "Reply with the single word: ok" }], usage: { include: true } } },
  { name: "tool-call", body: { messages: [{ role: "user", content: "What time is it in Lisbon? Use the tool." }],
    tools: [TOOL], tool_choice: "required", usage: { include: true } } },
  { name: "stream", body: { messages: [{ role: "user", content: "Count: 1 2 3" }], stream: true, usage: { include: true } } },
]);

export function requestBody(liveCase) {
  return { model: MODEL, max_tokens: MAX_TOKENS, provider: { ...PROVIDER_ROUTING }, ...liveCase.body };
}

const GENERATION_ID = /\bgen-[A-Za-z0-9-]+/g;
export function redact(value) {
  return JSON.parse(JSON.stringify(value).replace(GENERATION_ID, "gen-REDACTED"));
}

export function streamUsage(lines) {
  let usage = null;
  for (const line of lines) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    try { const chunk = JSON.parse(line.slice(6)); if (chunk.usage) usage = chunk.usage; } catch { /* keep-alive or comment */ }
  }
  return usage;
}

export function deriveFixtures(recorded, capturedAt) {
  const tool = recorded["tool-call"];
  const malformed = structuredClone(tool.response);
  const call = malformed.body?.choices?.[0]?.message?.tool_calls?.[0];
  if (!call) throw new Error("fixture_tool_call_missing");
  call.function.arguments = call.function.arguments.slice(0, Math.max(1, Math.floor(call.function.arguments.length / 2)));
  const stream = recorded.stream.response.sse;
  const cut = stream.findIndex((line) => line.startsWith("data: {")) + 2;
  const absent = structuredClone(recorded.normal.response);
  if (absent.body?.usage) delete absent.body.usage.cost;
  const { usage: _usage, ...absentRequest } = recorded.normal.request;
  return {
    "usage-cost-absent": { case: "usage-cost-absent", recorded: false, derived_from: "normal", captured_at: capturedAt,
      note: "Recorded normal reply with usage.cost removed, as returned when usage accounting is not requested.",
      request: absentRequest, response: absent },
    "malformed-tool-json": { case: "malformed-tool-json", recorded: false, derived_from: "tool-call", captured_at: capturedAt,
      note: "Recorded tool call with its arguments string cut in half; models occasionally emit this.",
      request: tool.request, response: malformed },
    "rate-limit-429": { case: "rate-limit-429", recorded: false, derived_from: "OpenRouter error envelope", captured_at: capturedAt,
      request: recorded.normal.request,
      response: { status: 429, headers: { "retry-after": "2" },
        body: { error: { code: 429, message: "Rate limit exceeded: z-ai/glm-5.3-flash", metadata: { provider_name: "upstream" } } } } },
    "server-error-5xx": { case: "server-error-5xx", recorded: false, derived_from: "OpenRouter error envelope", captured_at: capturedAt,
      request: recorded.normal.request,
      response: { status: 502, body: { error: { code: 502, message: "Provider returned error", metadata: { provider_name: "upstream" } } } } },
    "truncated-stream": { case: "truncated-stream", recorded: false, derived_from: "stream", captured_at: capturedAt,
      note: "Recorded stream cut after its first content chunk: no finish_reason, usage or [DONE].",
      request: recorded.stream.request, response: { status: 200, sse: stream.slice(0, Math.max(1, cut)) } },
  };
}

async function callOpenRouter(apiKey, body, fetcher) {
  const response = await fetcher("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "x-title": "Naelao QA fixtures" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (body.stream) {
    return { status: response.status, sse: text.split(/\r?\n/).filter((line) => line.length > 0) };
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 500) }; }
  return { status: response.status, body: parsed };
}

export function caseCost(response) {
  const usage = response.body?.usage ?? streamUsage(response.sse ?? []);
  return typeof usage?.cost === "number" && Number.isFinite(usage.cost) ? usage.cost : null;
}

export async function recordFixtures({ reservationId, reservationCommit, outDir, apiKey = process.env.OPENROUTER_API_KEY,
  fetcher = fetch, verifyReservation = verifyRemoteReservation, ledgerPath = LEDGER_PATH, now = () => new Date() }) {
  if (!apiKey) throw new Error("OPENROUTER_API_KEY missing");
  const reservation = verifyReservation({ reservationId, reservationCommit, ledgerPath });
  if (reservation.max_usd < RESERVATION_MAX_USD) throw new Error("fixture_reservation_too_small");
  const capturedAt = now().toISOString();
  const recorded = {};
  const costs = [];
  try {
    for (const liveCase of LIVE_CASES) {
      const request = requestBody(liveCase);
      const response = redact(await callOpenRouter(apiKey, request, fetcher));
      recorded[liveCase.name] = { case: liveCase.name, recorded: true, captured_at: capturedAt, request, response };
      costs.push({ name: liveCase.name, status: response.status, cost: caseCost(response) });
    }
  } catch (error) {
    await markSpendUncertain({ ledgerPath, reservationId, reason: `fixture recording stopped after ${costs.length} calls` });
    throw error;
  }
  const all = { ...recorded, ...deriveFixtures(recorded, capturedAt) };
  const directory = resolve(outDir);
  await mkdir(directory, { recursive: true });
  await Promise.all(Object.entries(all).map(([name, fixture]) =>
    writeFile(resolve(directory, `${name}.json`), `${JSON.stringify(fixture, null, 2)}\n`)));

  const measured = costs.map((row) => row.cost);
  if (measured.some((cost) => cost === null)) {
    await markSpendUncertain({ ledgerPath, reservationId, reason: "fixture calls without measured usage.cost: "
      + costs.filter((row) => row.cost === null).map((row) => row.name).join(",") });
    return { files: Object.keys(all), costs, settled: false };
  }
  const total = Number(measured.reduce((sum, cost) => sum + cost, 0).toFixed(8));
  await settleSpend({ ledgerPath, reservationId, actualUsd: total, tokens: null,
    usageUnits: "openrouter usage.cost per call", receiptRef: `providers/openrouter fixtures ${capturedAt}` });
  return { files: Object.keys(all), costs, settled: true, actual_usd: total };
}

async function main(args) {
  const [command, reservationId, reservationCommit, outDir = "tests/fixtures/providers/openrouter"] = args;
  if (command === "quote") {
    process.stdout.write(`${JSON.stringify({ calls: LIVE_CASES.length, max_usd: RESERVATION_MAX_USD, model: `openrouter/${MODEL}` })}\n`);
    return;
  }
  if (command !== "run" || !reservationId || !reservationCommit) throw new Error("fixture_usage");
  const result = await recordFixtures({ reservationId, reservationCommit, outDir });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : "fixture_recording_failed"); process.exitCode = 1; }
}
