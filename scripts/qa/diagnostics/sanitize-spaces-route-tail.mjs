#!/usr/bin/env node
// Sanitize a `wrangler tail --format json` capture of naelao-spaces-staging for D-056.
// Keeps only invocations whose request path contains "group-workspace-authority" and records
// shape-only facts: host, method, path with ids replaced, status, outcome, script, entrypoint,
// exception names and structured log `event`/stage names. No bodies, headers, ids or log text.
//
// Usage: node sanitize-spaces-route-tail.mjs <raw> <summary.json> <windowSeconds> <tailExitCode>
import { readFileSync, writeFileSync } from "node:fs";

/** Split a stream of JSON values (one per line or pretty-printed, concatenated) into objects. */
export function parseJsonStream(text) {
  const values = [];
  let depth = 0, start = -1, inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") { if (depth > 0) inString = true; continue; }
    if (ch === "{") { if (depth === 0) start = i; depth++; continue; }
    if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        try { values.push(JSON.parse(text.slice(start, i + 1))); } catch { /* skip a torn value */ }
        start = -1;
      }
    }
  }
  return values;
}

const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,95}$/;
const safe = (v) => (typeof v === "string" && SAFE_NAME.test(v) ? v : undefined);

export function pathShape(pathname) {
  return pathname.split("/").map((seg) => {
    if (!seg) return seg;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ":id";
    if (/[0-9]/.test(seg) && seg.length > 12) return ":id";
    return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(seg) ? seg : ":seg";
  }).join("/");
}

function logFacts(logs) {
  const names = new Set();
  for (const entry of Array.isArray(logs) ? logs : []) {
    for (const part of Array.isArray(entry?.message) ? entry.message : [entry?.message]) {
      let value = part;
      if (typeof value === "string") { try { value = JSON.parse(value); } catch { continue; } }
      if (!value || typeof value !== "object") continue;
      for (const key of ["event", "stage", "error_code", "downstream_stage"]) {
        const name = safe(value[key]);
        if (name) names.add(`${key}=${name}`);
      }
    }
  }
  return [...names].slice(0, 20);
}

/** Keep an exception message's shape (SQL/D1 error text) but drop emails, ids, tokens and long numbers. */
export function scrubMessage(message) {
  if (typeof message !== "string") return undefined;
  return message
    .replace(/[\w.+-]+@[\w.-]+/g, ":email")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/\b(nps|sk|nk)_[A-Za-z0-9_-]+/g, ":token")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, ":opaque")
    .replace(/\d{6,}/g, ":n")
    .replace(/[^\w\s:.,'()=<>!/-]/g, "")
    .slice(0, 240);
}

export function summarize(events, pathNeedle = "group-workspace-authority") {
  const matches = [];
  const hosts = new Map();
  for (const ev of events) {
    const rawUrl = ev?.event?.request?.url;
    if (typeof rawUrl !== "string") continue;
    let url;
    try { url = new URL(rawUrl); } catch { continue; }
    hosts.set(url.host, (hosts.get(url.host) ?? 0) + 1);
    if (!url.pathname.includes(pathNeedle)) continue;
    const status = ev?.event?.response?.status;
    matches.push({
      at: typeof ev.eventTimestamp === "number" ? new Date(ev.eventTimestamp).toISOString() : undefined,
      host: /^[a-z0-9.-]{1,64}$/i.test(url.host) ? url.host : ":host",
      method: safe(ev.event.request.method),
      path: pathShape(url.pathname),
      has_end_user_query: url.searchParams.has("end_user_id"),
      status: Number.isInteger(status) ? status : undefined,
      outcome: safe(ev.outcome),
      script: safe(ev.scriptName),
      entrypoint: safe(ev.entrypoint),
      execution_model: safe(ev.executionModel),
      exceptions: (Array.isArray(ev.exceptions) ? ev.exceptions : []).map((x) => ({ name: safe(x?.name) ?? "Error", message: scrubMessage(x?.message) })).slice(0, 5),
      error_logs: (Array.isArray(ev.logs) ? ev.logs : []).filter((l) => l?.level === "error" || l?.level === "warn")
        .flatMap((l) => (Array.isArray(l.message) ? l.message : [l.message]).map((m) => scrubMessage(typeof m === "string" ? m : JSON.stringify(m)))).slice(0, 5),
      log_facts: logFacts(ev.logs),
    });
  }
  return { matches, hosts: Object.fromEntries([...hosts].slice(0, 20)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [raw, output, windowSeconds, tailExit, needle = "group-workspace-authority"] = process.argv.slice(2);
  const allowed = new Set(["group-workspace-authority", "end-users/logout"]);
  if (!allowed.has(needle)) throw new Error("path_needle_not_allowed");
  let text = "";
  try { text = readFileSync(raw, "utf8"); } catch { /* empty capture */ }
  const events = parseJsonStream(text);
  const { matches, hosts } = summarize(events, needle);
  const summary = {
    environment: "staging",
    script: "naelao-spaces-staging",
    window_seconds: Number(windowSeconds) || null,
    tail_exit_code: Number(tailExit),
    total_events: events.length,
    events_by_host: hosts,
    path_needle: needle,
    authority_event_count: matches.length,
    authority_events: matches.slice(0, 50),
    raw_messages_or_entity_identifiers_included: false,
    writes_performed: false,
  };
  writeFileSync(output, JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
}
