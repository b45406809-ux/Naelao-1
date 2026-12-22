// D14.M1.4: which actions move money or send messages, and whether a Space's structured limits allow this one.
// The limits are typed fields an owner sets; nothing in a goal, a memory or a message can change them.
import { evaluateStructuredLimits, type StructuredLimits } from "./structured-limits.js";

export type ActionKind = "money" | "message" | "other";
export type ActionLimitCode =
  | "action_not_granted" | "action_denied" | "limit_invalid" | "amount_unknown" | "amount_over_limit" | "currency_mismatch"
  | "recipient_unknown" | "recipient_not_allowed" | "quiet_hours" | "message_limit_reached" | "unreadable_command";

const MESSAGE_ACTIONS = new Set([
  "mail.send", "email.send", "agentmail.send", "agentmail.reply", "agentmail.reply_all", "messages.send", "message.reply",
  "phone.send", "phone.sms.send", "voice.reply", "connector.send", "announcement.publish",
]);
const MONEY_ACTION = /^(stripe|payments|paypal|billing)\.[a-z_.]*(charge|pay|payment|transfer|refund|payout|invoice)/;
const MONEY_WORDS = new Set(["stripe", "payments", "paypal"]);
const MESSAGE_WORDS = new Set(["mail", "email", "agentmail", "messages", "message", "phone", "sms", "voice"]);
/** MCP tools are named by their server, so they are recognised by verb. */
const MCP_MONEY = /(^|[_.\-:])(charge|pay|payment|payout|transfer|refund)/i;
const MCP_MESSAGE = /(^|[_.\-:])(send|reply)/i;

export function actionKind(name: string, params: Record<string, unknown>): ActionKind {
  if (MESSAGE_ACTIONS.has(name)) return "message";
  if (MONEY_ACTION.test(name)) return "money";
  if (name === "mcp.call") {
    const tool = String(params.tool ?? params.tool_name ?? params.name ?? "");
    if (MCP_MONEY.test(tool)) return "money";
    if (MCP_MESSAGE.test(tool)) return "message";
  }
  return "other";
}

function argumentsOf(name: string, params: Record<string, unknown>): Record<string, unknown> {
  if (name !== "mcp.call") return params;
  const inner = params.arguments ?? params.args ?? params.input;
  return inner && typeof inner === "object" && !Array.isArray(inner) ? inner as Record<string, unknown> : {};
}

/** Every address the message would reach, lower-cased; empty when none can be read. */
export function actionRecipients(params: Record<string, unknown>): string[] {
  return ["to", "cc", "bcc", "recipient", "recipients", "phone", "phone_number", "email"].flatMap((key) => {
    const value = params[key];
    const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;]/) : [];
    return items.flatMap((item) => {
      if (typeof item !== "string" || !item.trim()) return [];
      return [(/<([^>]+)>/.exec(item)?.[1] ?? item).trim().toLowerCase()];
    });
  });
}

function inQuietHours(quiet: NonNullable<StructuredLimits["quietHours"]>, nowMs: number): boolean | undefined {
  const minutes = (value: string) => { const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value); return match ? Number(match[1]) * 60 + Number(match[2]) : undefined; };
  const start = minutes(quiet.start), end = minutes(quiet.end);
  if (start === undefined || end === undefined) return undefined;
  let clock: string;
  try { clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: quiet.timeZone ?? "UTC" }).format(nowMs); }
  catch { return undefined; }
  const now = minutes(clock)!;
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

/** True when any money or messaging limit is set, so an unreadable action of that kind must be refused. */
function restricts(limits: StructuredLimits, kind: ActionKind): boolean {
  return kind === "money" ? limits.maxAmountMinor !== undefined
    : limits.recipientAllowlist !== undefined || limits.domainsAllowlist !== undefined || limits.maxMessagesPerDay !== undefined || limits.quietHours !== undefined;
}

/**
 * The verdict for one action. `messagesToday` counts messages already let through today.
 * `shellWords` are the command names of a shell command that could not be read as a single platform operation.
 */
export function checkActionLimits(
  limits: StructuredLimits,
  action: { name: string; params: Record<string, unknown>; messagesToday?: number; nowMs: number; shellWords?: readonly string[] },
): { allowed: true; kind: ActionKind } | { allowed: false; code: ActionLimitCode } {
  const deny = (code: ActionLimitCode) => ({ allowed: false as const, code });
  const named = evaluateStructuredLimits({ ...(limits.allowedActions ? { allowedActions: limits.allowedActions } : {}), ...(limits.deniedActions ? { deniedActions: limits.deniedActions } : {}) }, { name: action.name });
  if (!named.allowed) return deny(named.code as ActionLimitCode);
  if (action.shellWords) {
    for (const word of action.shellWords) {
      const kind = MONEY_WORDS.has(word) ? "money" : MESSAGE_WORDS.has(word) ? "message" : "other";
      if (kind !== "other" && restricts(limits, kind)) return deny("unreadable_command");
    }
    return { allowed: true, kind: "other" };
  }
  const kind = actionKind(action.name, action.params);
  if (kind === "other" || !restricts(limits, kind)) return { allowed: true, kind };
  const params = argumentsOf(action.name, action.params);
  if (kind === "money") {
    const amount = Number(params.amount_minor ?? params.amount ?? Number.NaN);
    if (!Number.isSafeInteger(amount) || amount < 0) return deny("amount_unknown");
    if (limits.currency && String(params.currency ?? "").toUpperCase() !== limits.currency.toUpperCase()) return deny("currency_mismatch");
    return amount > limits.maxAmountMinor! ? deny("amount_over_limit") : { allowed: true, kind };
  }
  if (limits.quietHours) {
    const quiet = inQuietHours(limits.quietHours, action.nowMs);
    if (quiet === undefined) return deny("limit_invalid");
    if (quiet) return deny("quiet_hours");
  }
  if (limits.recipientAllowlist !== undefined || limits.domainsAllowlist !== undefined) {
    const recipients = actionRecipients(params);
    if (!recipients.length) return deny("recipient_unknown");
    const addresses = new Set((limits.recipientAllowlist ?? []).map((item) => item.trim().toLowerCase()));
    const domains = new Set((limits.domainsAllowlist ?? []).map((item) => item.trim().toLowerCase().replace(/^@/, "")));
    const allowed = (address: string) => addresses.has(address) || (address.includes("@") && domains.has(address.slice(address.lastIndexOf("@") + 1)));
    if (!recipients.every(allowed)) return deny("recipient_not_allowed");
  }
  if (limits.maxMessagesPerDay !== undefined && (action.messagesToday ?? 0) >= limits.maxMessagesPerDay) return deny("message_limit_reached");
  return { allowed: true, kind };
}
