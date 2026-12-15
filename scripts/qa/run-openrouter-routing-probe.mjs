#!/usr/bin/env node
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { reserveSpend, settleSpend, markSpendUncertain } from "./spend-ledger.mjs";

const execFileAsync = promisify(execFile);
const LEDGER_PATH = "docs/quality/spend-ledger.jsonl";
const MAX_TRIALS = 10;
const VARIANT_COUNT = 5;
const MAX_INPUT_TOKENS = 30_000;
const MAX_OUTPUT_TOKENS = 12_000;
const MAX_INPUT_USD_PER_MILLION = 0.15;
const MAX_OUTPUT_USD_PER_MILLION = 0.50;
const PER_CALL_BOUND_USD = Number(((MAX_INPUT_TOKENS * MAX_INPUT_USD_PER_MILLION + MAX_OUTPUT_TOKENS * MAX_OUTPUT_USD_PER_MILLION) / 1_000_000).toFixed(6));

export function quoteRoutingProbe(trials, mode = "routing") {
  if (!Number.isSafeInteger(trials) || trials < 1 || trials > MAX_TRIALS) throw new Error("routing_probe_trials_out_of_range");
  if (mode !== "routing" && mode !== "tiers") throw new Error("routing_probe_mode_invalid");
  const calls = trials * VARIANT_COUNT;
  return { calls, perCallMaxUsd: PER_CALL_BOUND_USD, maxUsd: Number((calls * PER_CALL_BOUND_USD).toFixed(6)) };
}

