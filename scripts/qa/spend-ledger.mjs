#!/usr/bin/env node

import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CAMPAIGN_CAP_USD = 2;
export const ALLOCATIONS_USD = Object.freeze({ glm: 0.85, decisions: 0.10, stt: 0.15, tts: 0.20, audio: 0.20, native_sts: 0.30, retrieval: 0.05, reserve: 0.15 });
const SCALE = 100_000_000;
const DEFAULT_LEDGER = "docs/quality/spend-ledger.jsonl";

function usdUnits(value, label = "amount") {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10) throw new Error(`spend_${label}_invalid`);
  return BigInt(Math.round(value * SCALE));
}

function fromUnits(value) {
  return Number(value) / SCALE;
}

async function readLedger(path) {
  let raw;
  try { raw = await readFile(path, "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  const entries = [];
  for (const [index, line] of raw.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); }
    catch { throw new Error(`spend_ledger_invalid_json_line_${index + 1}`); }
  }
  return entries;
}

export function summarizeSpend(entries) {
  const reservations = new Map();
  let charges = 0n;
  const allocated = Object.fromEntries(Object.keys(ALLOCATIONS_USD).map((key) => [key, 0n]));
  for (const entry of entries) {
    if (entry.type === "charge") {
      const amount = usdUnits(entry.amount_usd);
      charges += amount;
      if (entry.allocation in allocated) allocated[entry.allocation] += amount;
    } else if (entry.type === "reservation") {
      if (reservations.has(entry.id)) throw new Error("spend_duplicate_reservation_id");
      const amount = usdUnits(entry.max_usd);
      reservations.set(entry.id, { amount, allocation: entry.allocation, closed: false });
    } else if (["settlement", "release"].includes(entry.type)) {
      const reservation = reservations.get(entry.reservation_id);
      if (!reservation || reservation.closed) throw new Error("spend_invalid_reservation_transition");
      reservation.closed = true;
      if (entry.type === "settlement") {
        const amount = usdUnits(entry.actual_usd);
        charges += amount;
        if (reservation.allocation in allocated) allocated[reservation.allocation] += amount;
      }
    } else if (entry.type !== "uncertain") throw new Error("spend_ledger_record_type_invalid");
  }
  let outstanding = 0n;
  for (const reservation of reservations.values()) {
    if (reservation.closed) continue;
    outstanding += reservation.amount;
    if (reservation.allocation in allocated) allocated[reservation.allocation] += reservation.amount;
  }
  const total = charges + outstanding;
  return {
    charged_usd: fromUnits(charges),
    outstanding_usd: fromUnits(outstanding),
    committed_usd: fromUnits(total),
    remaining_usd: fromUnits(usdUnits(CAMPAIGN_CAP_USD) - total),
    allocation_remaining_usd: Object.fromEntries(Object.entries(ALLOCATIONS_USD).map(([key, cap]) => [key, fromUnits(usdUnits(cap) - allocated[key])])),
    over_cap: total > usdUnits(CAMPAIGN_CAP_USD),
  };
}

async function withLedgerLock(path, action) {
  const lockPath = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true });
  let handle;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      handle = await open(lockPath, "wx");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    }
  }
  if (!handle) throw new Error("spend_ledger_lock_timeout");
  try { return await action(); }
  finally {
    await handle.close();
    await unlink(lockPath).catch(() => undefined);
  }
}

async function append(path, entry) {
  const handle = await open(path, "a");
  try { await handle.write(`${JSON.stringify(entry)}\n`); await handle.sync(); }
  finally { await handle.close(); }
}

export async function reserveSpend({ ledgerPath = DEFAULT_LEDGER, id, suite, costClass, provider, model, operation, attempt = 1, maxUsd, allocation, evidence = "local" }) {
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)
    || typeof suite !== "string" || !suite.trim() || typeof provider !== "string" || !provider.trim()
    || typeof operation !== "string" || !operation.trim() || !Number.isSafeInteger(attempt) || attempt < 1
    || !Object.hasOwn(ALLOCATIONS_USD, allocation)
    || !["T0", "T1", "T2", "T3", "T4"].includes(costClass)
    || !["mock", "local", "provider-live", "staging-live", "production-live"].includes(evidence)) throw new Error("spend_reservation_invalid");
  const max = usdUnits(maxUsd, "reservation");
  return withLedgerLock(ledgerPath, async () => {
    const entries = await readLedger(ledgerPath);
    const summary = summarizeSpend(entries);
    if (entries.some((entry) => entry.id === id)) throw new Error("spend_reservation_id_exists");
    if (max > usdUnits(summary.remaining_usd) || max > usdUnits(summary.allocation_remaining_usd[allocation])) throw new Error("spend_budget_exceeded");
    const entry = { type: "reservation", id, date: new Date().toISOString(), suite, class: costClass, provider, model, operation,
      attempt, max_usd: fromUnits(max), allocation, evidence, status: "reserved" };
    await append(ledgerPath, entry);
    return { entry, summary: summarizeSpend([...entries, entry]) };
  });
}

