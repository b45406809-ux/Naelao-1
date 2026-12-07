import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ALLOCATIONS_USD, markSpendUncertain, releaseSpend, reserveSpend, settleSpend, summarizeSpend } from "./spend-ledger.mjs";

async function withLedger(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "naelao-spend-ledger-"));
  const ledgerPath = path.join(dir, "spend.jsonl");
  try { await run(ledgerPath); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

const request = (ledgerPath, id, maxUsd = 0.1) => reserveSpend({ ledgerPath, id, suite: "W0 test", costClass: "T1",
  provider: "local", model: "fixture", operation: "unit test", maxUsd, allocation: "glm" });

test("ledger counts historical charges and reserves against global and allocation caps", async () => {
  assert.equal(Math.round(Object.values(ALLOCATIONS_USD).reduce((sum, amount) => sum + amount, 0) * 100), 200);
  assert.equal(ALLOCATIONS_USD.decisions, 0.1);
  assert.equal(ALLOCATIONS_USD.reserve, 0.15);
  const summary = summarizeSpend([{ type: "charge", amount_usd: 0.00003068, allocation: "glm" }]);
  assert.equal(summary.charged_usd, 0.00003068);
  assert.ok(summary.remaining_usd < 2);
  await withLedger(async (ledgerPath) => {
    await request(ledgerPath, "one", 0.1);
    await assert.rejects(request(ledgerPath, "two", 0.8), /spend_budget_exceeded/);
    assert.equal(summarizeSpend(JSON.parse(`[${(await readFile(ledgerPath, "utf8")).trim().split("\n").join(",")}]`)).outstanding_usd, 0.1);
  });
});

test("settlement closes once and records measured over-reservation costs", async () => {
  await withLedger(async (ledgerPath) => {
    await request(ledgerPath, "settle-me", 0.01);
    const settled = await settleSpend({ ledgerPath, reservationId: "settle-me", actualUsd: 0.02, tokens: 123, receiptRef: "receipt" });
    assert.equal(settled.entry.status, "settled_over_reservation");
    assert.equal(settled.summary.charged_usd, 0.02);
    await assert.rejects(settleSpend({ ledgerPath, reservationId: "settle-me", actualUsd: 0 }), /already_closed/);
  });
});

test("uncertain attempts retain their reservation; release requires confirmed no-charge", async () => {
  await withLedger(async (ledgerPath) => {
    await request(ledgerPath, "uncertain-one", 0.05);
    const uncertain = await markSpendUncertain({ ledgerPath, reservationId: "uncertain-one", reason: "provider timeout" });
    assert.equal(uncertain.summary.outstanding_usd, 0.05);
    await assert.rejects(releaseSpend({ ledgerPath, reservationId: "uncertain-one", reason: "maybe free" }), /confirmed_no_charge/);
    await releaseSpend({ ledgerPath, reservationId: "uncertain-one", reason: "receipt confirms no dispatch", noChargeConfirmed: true });
    assert.equal(summarizeSpend(await (async () => (await readFile(ledgerPath, "utf8")).trim().split("\n").map(JSON.parse))()).outstanding_usd, 0);
  });
});

test("concurrent reservations serialize under the ledger lock", async () => {
  await withLedger(async (ledgerPath) => {
    const results = await Promise.allSettled([request(ledgerPath, "parallel-a", 0.5), request(ledgerPath, "parallel-b", 0.5)]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected" && /budget_exceeded/.test(result.reason.message)).length, 1);
  });
});
