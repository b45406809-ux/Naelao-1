// D14-14 structured limits (owner decision 6): what a bot or scheduled job may do is set by these numeric and list
// limits, not by wording in its instruction. Spec: docs/specs/naelao-master-spec.md line 3600 (limits a job may not
// exceed), line 5707 (D14-14) and line 3685 (D14.M1.5 direction). Pure functions; the caller supplies the spend and
// the counts, and an unknown value against a cap is denied (fail closed).

export interface StructuredLimits {
  /** Spend cap for one run, in integer micro-units. Undefined means no cap. */
  maxSpendPerRunMicros?: number;
  /** When set, only these action names may run. */
  allowedActions?: string[];
  /** Action names that never run, even when allowed. */
  deniedActions?: string[];
  /** When set, a message's recipient must be exactly one of these. */
  recipientAllowlist?: string[];
  /** Messages allowed in one run. Undefined means no cap. */
  maxMessagesPerRun?: number;
  /** D14.M1.4 Space limits. Largest single payment, in the currency's minor units. */
  maxAmountMinor?: number;
  /** ISO 4217 code the amount cap is stated in; a payment in another currency is denied. */
  currency?: string;
  /** Messages allowed per UTC day. */
  maxMessagesPerDay?: number;
  /** Email domains that may be written to, besides the listed recipients. */
  domainsAllowlist?: string[];
  /** No messages from `start` to `end` ("HH:MM", may cross midnight) in `timeZone` (default UTC). */
  quietHours?: { start: string; end: string; timeZone?: string };
}

export interface LimitAction {
  name: string;
  spendMicros?: number;
  recipient?: string;
  messagesSentThisRun?: number;
}

export type LimitDenialCode =
  | "limit_invalid"
  | "action_not_granted"
  | "action_denied"
  | "spend_unknown"
  | "spend_over_limit"
  | "recipient_not_allowed"
  | "message_limit_reached";

export type LimitDecision = { allowed: true } | { allowed: false; code: LimitDenialCode };

const isCap = (value: unknown): boolean => value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0);
const isList = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));

export function evaluateStructuredLimits(limits: StructuredLimits, action: LimitAction): LimitDecision {
  if (!isCap(limits.maxAmountMinor) || !isCap(limits.maxMessagesPerDay) || !isList(limits.domainsAllowlist)
      || !isCap(limits.maxSpendPerRunMicros) || !isCap(limits.maxMessagesPerRun)
      || !isList(limits.allowedActions) || !isList(limits.deniedActions) || !isList(limits.recipientAllowlist)) {
    return { allowed: false, code: "limit_invalid" };
  }
  if (limits.allowedActions && !limits.allowedActions.includes(action.name)) return { allowed: false, code: "action_not_granted" };
  if (limits.deniedActions?.includes(action.name)) return { allowed: false, code: "action_denied" };
  if (limits.maxSpendPerRunMicros !== undefined) {
    if (action.spendMicros === undefined || !Number.isFinite(action.spendMicros)) return { allowed: false, code: "spend_unknown" };
    if (action.spendMicros > limits.maxSpendPerRunMicros) return { allowed: false, code: "spend_over_limit" };
  }
  if (limits.recipientAllowlist) {
    if (action.recipient === undefined || !limits.recipientAllowlist.includes(action.recipient)) return { allowed: false, code: "recipient_not_allowed" };
  }
  if (limits.maxMessagesPerRun !== undefined && (action.messagesSentThisRun ?? 0) >= limits.maxMessagesPerRun) {
    return { allowed: false, code: "message_limit_reached" };
  }
  return { allowed: true };
}

export type LimitDirection = "tighten" | "loosen" | "mixed" | "neutral";

type Change = "tighten" | "loosen" | "both" | "none";

function capChange(oldValue: number | undefined, newValue: number | undefined): Change {
  if (oldValue === newValue) return "none";
  if (oldValue === undefined) return "tighten";
  if (newValue === undefined) return "loosen";
  return newValue < oldValue ? "tighten" : "loosen";
}

/** An allow list: a smaller set (or adding a restriction) is a tighten. */
function allowChange(oldList: string[] | undefined, newList: string[] | undefined): Change {
  if (JSON.stringify([...(oldList ?? [])].sort()) === JSON.stringify([...(newList ?? [])].sort()) && (oldList === undefined) === (newList === undefined)) return "none";
  if (oldList === undefined) return "tighten";
  if (newList === undefined) return "loosen";
  const oldSet = new Set(oldList);
  const newSet = new Set(newList);
  const newInsideOld = [...newSet].every((item) => oldSet.has(item));
  const oldInsideNew = [...oldSet].every((item) => newSet.has(item));
  if (newInsideOld && oldInsideNew) return "none";
  if (newInsideOld) return "tighten";
  if (oldInsideNew) return "loosen";
  return "both";
}

/** A deny list: a larger set is a tighten. */
function denyChange(oldList: string[] | undefined, newList: string[] | undefined): Change {
  if (oldList === undefined && newList === undefined) return "none";
  if (oldList === undefined) return "tighten";
  if (newList === undefined) return "loosen";
  // Growing the deny set is a tighten: the new set plays the role of the allow set in allowChange.
  return allowChange(newList, oldList);
}

export function compareStructuredLimits(oldLimits: StructuredLimits, newLimits: StructuredLimits): LimitDirection {
  const changes: Change[] = [
    capChange(oldLimits.maxSpendPerRunMicros, newLimits.maxSpendPerRunMicros),
    capChange(oldLimits.maxMessagesPerRun, newLimits.maxMessagesPerRun),
    allowChange(oldLimits.allowedActions, newLimits.allowedActions),
    denyChange(oldLimits.deniedActions, newLimits.deniedActions),
    allowChange(oldLimits.recipientAllowlist, newLimits.recipientAllowlist),
    capChange(oldLimits.maxAmountMinor, newLimits.maxAmountMinor),
    capChange(oldLimits.maxMessagesPerDay, newLimits.maxMessagesPerDay),
    // Recipients and domains are alternatives: adding either list where the other exists widens what is allowed.
    oldLimits.domainsAllowlist === undefined && newLimits.domainsAllowlist !== undefined && oldLimits.recipientAllowlist !== undefined
      ? (newLimits.domainsAllowlist.length ? "loosen" : "none")
      : allowChange(oldLimits.domainsAllowlist, newLimits.domainsAllowlist),
    // A changed currency or quiet window cannot be ranked, so it asks like a loosening.
    oldLimits.currency === newLimits.currency ? "none" : oldLimits.currency === undefined ? "tighten" : "both",
    JSON.stringify(oldLimits.quietHours) === JSON.stringify(newLimits.quietHours) ? "none" : oldLimits.quietHours === undefined ? "tighten" : "both",
  ];
  const tighten = changes.some((c) => c === "tighten" || c === "both");
  const loosen = changes.some((c) => c === "loosen" || c === "both");
  if (tighten && loosen) return "mixed";
  if (tighten) return "tighten";
  if (loosen) return "loosen";
  return "neutral";
}
