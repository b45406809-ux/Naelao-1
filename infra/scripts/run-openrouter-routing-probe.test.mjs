import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveRoutingProbe, quoteRoutingProbe, runReservedRoutingProbe, verifyRemoteReservation, verifyLocalReservation } from "../../scripts/qa/run-openrouter-routing-probe.mjs";

test("routing probe reservation bounds all calls and rejects oversized batches", () => {
  assert.deepEqual(quoteRoutingProbe(3, "routing"), { calls: 15, perCallMaxUsd: 0.0105, maxUsd: 0.1575 });
  assert.throws(() => quoteRoutingProbe(11, "tiers"), /trials_out_of_range/);
  assert.throws(() => quoteRoutingProbe(1, "other"), /mode_invalid/);
});

test("remote admission requires an open reservation in an ancestor commit and remote tip", () => {
  const reservation = { type: "reservation", id: "probe-1", allocation: "glm", max_usd: 0.01 };
  const ledger = JSON.stringify(reservation);
  const gitCalls = [];
  const row = verifyRemoteReservation({ reservationId: "probe-1", reservationCommit: "a".repeat(40), ledgerPath: "ledger.jsonl",
    gitExec: (args) => {
      gitCalls.push(args);
      if (args[0] === "show") return ledger;
      return "";
    } });
  assert.equal(row.id, "probe-1");
  assert.deepEqual(gitCalls.slice(0, 2), [["fetch", "origin", "Mcbt5s-Backup-2"], ["merge-base", "--is-ancestor", "a".repeat(40), "FETCH_HEAD"]]);
  assert.throws(() => verifyRemoteReservation({ reservationId: "probe-1", reservationCommit: "bad", gitExec: () => ledger }), /commit_invalid/);
  assert.throws(() => verifyRemoteReservation({ reservationId: "missing", reservationCommit: "a".repeat(40), ledgerPath: "ledger.jsonl",
    gitExec: () => ledger }), /reservation_not_pushed/);
  assert.throws(() => verifyRemoteReservation({ reservationId: "probe-1", reservationCommit: "a".repeat(40), ledgerPath: "ledger.jsonl",
    gitExec: (args) => args[1]?.startsWith("FETCH_HEAD:") ? `${ledger.trimEnd()}\n{"type":"uncertain","reservation_id":"probe-1"}\n` : ledger }), /requires_reconciliation/);
});

test("the underlying probe rejects a forged admission marker without a pushed reservation", () => {
  const result = spawnSync(process.execPath, ["scripts/openrouter-routing-probe.mjs", "1", "routing"], {
    encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "test-only", NAELAO_ROUTING_PROBE_ADMITTED: "yes" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires a pushed reservation ID and commit/);
});

test("routing probe settles measured batch cost and keeps unknown outcomes reserved", async () => {
  const directory = await mkdtemp(join(tmpdir(), "routing-probe-ledger-"));
  const ledgerPath = join(directory, "ledger.jsonl");
  try {
    await reserveRoutingProbe({ trials: 1, mode: "tiers", id: "probe-settled", ledgerPath });
    assert.equal((await verifyLocalReservation({ reservationId: "probe-settled", ledgerPath })).id, "probe-settled");
    const run = await runReservedRoutingProbe({ trials: 1, mode: "tiers", reservationId: "probe-settled", reservationCommit: "a".repeat(40),
      ledgerPath, apiKey: "fake-key", verifyReservation: () => ({ id: "probe-settled", max_usd: 0.06 }),
      runner: async () => ({ stdout: Array.from({ length: 5 }, (_, index) => JSON.stringify({ name: `case-${index}`, cost: 0.0002, in_tok: 10, out_tok: 2 })).join("\n") }) });
    assert.equal(run.rows.length, 5);
    let rows = (await readFile(ledgerPath, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(rows.at(-1).type, "settlement");
    assert.equal(rows.at(-1).actual_usd, 0.001);
    await assert.rejects(verifyLocalReservation({ reservationId: "probe-settled", ledgerPath }), /closed_or_uncertain/);

    await reserveRoutingProbe({ trials: 1, mode: "routing", id: "probe-unknown", ledgerPath });
    await assert.rejects(runReservedRoutingProbe({ trials: 1, mode: "routing", reservationId: "probe-unknown", reservationCommit: "b".repeat(40),
      ledgerPath, apiKey: "fake-key", verifyReservation: () => ({ id: "probe-unknown", max_usd: 0.06 }),
      runner: async () => ({ stdout: JSON.stringify({ name: "one", cost: 0.0001 }) }) }), /receipt_incomplete/);
    rows = (await readFile(ledgerPath, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(rows.at(-1).type, "uncertain");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
