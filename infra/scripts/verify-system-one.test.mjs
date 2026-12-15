import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRequest, resolveSmokeModel, runSmoke, validateResponse } from "./verify-system-one.mjs";

test("builds a Clef Flash request for the OpenRouter Decisions API", () => {
  assert.equal(buildRequest().model, "cloudflare/clef-flash");
  assert.deepEqual(buildRequest().questions.decision.criteria, { SAFE: null, UNSAFE: null });
  assert.equal(resolveSmokeModel("@cf/cloudflare/clef-flash"), "cloudflare/clef-flash");
  assert.equal(resolveSmokeModel("jev-latest"), "cloudflare/clef-flash");
  assert.equal(resolveSmokeModel("perplexity/pplx-decider-flash-v1.2"), "cloudflare/clef-flash");
  assert.equal(resolveSmokeModel("perplexity/pplx-decider-v1.2"), "cloudflare/clef-flash");
});

test("validates an OpenRouter decision response and reports latency", async () => {
  const directory = await mkdtemp(join(tmpdir(), "system-one-spend-"));
  const ledgerPath = join(directory, "ledger.jsonl");
  try {
  const result = await runSmoke({ ledgerPath, maxUsd: 0.001,
    apiKey: "secret",
    fetcher: async (url, init) => {
      assert.equal(url, "https://openrouter.ai/api/alpha/decisions");
      const body = JSON.parse(init.body);
      assert.equal(body.model, "cloudflare/clef-flash");
      assert.equal(body.questions.decision.type, "choice");
      return new Response(JSON.stringify({
        model: "cloudflare/clef-flash",
        answers: { decision: { type: "choice", choice: "SAFE", confidence: 0.99, probabilities: { SAFE: 0.99, UNSAFE: 0.01 } } },
        id: "provider-receipt-1", usage: { input_tokens: 3, output_tokens: 0, cost: 0.00002 },
      }), { status: 200 });
    },
  });
  assert.equal(result.provider, "openrouter");
  assert.equal(result.choice, "SAFE");
  assert.equal(result.usage.output_tokens, 0);
  const rows = (await readFile(ledgerPath, "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows[0].type, "reservation");
  assert.equal(rows[0].evidence, "provider-live");
  assert.equal(rows[1].type, "settlement");
  assert.equal(rows[1].actual_usd, 0.00002);
  assert.equal(rows[1].receipt_ref, "provider-receipt-1");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("requires a bounded spend admission before dispatch", async () => {
  let dispatched = false;
  await assert.rejects(runSmoke({ apiKey: "secret", fetcher: async () => { dispatched = true; throw new Error("unexpected"); } }), /SYSTEM_ONE_MAX_USD/);
  assert.equal(dispatched, false);
});

test("retains an uncertain reservation when the provider omits its measured cost", async () => {
  const directory = await mkdtemp(join(tmpdir(), "system-one-spend-"));
  const ledgerPath = join(directory, "ledger.jsonl");
  try {
    await assert.rejects(runSmoke({ ledgerPath, maxUsd: 0.001, apiKey: "secret", taskId: "system-one-unknown-cost",
      fetcher: async () => Response.json({ model: "cloudflare/clef-flash", usage: { input_tokens: 3, output_tokens: 0 },
        answers: { decision: { type: "choice", choice: "SAFE", confidence: 0.99, probabilities: { SAFE: 0.99, UNSAFE: 0.01 } } } }) }), /reservation retained/);
    const rows = (await readFile(ledgerPath, "utf8")).trim().split("\n").map(JSON.parse);
    assert.deepEqual(rows.map((row) => row.type), ["reservation", "uncertain"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("rejects malformed provider output", () => {
  assert.throws(() => validateResponse({ model: "cloudflare/clef-flash", answers: { decision: { type: "choice", choice: "MAYBE" } } }), /system_one_invalid_choice/);
});
