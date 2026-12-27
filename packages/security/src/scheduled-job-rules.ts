/** Structured limits for one scheduled job revision (D09.M1.4) and the tighten/loosen direction
 * classifier (D09.M1.5). Limits live only in these fields; instruction text never carries them.
 *
 * Ruling (D09 lane): the spec names a zod schema, but packages/security has no zod dependency and
 * adding one would touch package.json and the lockfile. The validator is therefore hand-written
 * with the same contract: unknown keys rejected, integers only, explicit bounds, defaults applied
 * on parse. Cost if wrong: schema drift from a future zod-based validator; fix by swapping this
 * function body without changing its input/output shape. */

import { MAX_SCHEDULED_JOB_APPROVED_ACTIONS, MAX_SCHEDULED_JOB_RUN_CREDITS } from "./scheduled-job-grants.js";

export const SCHEDULED_JOB_RULES_DEFAULT_RUN_CREDITS = 50;
export const SCHEDULED_JOB_RULES_DEFAULT_RUNS_PER_DAY = 24;
const MAX_RUNS_PER_DAY = 1440;
const MAX_OUTBOUND_CHANNELS = 8;
const MAX_RECIPIENTS = 500;
const MAX_MESSAGES_PER_RUN = 1000;
const MAX_MESSAGES_PER_DAY = 10_000;
const MAX_EXPIRES_AFTER_RUNS = 1_000_000;

const ACTION_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/;
const CHANNEL_ID = /^[a-z][a-z0-9_]{0,31}$/;
/** Hashed contact ids (D09.M5.3): opaque tokens, never raw addresses. */
const CONTACT_HASH = /^[A-Za-z0-9_-]{16,128}$/;
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface ScheduledJobRulesV1 {
  max_run_credits: number;
  max_runs_per_day: number;
  allowed_actions: string[];
  denied_actions: string[];
  outbound: {
    channels: string[];
    recipient_allowlist: string[];
    max_messages_per_run: number;
    max_messages_per_day: number;
  };
  quiet_hours: { start: string; end: string; tz: string } | null;
  active_window: { start_at: string; end_at: string } | null;
  expires_after_runs: number | null;
}

export type ScheduledJobRulesParseResult = { ok: true; rules: ScheduledJobRulesV1 } | { ok: false; reason: string };

export type RevisionDirection = "tighten" | "loosen" | "mixed" | "neutral";

/** What compareRules needs from one revision. `firesPerDay` is supplied by the caller from the
 * revision's schedule (the schedule is not part of ScheduledJobRulesV1). */
export interface ComparableScheduledJobRevision {
  rules: ScheduledJobRulesV1;
  firesPerDay?: number;
  instructionText?: string;
}

type Plain = Record<string, unknown>;

function isPlainObject(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function checkKeys(value: Plain, allowed: readonly string[], where: string): string | null {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return `${where}: unknown key ${JSON.stringify(key)}`;
  }
  return null;
}

function intIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

function stringList(value: unknown, max: number, pattern: RegExp, where: string): string[] | string {
  if (!Array.isArray(value) || value.length > max) return `${where}: must be an array of at most ${max}`;
  for (const item of value) {
    if (typeof item !== "string" || !pattern.test(item)) return `${where}: invalid entry`;
  }
  return [...new Set(value as string[])].sort();
}