export async function reserveRoutingProbe({ trials, mode = "routing", id, ledgerPath = LEDGER_PATH }) {
  const quote = quoteRoutingProbe(trials, mode);
  const entryId = id ?? `routing-probe:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
  const result = await reserveSpend({ ledgerPath, id: entryId, suite: "OpenRouter routing probe", costClass: "T3", provider: "OpenRouter",
    model: "openrouter/z-ai/glm-5.3-flash", operation: `${mode} batch (${quote.calls} calls; ${MAX_INPUT_TOKENS} input / ${MAX_OUTPUT_TOKENS} output token bounds)`,
    maxUsd: quote.maxUsd, allocation: "glm", evidence: "provider-live" });
  return { ...result, quote };
}

function parseLedger(raw) {
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

export function verifyRemoteReservation({ reservationId, reservationCommit, ledgerPath = LEDGER_PATH, gitExec = (args) => execFileSync("git", args, { encoding: "utf8" }) }) {
  if (!/^[0-9a-f]{40,64}$/i.test(reservationCommit ?? "")) throw new Error("routing_probe_reservation_commit_invalid");
  gitExec(["fetch", "origin", "Mcbt5s-Backup-2"]);
  gitExec(["merge-base", "--is-ancestor", reservationCommit, "FETCH_HEAD"]);
  const committedRows = parseLedger(gitExec(["show", `${reservationCommit}:${ledgerPath}`]));
  const remoteRows = parseLedger(gitExec(["show", `FETCH_HEAD:${ledgerPath}`]));
  const reservation = committedRows.find((row) => row.type === "reservation" && row.id === reservationId);
  if (!reservation || reservation.allocation !== "glm") throw new Error("routing_probe_reservation_not_pushed");
  if (!remoteRows.some((row) => row.type === "reservation" && row.id === reservationId)) throw new Error("routing_probe_reservation_missing_from_remote_tip");
  if (remoteRows.some((row) => ["settlement", "release"].includes(row.type) && row.reservation_id === reservationId))
    throw new Error("routing_probe_reservation_already_closed");
  if (remoteRows.some((row) => row.type === "uncertain" && row.reservation_id === reservationId))
    throw new Error("routing_probe_reservation_requires_reconciliation");
  return reservation;
}

export async function verifyLocalReservation({ reservationId, ledgerPath = LEDGER_PATH }) {
  const rows = parseLedger(await readFile(ledgerPath, "utf8"));
  const reservation = rows.find((row) => row.type === "reservation" && row.id === reservationId);
  if (!reservation || reservation.allocation !== "glm") throw new Error("routing_probe_local_reservation_missing");
  if (rows.some((row) => ["settlement", "release", "uncertain"].includes(row.type) && row.reservation_id === reservationId))
    throw new Error("routing_probe_local_reservation_closed_or_uncertain");
  return reservation;
}

function resultRows(output) {
  return output.split(/\r?\n/).flatMap((line) => {
    try { const value = JSON.parse(line); return value && typeof value.name === "string" ? [value] : []; }
    catch { return []; }
  });
}

export async function runReservedRoutingProbe({ trials, mode = "routing", reservationId, reservationCommit,
  ledgerPath = LEDGER_PATH, apiKey = process.env.OPENROUTER_API_KEY, verifyReservation = verifyRemoteReservation,
  runner = execFileAsync } = {}) {
  if (!apiKey) throw new Error("OPENROUTER_API_KEY missing");
  const quote = quoteRoutingProbe(trials, mode);
  const reservation = verifyReservation({ reservationId, reservationCommit, ledgerPath });
  if (reservation.max_usd < quote.maxUsd) throw new Error("routing_probe_reservation_too_small");
  await verifyLocalReservation({ reservationId, ledgerPath });

  let output = "";
  try {
    const result = await runner(process.execPath, ["scripts/openrouter-routing-probe.mjs", String(trials), mode, reservationId, reservationCommit], {
      env: { ...process.env, OPENROUTER_API_KEY: apiKey, NAELAO_ROUTING_PROBE_ADMITTED: "yes" },
      timeout: 14 * 60_000, maxBuffer: 2 * 1024 * 1024,
    });
    output = result.stdout;
  } catch (error) {
    output = `${error.stdout ?? ""}\n${error.stderr ?? ""}`;
    const partial = resultRows(output);
    const costValues = partial.map((row) => row.cost);
    if (partial.length === quote.calls && costValues.every((cost) => typeof cost === "number" && Number.isFinite(cost) && cost >= 0)) {
      await settleSpend({ ledgerPath, reservationId, actualUsd: costValues.reduce((sum, cost) => sum + cost, 0),
        tokens: partial.reduce((sum, row) => sum + (row.in_tok ?? 0) + (row.out_tok ?? 0), 0), receiptRef: "routing-probe-partial-output" });
    } else await markSpendUncertain({ ledgerPath, reservationId, reason: "routing probe terminated without complete measured cost receipts" });
    throw error;
  }
  const rows = resultRows(output);
  const costValues = rows.map((row) => row.cost);
  if (rows.length !== quote.calls || costValues.some((cost) => typeof cost !== "number" || !Number.isFinite(cost) || cost < 0)) {
    await markSpendUncertain({ ledgerPath, reservationId, reason: "routing probe omitted complete measured cost receipts" });
    throw new Error("routing_probe_receipt_incomplete; reservation retained for reconciliation");
  }
  await settleSpend({ ledgerPath, reservationId, actualUsd: costValues.reduce((sum, cost) => sum + cost, 0),
    tokens: rows.reduce((sum, row) => sum + (row.in_tok ?? 0) + (row.out_tok ?? 0), 0), receiptRef: "routing-probe-batch" });
  return { rows, quote, output };
}

async function main(args) {
  const [command, rawTrials, mode = "routing", reservationId, reservationCommit] = args;
  const trials = Number(rawTrials);
  if (command === "reserve") {
    const result = await reserveRoutingProbe({ trials, mode, id: reservationId });
    console.log(JSON.stringify({ id: result.entry.id, max_usd: result.entry.max_usd, ...result.quote }));
    console.error("Commit and push this ledger reservation to Mcbt5s-Backup-2 before running the paid batch.");
    return;
  }
  if (command !== "run" || !reservationId || !reservationCommit) throw new Error("routing_probe_usage");
  const result = await runReservedRoutingProbe({ trials, mode, reservationId, reservationCommit });
  process.stdout.write(result.output);
  console.error("Commit and push the measured settlement before another paid batch.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : "routing_probe_failed"); process.exitCode = 1; }
}
