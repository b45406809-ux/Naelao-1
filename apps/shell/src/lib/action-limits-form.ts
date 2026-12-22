import type { ActionLimits } from "@/lib/api";

export interface LimitsForm { amount: string; currency: string; perDay: string; recipients: string; domains: string; quietStart: string; quietEnd: string }

export function formFromLimits(limits: ActionLimits): LimitsForm {
  return {
    amount: limits.maxAmountMinor === undefined ? "" : (limits.maxAmountMinor / 100).toFixed(2),
    currency: limits.currency ?? "USD",
    perDay: limits.maxMessagesPerDay === undefined ? "" : String(limits.maxMessagesPerDay),
    recipients: (limits.recipientAllowlist ?? []).join("\n"),
    domains: (limits.domainsAllowlist ?? []).join("\n"),
    quietStart: limits.quietHours?.start ?? "",
    quietEnd: limits.quietHours?.end ?? "",
  };
}

/** An empty field means no limit. Returns a message instead when a value cannot be read. */
export function limitsFromForm(form: LimitsForm, timeZone: string): ActionLimits | string {
  const limits: ActionLimits = {};
  const list = (text: string) => text.split(/[\n,;]/).map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (form.amount.trim()) {
    if (!/^\d+(\.\d{1,2})?$/.test(form.amount.trim())) return "Enter the largest payment as a number, like 50 or 49.99.";
    if (!/^[A-Za-z]{3}$/.test(form.currency.trim())) return "Enter a three-letter currency, like USD.";
    limits.maxAmountMinor = Math.round(Number(form.amount) * 100);
    limits.currency = form.currency.trim().toUpperCase();
  }
  if (form.perDay.trim()) {
    if (!/^\d+$/.test(form.perDay.trim())) return "Enter messages per day as a whole number.";
    limits.maxMessagesPerDay = Number(form.perDay);
  }
  if (list(form.recipients).length) limits.recipientAllowlist = list(form.recipients);
  if (list(form.domains).length) limits.domainsAllowlist = list(form.domains);
  if (form.quietStart || form.quietEnd) {
    if (!form.quietStart || !form.quietEnd) return "Set both the start and the end of quiet hours.";
    limits.quietHours = { start: form.quietStart, end: form.quietEnd, timeZone };
  }
  return limits;
}