export async function settleSpend({ ledgerPath = DEFAULT_LEDGER, reservationId, actualUsd, tokens = null, receiptRef = null, usageUnits = null }) {
  const actual = usdUnits(actualUsd, "actual");
  return withLedgerLock(ledgerPath, async () => {
    const entries = await readLedger(ledgerPath);
    const reservation = entries.find((entry) => entry.type === "reservation" && entry.id === reservationId);
    if (!reservation) throw new Error("spend_reservation_not_found");
    if (entries.some((entry) => ["settlement", "release"].includes(entry.type) && entry.reservation_id === reservationId)) throw new Error("spend_reservation_already_closed");
    const entry = { type: "settlement", reservation_id: reservationId, date: new Date().toISOString(), actual_usd: fromUnits(actual),
      tokens, usage_units: usageUnits, receipt_ref: receiptRef, status: actual > usdUnits(reservation.max_usd) ? "settled_over_reservation" : "settled" };
    await append(ledgerPath, entry);
    const summary = summarizeSpend([...entries, entry]);
    return { entry, summary };
  });
}

export async function releaseSpend({ ledgerPath = DEFAULT_LEDGER, reservationId, reason, noChargeConfirmed = false }) {
  if (noChargeConfirmed !== true || typeof reason !== "string" || !reason.trim()) throw new Error("spend_release_requires_confirmed_no_charge");
  return withLedgerLock(ledgerPath, async () => {
    const entries = await readLedger(ledgerPath);
    if (!entries.some((entry) => entry.type === "reservation" && entry.id === reservationId)) throw new Error("spend_reservation_not_found");
    if (entries.some((entry) => ["settlement", "release"].includes(entry.type) && entry.reservation_id === reservationId)) throw new Error("spend_reservation_already_closed");
    const entry = { type: "release", reservation_id: reservationId, date: new Date().toISOString(), reason, status: "confirmed_no_charge" };
    await append(ledgerPath, entry);
    return { entry, summary: summarizeSpend([...entries, entry]) };
  });
}

export async function markSpendUncertain({ ledgerPath = DEFAULT_LEDGER, reservationId, reason }) {
  if (typeof reason !== "string" || !reason.trim()) throw new Error("spend_uncertain_reason_required");
  return withLedgerLock(ledgerPath, async () => {
    const entries = await readLedger(ledgerPath);
    if (!entries.some((entry) => entry.type === "reservation" && entry.id === reservationId)) throw new Error("spend_reservation_not_found");
    if (entries.some((entry) => ["settlement", "release"].includes(entry.type) && entry.reservation_id === reservationId)) throw new Error("spend_reservation_already_closed");
    const entry = { type: "uncertain", reservation_id: reservationId, date: new Date().toISOString(), reason, status: "open" };
    await append(ledgerPath, entry);
    return { entry, summary: summarizeSpend([...entries, entry]) };
  });
}

function readArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    if (!rest[index].startsWith("--")) throw new Error("spend_usage");
    const key = rest[index].slice(2);
    const value = rest[++index];
    if (!value) throw new Error("spend_usage");
    flags[key] = value;
  }
  return { command, flags };
}

export async function runSpendLedgerCli(argv = process.argv.slice(2)) {
  const { command, flags } = readArgs(argv);
  const ledgerPath = resolve(flags.ledger ?? DEFAULT_LEDGER);
  if (command === "check") return JSON.stringify(summarizeSpend(await readLedger(ledgerPath)));
  if (command === "reserve") return JSON.stringify(await reserveSpend({ ledgerPath, id: flags.id, suite: flags.suite, costClass: flags.class,
    provider: flags.provider, model: flags.model, operation: flags.operation, attempt: Number(flags.attempt ?? 1), maxUsd: Number(flags.max_usd), allocation: flags.allocation, evidence: flags.evidence ?? "local" }));
  if (command === "settle") return JSON.stringify(await settleSpend({ ledgerPath, reservationId: flags.id, actualUsd: Number(flags.actual_usd),
    tokens: flags.tokens === undefined ? null : Number(flags.tokens), usageUnits: flags.usage_units ?? null, receiptRef: flags.receipt_ref ?? null }));
  if (command === "release") return JSON.stringify(await releaseSpend({ ledgerPath, reservationId: flags.id, reason: flags.reason, noChargeConfirmed: flags.no_charge_confirmed === "true" }));
  if (command === "uncertain") return JSON.stringify(await markSpendUncertain({ ledgerPath, reservationId: flags.id, reason: flags.reason }));
  throw new Error("spend_usage");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(`${await runSpendLedgerCli()}\n`); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : "spend_ledger_failed"}\n`); process.exitCode = 1; }
}
