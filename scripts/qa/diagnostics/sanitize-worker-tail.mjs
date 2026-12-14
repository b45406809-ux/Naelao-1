#!/usr/bin/env node
// Sanitize a `wrangler tail --format json` capture of a staging Worker (agents or browser) for
// approval/resume and browser diagnostics (D-072). Keeps invocations whose request path contains one
// of the allowed fragments, or whose structured logs name an allowed event, and records shape-only
// facts: method, path with ids replaced, status, outcome, entrypoint, exception names, structured log
// event/stage/reason names and scrubbed error lines. No bodies, headers, ids or user text.
//
// Usage: node sanitize-worker-tail.mjs <raw> <summary.json> <windowSeconds> <tailExitCode> <script>
import { readFileSync, writeFileSync } from "node:fs";
import { parseJsonStream, pathShape, scrubMessage } from "./sanitize-spaces-route-tail.mjs";

export const ALLOWED_SCRIPTS = new Set(["naelao-agents-staging", "naelao-browser-staging"]);
export const PATH_FRAGMENTS = ["/approvals", "/script/resume", "/script/run", "/resume-run", "/requests", "/close-worker-requests",
  "/navigate", "/operate", "/acquire", "/release", "/session"];
const EVENT_PREFIXES = ["approval_", "browser_", "worker_", "delegat", "resume", "hitl_", "suspend"];

const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,95}$/;
const safe = (v) => (typeof v === "string" && SAFE_NAME.test(v) ? v : undefined);

/** Structured log facts: event/stage/error_code names plus a scrubbed `reason`, nothing else. */
export function workerLogFacts(logs) {
  const facts = [];
  let interesting = false;
  for (const entry of Array.isArray(logs) ? logs : []) {
    for (const part of Array.isArray(entry?.message) ? entry.message : [entry?.message]) {
      let value = part;
      if (typeof value === "string") { try { value = JSON.parse(value); } catch { continue; } }
      if (!value || typeof value !== "object") continue;
      const fact = {};
      for (const key of ["event", "stage", "error_code", "status", "outcome"]) {
        const name = key === "status" && Number.isInteger(value[key]) ? value[key] : safe(value[key]);
        if (name !== undefined) fact[key] = name;
      }
      if (typeof value.reason === "string") fact.reason = scrubMessage(value.reason)?.slice(0, 120);
      if (typeof fact.event === "string" && EVENT_PREFIXES.some((p) => fact.event.startsWith(p))) interesting = true;
      if (Object.keys(fact).length) facts.push(fact);
    }
  }
  return { facts: facts.slice(0, 20), interesting };
}

export function summarizeWorker(events) {
  const matches = [];
  for (const ev of events) {
    const rawUrl = ev?.event?.request?.url;
    let path = null;
    if (typeof rawUrl === "string") { try { path = new URL(rawUrl).pathname; } catch { path = null; } }
    const { facts, interesting } = workerLogFacts(ev?.logs);
    const exceptions = (Array.isArray(ev?.exceptions) ? ev.exceptions : []).map((x) => ({ name: safe(x?.name) ?? "Error", message: scrubMessage(x?.message) })).slice(0, 5);
    const pathHit = path !== null && PATH_FRAGMENTS.some((f) => path.includes(f));
    if (!pathHit && !interesting && exceptions.length === 0) continue;
    const status = ev?.event?.response?.status;
    matches.push({
      at: typeof ev.eventTimestamp === "number" ? new Date(ev.eventTimestamp).toISOString() : undefined,
      method: safe(ev?.event?.request?.method),
      path: path === null ? null : pathShape(path),
      status: Number.isInteger(status) ? status : undefined,
      outcome: safe(ev.outcome),
      entrypoint: safe(ev.entrypoint),
      exceptions,
      error_logs: (Array.isArray(ev.logs) ? ev.logs : []).filter((l) => l?.level === "error" || l?.level === "warn")
        .flatMap((l) => (Array.isArray(l.message) ? l.message : [l.message]).map((m) => scrubMessage(typeof m === "string" ? m : JSON.stringify(m)))).slice(0, 5),
      log_facts: facts,
    });
  }
  return matches;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [raw, output, windowSeconds, tailExit, script] = process.argv.slice(2);
  if (!ALLOWED_SCRIPTS.has(script)) throw new Error("script_not_allowed");
  let text = "";
  try { text = readFileSync(raw, "utf8"); } catch { /* empty capture */ }
  const events = parseJsonStream(text);
  const matches = summarizeWorker(events);
  const summary = {
    environment: "staging",
    script,
    window_seconds: Number(windowSeconds) || null,
    tail_exit_code: Number(tailExit),
    total_events: events.length,
    kept_event_count: matches.length,
    kept_events: matches.slice(0, 200),
    raw_messages_or_entity_identifiers_included: false,
    writes_performed: false,
  };
  writeFileSync(output, JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
}