function isIanaTimeZone(tz: string): boolean {
  if (tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** Validate and canonicalise an untrusted rules_json value. Missing fields take the documented
 * defaults; any unknown key, out-of-range number or malformed entry is rejected with a reason. */
export function parseScheduledJobRulesV1(input: unknown): ScheduledJobRulesParseResult {
  if (!isPlainObject(input)) return { ok: false, reason: "rules must be an object" };
  const topKeys = ["max_run_credits", "max_runs_per_day", "allowed_actions", "denied_actions", "outbound", "quiet_hours", "active_window", "expires_after_runs"];
  const unknown = checkKeys(input, topKeys, "rules");
  if (unknown) return { ok: false, reason: unknown };

  const maxRunCredits = input.max_run_credits === undefined ? SCHEDULED_JOB_RULES_DEFAULT_RUN_CREDITS
    : intIn(input.max_run_credits, 1, MAX_SCHEDULED_JOB_RUN_CREDITS);
  if (maxRunCredits === null) return { ok: false, reason: `max_run_credits must be an integer 1..${MAX_SCHEDULED_JOB_RUN_CREDITS}` };

  const maxRunsPerDay = input.max_runs_per_day === undefined ? SCHEDULED_JOB_RULES_DEFAULT_RUNS_PER_DAY
    : intIn(input.max_runs_per_day, 1, MAX_RUNS_PER_DAY);
  if (maxRunsPerDay === null) return { ok: false, reason: `max_runs_per_day must be an integer 1..${MAX_RUNS_PER_DAY}` };

  const allowed = stringList(input.allowed_actions ?? [], MAX_SCHEDULED_JOB_APPROVED_ACTIONS, ACTION_ID, "allowed_actions");
  if (typeof allowed === "string") return { ok: false, reason: allowed };
  const denied = stringList(input.denied_actions ?? [], MAX_SCHEDULED_JOB_APPROVED_ACTIONS, ACTION_ID, "denied_actions");
  if (typeof denied === "string") return { ok: false, reason: denied };

  const outboundInput: unknown = input.outbound ?? {};
  if (!isPlainObject(outboundInput)) return { ok: false, reason: "outbound must be an object" };
  const outboundUnknown = checkKeys(outboundInput, ["channels", "recipient_allowlist", "max_messages_per_run", "max_messages_per_day"], "outbound");
  if (outboundUnknown) return { ok: false, reason: outboundUnknown };
  const channels = stringList(outboundInput.channels ?? [], MAX_OUTBOUND_CHANNELS, CHANNEL_ID, "outbound.channels");
  if (typeof channels === "string") return { ok: false, reason: channels };
  const recipients = stringList(outboundInput.recipient_allowlist ?? [], MAX_RECIPIENTS, CONTACT_HASH, "outbound.recipient_allowlist");
  if (typeof recipients === "string") return { ok: false, reason: recipients };
  const perRun = outboundInput.max_messages_per_run === undefined ? 0 : intIn(outboundInput.max_messages_per_run, 0, MAX_MESSAGES_PER_RUN);
  if (perRun === null) return { ok: false, reason: `outbound.max_messages_per_run must be an integer 0..${MAX_MESSAGES_PER_RUN}` };
  const perDay = outboundInput.max_messages_per_day === undefined ? 0 : intIn(outboundInput.max_messages_per_day, 0, MAX_MESSAGES_PER_DAY);
  if (perDay === null) return { ok: false, reason: `outbound.max_messages_per_day must be an integer 0..${MAX_MESSAGES_PER_DAY}` };

  let quiet: ScheduledJobRulesV1["quiet_hours"] = null;
  if (input.quiet_hours !== undefined && input.quiet_hours !== null) {
    const q = input.quiet_hours;
    if (!isPlainObject(q)) return { ok: false, reason: "quiet_hours must be an object" };
    const qUnknown = checkKeys(q, ["start", "end", "tz"], "quiet_hours");
    if (qUnknown) return { ok: false, reason: qUnknown };
    if (typeof q.start !== "string" || !HH_MM.test(q.start) || typeof q.end !== "string" || !HH_MM.test(q.end)) {
      return { ok: false, reason: "quiet_hours start and end must be HH:MM" };
    }
    if (typeof q.tz !== "string" || !isIanaTimeZone(q.tz)) return { ok: false, reason: "quiet_hours.tz must be an IANA zone" };
    quiet = { start: q.start, end: q.end, tz: q.tz };
  }

  let window: ScheduledJobRulesV1["active_window"] = null;
  if (input.active_window !== undefined && input.active_window !== null) {
    const w = input.active_window;
    if (!isPlainObject(w)) return { ok: false, reason: "active_window must be an object" };
    const wUnknown = checkKeys(w, ["start_at", "end_at"], "active_window");
    if (wUnknown) return { ok: false, reason: wUnknown };
    const start = typeof w.start_at === "string" && w.start_at.length <= 40 ? Date.parse(w.start_at) : Number.NaN;
    const end = typeof w.end_at === "string" && w.end_at.length <= 40 ? Date.parse(w.end_at) : Number.NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return { ok: false, reason: "active_window needs start_at < end_at" };
    window = { start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString() };
  }

  let expires: number | null = null;
  if (input.expires_after_runs !== undefined && input.expires_after_runs !== null) {
    const n = intIn(input.expires_after_runs, 1, MAX_EXPIRES_AFTER_RUNS);
    if (n === null) return { ok: false, reason: `expires_after_runs must be an integer 1..${MAX_EXPIRES_AFTER_RUNS}` };
    expires = n;
  }

  return {
    ok: true,
    rules: {
      max_run_credits: maxRunCredits,
      max_runs_per_day: maxRunsPerDay,
      allowed_actions: allowed,
      denied_actions: denied,
      outbound: { channels, recipient_allowlist: recipients, max_messages_per_run: perRun, max_messages_per_day: perDay },
      quiet_hours: quiet,
      active_window: window,
      expires_after_runs: expires,
    },
  };
}

/** Minutes of the day (0..1439) inside a quiet window. start == end disables the window (empty set),
 * matching the existing quiet-hours behaviour; a window with start > end wraps midnight. */
function quietMinutes(q: ScheduledJobRulesV1["quiet_hours"]): boolean[] {
  const out = new Array<boolean>(1440).fill(false);
  if (!q) return out;
  const s = Number(q.start.slice(0, 2)) * 60 + Number(q.start.slice(3, 5));
  const e = Number(q.end.slice(0, 2)) * 60 + Number(q.end.slice(3, 5));
  if (s === e) return out;
  for (let m = 0; m < 1440; m++) out[m] = s < e ? m >= s && m < e : m >= s || m < e;
  return out;
}

/** Pure direction classifier (D09.M1.5, Ruling R-D09-4). Each field can push the revision toward
 * tighten, loosen or both; both at once is `mixed`. Added allowlist entries and added allowed
 * actions loosen; removed ones tighten; denied actions invert. Removing quiet hours loosens.
 * A timezone change on an enabled quiet window loosens (the window may move, Ruling). An
 * instruction change is neutral for the owner and loosen for any other author. Options default to
 * the conservative choice: author not owner. */
export function compareRules(
  oldRevision: ComparableScheduledJobRevision,
  newRevision: ComparableScheduledJobRevision,
  opts: { authorIsOwner?: boolean } = {},
): RevisionDirection {
  const o = oldRevision.rules;
  const n = newRevision.rules;
  let tighten = false;
  let loosen = false;
  const up = (higherIsLoosen: boolean, a: number, b: number) => {
    if (a === b) return;
    if ((b > a) === higherIsLoosen) loosen = true; else tighten = true;
  };
  const setDelta = (before: string[], after: string[], addedLoosens: boolean) => {
    const added = after.some((x) => !before.includes(x));
    const removed = before.some((x) => !after.includes(x));
    if (added) { if (addedLoosens) loosen = true; else tighten = true; }
    if (removed) { if (addedLoosens) tighten = true; else loosen = true; }
  };

  up(true, o.max_run_credits, n.max_run_credits);
  up(true, o.max_runs_per_day, n.max_runs_per_day);
  setDelta(o.allowed_actions, n.allowed_actions, true);
  setDelta(o.denied_actions, n.denied_actions, false);
  setDelta(o.outbound.channels, n.outbound.channels, true);
  setDelta(o.outbound.recipient_allowlist, n.outbound.recipient_allowlist, true);
  up(true, o.outbound.max_messages_per_run, n.outbound.max_messages_per_run);
  up(true, o.outbound.max_messages_per_day, n.outbound.max_messages_per_day);

  // Quiet hours: a superset of blocked minutes is tighter; a timezone change loosens.
  const oq = quietMinutes(o.quiet_hours);
  const nq = quietMinutes(n.quiet_hours);
  const newCovers = oq.every((blocked, m) => !blocked || nq[m]);
  const oldCovers = nq.every((blocked, m) => !blocked || oq[m]);
  if (newCovers && !oldCovers) tighten = true;
  if (oldCovers && !newCovers) loosen = true;
  if (!newCovers && !oldCovers) { tighten = true; loosen = true; }
  if (o.quiet_hours && n.quiet_hours && o.quiet_hours.tz !== n.quiet_hours.tz) loosen = true;

  // Active window: shorter (contained) is tighter; wider is looser; a shift is both.
  if (!o.active_window && n.active_window) tighten = true;
  if (o.active_window && !n.active_window) loosen = true;
  if (o.active_window && n.active_window) {
    const os = Date.parse(o.active_window.start_at);
    const oe = Date.parse(o.active_window.end_at);
    const ns = Date.parse(n.active_window.start_at);
    const ne = Date.parse(n.active_window.end_at);
    const same = os === ns && oe === ne;
    const contained = ns >= os && ne <= oe;
    const covers = ns <= os && ne >= oe;
    if (!same) {
      if (contained) tighten = true;
      else if (covers) loosen = true;
      else { tighten = true; loosen = true; }
    }
  }

  // Expiry: adding an expiry or lowering the run count tightens.
  if (o.expires_after_runs === null && n.expires_after_runs !== null) tighten = true;
  else if (o.expires_after_runs !== null && n.expires_after_runs === null) loosen = true;
  else if (o.expires_after_runs !== null && n.expires_after_runs !== null) up(true, o.expires_after_runs, n.expires_after_runs);

  // Schedule frequency (supplied by the caller): more fires per day loosens.
  if (oldRevision.firesPerDay !== undefined && newRevision.firesPerDay !== undefined) {
    up(true, oldRevision.firesPerDay, newRevision.firesPerDay);
  }

  // Instruction text: neutral for the owner, loosen for anyone else (R-D09-4).
  if (oldRevision.instructionText !== undefined && newRevision.instructionText !== undefined
    && oldRevision.instructionText !== newRevision.instructionText && opts.authorIsOwner !== true) {
    loosen = true;
  }

  if (tighten && loosen) return "mixed";
  if (loosen) return "loosen";
  if (tighten) return "tighten";
  return "neutral";
}

/** Counters the host keeps for the run and the day (D09.8.10). Values are what was already spent. */
export interface ScheduledJobGateCounters {
  runCreditsUsed: number;
  runsToday: number;
  outboundThisRun: number;
  outboundToday: number;
}

export type ScheduledJobGateRequest =
  | { kind: "run_start" }
  | {
      kind: "action";
      action: string;
      /** Present when the action sends a message. recipientHash is the hashed contact id (D09.M5.3). */
      outbound?: { channel: string; recipientHash: string | null; messages: number };
    };

export type ScheduledJobGateDenial =
  | "runs_per_day_exhausted"
  | "run_credits_exhausted"
  | "action_denied"
  | "action_not_allowed"
  | "outbound_channel_denied"
  | "recipient_not_allowed"
  | "outbound_run_cap"
  | "outbound_day_cap"
  | "rules_unreadable";

export type ScheduledJobGateDecision = { allow: true } | { allow: false; reason: ScheduledJobGateDenial };

/**
 * D09.8.10 action gate. Pure: the host loads the revision's rules and the counters, calls this
 * before each run start and before each tool action, and fails the action when it is denied.
 *
 * Ruling: an empty allowed_actions list denies every action (default deny). Ruling: an empty
 * recipient_allowlist permits any recipient on an allowed channel; the per-run and per-day message
 * caps still bound volume, and both default to 0, so outbound stays off unless the revision sets it.
 * Cost if wrong: a revision that relied on an empty list to mean "anything" must list its actions.
 */
export function evaluateScheduledJobGate(
  rules: ScheduledJobRulesV1,
  counters: ScheduledJobGateCounters,
  request: ScheduledJobGateRequest,
): ScheduledJobGateDecision {
  if (request.kind === "run_start") {
    if (counters.runsToday >= rules.max_runs_per_day) return { allow: false, reason: "runs_per_day_exhausted" };
    if (counters.runCreditsUsed >= rules.max_run_credits) return { allow: false, reason: "run_credits_exhausted" };
    return { allow: true };
  }
  if (counters.runCreditsUsed >= rules.max_run_credits) return { allow: false, reason: "run_credits_exhausted" };
  if (rules.denied_actions.includes(request.action)) return { allow: false, reason: "action_denied" };
  if (!rules.allowed_actions.includes(request.action)) return { allow: false, reason: "action_not_allowed" };
  const out = request.outbound;
  if (out) {
    if (!rules.outbound.channels.includes(out.channel)) return { allow: false, reason: "outbound_channel_denied" };
    const allowlist = rules.outbound.recipient_allowlist;
    if (allowlist.length > 0 && (out.recipientHash === null || !allowlist.includes(out.recipientHash))) {
      return { allow: false, reason: "recipient_not_allowed" };
    }
    if (counters.outboundThisRun + out.messages > rules.outbound.max_messages_per_run) return { allow: false, reason: "outbound_run_cap" };
    if (counters.outboundToday + out.messages > rules.outbound.max_messages_per_day) return { allow: false, reason: "outbound_day_cap" };
  }
  return { allow: true };
}

/** D09.M1.4 lint: a limit written only in the instruction is a wish; the structured rules enforce it. */
const LIMIT_PHRASE = /\b(at most|no more than|not more than|never more than|maximum of|up to|budget)\b|[$€£]\s?\d/i;

export function scheduledJobGoalWarnings(goal: string | null | undefined): string[] {
  return goal && LIMIT_PHRASE.test(goal) ? ["limit_in_instruction_text"] : [];
}
