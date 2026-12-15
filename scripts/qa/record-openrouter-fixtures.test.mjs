import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LIVE_CASES, MODEL, PROVIDER_ROUTING, RESERVATION_MAX_USD, recordFixtures, redact, requestBody, streamUsage } from "./record-openrouter-fixtures.mjs";

test("requests pin GLM 5.3 Flash with the billing-core cheapest-provider routing", async () => {
  const source = await readFile("packages/billing-core/src/openrouter-plan-catalog.ts", "utf8");
  assert.match(source, /sort: "price", require_parameters: true/);
  assert.match(source, /quantizations: Object\.freeze\(\["fp8", "fp16", "bf16", "unknown"\]\)/);
  assert.match(source, /preferred_min_throughput: Object\.freeze\(\{ p90: 50 \}\), preferred_max_latency: Object\.freeze\(\{ p90: 3 \}\)/);
  assert.equal(MODEL, "z-ai/glm-5.3-flash");
  for (const liveCase of LIVE_CASES) {
    const body = requestBody(liveCase);
    assert.equal(body.model, MODEL);
    assert.deepEqual(body.provider, PROVIDER_ROUTING);
    assert.ok(body.max_tokens <= 64);
  }
});

test("redacts generation ids and reads usage from the final stream chunk", () => {
  assert.deepEqual(redact({ id: "gen-123-abc", nested: ["x gen-9 y"] }), { id: "gen-REDACTED", nested: ["x gen-REDACTED y"] });
  assert.deepEqual(streamUsage(["data: {\"choices\":[]}", ": OPENROUTER PROCESSING", "data: {\"usage\":{\"cost\":0.00001}}", "data: [DONE]"]),
    { cost: 0.00001 });
});

function fakeOpenRouter() {
  const calls = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.stream) {
      return new Response(["data: {\"id\":\"gen-1\",\"choices\":[{\"delta\":{\"content\":\"1\"}}]}",
        "data: {\"choices\":[{\"delta\":{\"content\":\" 2 3\"}}]}",
        "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"cost\":0.00002}}", "data: [DONE]"].join("\n"));
    }
    const message = body.tools
      ? { role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "get_time", arguments: "{\"city\":\"Lisbon\"}" } }] }
      : { role: "assistant", content: "ok" };
    return new Response(JSON.stringify({ id: "gen-abc", choices: [{ message }], usage: { prompt_tokens: 9, completion_tokens: 1, cost: 0.00001 } }));
  };
  return { calls, fetcher };
}

test("records three live cases, derives five failure shapes and settles the measured cost", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "or-fixtures-"));
  const ledgerPath = path.join(dir, "ledger.jsonl");
  await writeFile(ledgerPath, `${JSON.stringify({ type: "reservation", id: "r1", allocation: "glm", max_usd: RESERVATION_MAX_USD, status: "reserved",
    date: "2026-12-13T00:00:00Z", suite: "s", class: "T3", provider: "OpenRouter", model: "openrouter/z-ai/glm-5.3-flash", operation: "o", attempt: 1, evidence: "provider-live" })}\n`);
  const { calls, fetcher } = fakeOpenRouter();
  try {
    const result = await recordFixtures({ reservationId: "r1", reservationCommit: "c", outDir: path.join(dir, "out"), apiKey: "k",
      fetcher, ledgerPath, verifyReservation: () => ({ max_usd: RESERVATION_MAX_USD }), now: () => new Date("2026-12-13T00:00:00Z") });
    assert.equal(calls.length, 3);
    assert.equal(result.settled, true);
    assert.equal(result.actual_usd, 0.00004);
    const files = (await readdir(path.join(dir, "out"))).sort();
    assert.deepEqual(files, ["malformed-tool-json.json", "normal.json", "rate-limit-429.json", "server-error-5xx.json",
      "stream.json", "tool-call.json", "truncated-stream.json", "usage-cost-absent.json"]);
    const read = async (name) => JSON.parse(await readFile(path.join(dir, "out", `${name}.json`), "utf8"));
    assert.equal((await read("normal")).response.body.id, "gen-REDACTED");
    const absent = await read("usage-cost-absent");
    assert.equal(absent.recorded, false);
    assert.equal("usage" in absent.request, false);
    assert.equal("cost" in absent.response.body.usage, false);
    const malformed = await read("malformed-tool-json");
    assert.throws(() => JSON.parse(malformed.response.body.choices[0].message.tool_calls[0].function.arguments));
    const truncated = await read("truncated-stream");
    assert.equal(truncated.response.sse.includes("data: [DONE]"), false);
    assert.equal(truncated.response.sse.some((line) => line.includes("usage")), false);
    assert.equal((await read("rate-limit-429")).response.status, 429);
    const ledger = (await readFile(ledgerPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(ledger.at(-1).type, "settlement");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("refuses to spend without the key or with a reservation smaller than the quote", async () => {
  await assert.rejects(recordFixtures({ reservationId: "r", reservationCommit: "c", outDir: "x", apiKey: "" }), /OPENROUTER_API_KEY missing/);
  await assert.rejects(recordFixtures({ reservationId: "r", reservationCommit: "c", outDir: "x", apiKey: "k",
    verifyReservation: () => ({ max_usd: 0.001 }) }), /fixture_reservation_too_small/);
});

test("the committed providers/openrouter fixture set covers every spec 3.4 case and replays cleanly", async () => {
  const dir = "tests/fixtures/providers/openrouter";
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
  assert.deepEqual(names, ["malformed-tool-json", "normal", "rate-limit-429", "server-error-5xx", "stream", "tool-call",
    "truncated-stream", "usage-cost-absent"]);
  for (const name of names) {
    const raw = await readFile(path.join(dir, `${name}.json`), "utf8");
    assert.doesNotMatch(raw, /gen-(?!REDACTED)[A-Za-z0-9]/, `${name} keeps an unredacted generation id`);
    assert.doesNotMatch(raw, /sk-or-|Bearer /i, `${name} carries a credential`);
    const fixture = JSON.parse(raw);
    assert.equal(fixture.request.model, MODEL);
    assert.equal(fixture.recorded === true || typeof fixture.derived_from === "string", true);
  }
  const read = async (name) => JSON.parse(await readFile(path.join(dir, `${name}.json`), "utf8"));
  assert.equal(typeof (await read("normal")).response.body.usage.cost, "number");
  assert.equal("cost" in (await read("usage-cost-absent")).response.body.usage, false);
  const call = (await read("tool-call")).response.body.choices[0].message.tool_calls[0];
  assert.deepEqual(JSON.parse(call.function.arguments), { city: "Lisbon" });
  const malformed = (await read("malformed-tool-json")).response.body.choices[0].message.tool_calls[0].function.arguments;
  assert.throws(() => JSON.parse(malformed));
  const stream = (await read("stream")).response.sse;
  assert.equal(stream.at(-1), "data: [DONE]");
  assert.equal(typeof streamUsage(stream).cost, "number");
  const truncated = (await read("truncated-stream")).response.sse;
  assert.equal(truncated.includes("data: [DONE]"), false);
  assert.equal(streamUsage(truncated), null);
  assert.equal((await read("rate-limit-429")).response.status, 429);
  assert.equal((await read("server-error-5xx")).response.status >= 500, true);
});
