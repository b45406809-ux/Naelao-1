// Reads what outside services answer. Their fields differ, so nothing here trusts one shape.

import type { ManagedServiceDashboard } from "@/lib/api";

export type Rec = Record<string, unknown>;
export const rec = (value: unknown): Rec | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Rec : null;
const recs = (value: unknown): Rec[] => Array.isArray(value) ? value.flatMap((item) => { const one = rec(item); return one ? [one] : []; }) : [];
export function textOf(item: Rec, ...keys: string[]): string {
  for (const key of keys) { const value = item[key]; if (typeof value === "string" || typeof value === "number") return String(value); }
  return "";
}
export function messagesIn(value: unknown): Rec[] {
  const root = rec(value);
  if (!root) return [];
  for (const key of ["messages", "items", "results"]) if (Array.isArray(root[key])) return recs(root[key]);
  return messagesIn(root.data);
}
export function messageIn(value: unknown): Rec {
  const item = rec(value) ?? {};
  for (const key of ["message", "data", "result"]) if (rec(item[key])) return messageIn(item[key]);
  return item;
}
export const attachmentsIn = (value: unknown): Rec[] => recs(messageIn(value).attachments);

type Source = "operator_imported" | "provider_api_observed";
export interface CostLine { key: string; provider: string; serviceId: string; provenance: Source; currency: string; spent: number; limit: number | null; reached: boolean; email: boolean }
/** One line per service, source and currency: what it cost in 30 days, and the alert the person set. */
export function costLines(board: Pick<ManagedServiceDashboard, "providerCosts30d" | "decisionModelCosts30d" | "providerCostBudgets30d">): CostLine[] {
  const lines = new Map<string, CostLine>();
  const line = (of: { provider: string; serviceId: string; provenance: Source; currency: string }): CostLine => {
    const key = `${of.provider}:${of.serviceId}:${of.provenance}:${of.currency}`;
    const found = lines.get(key) ?? { key, provider: of.provider, serviceId: of.serviceId, provenance: of.provenance, currency: of.currency, spent: 0, limit: null, reached: false, email: false };
    lines.set(key, found);
    return found;
  };
  for (const cost of board.providerCosts30d) line(cost).spent += cost.providerCostMicros;
  // Small decisions are paid through OpenRouter and use the same alert.
  for (const cost of board.decisionModelCosts30d) line({ provider: "openrouter", serviceId: "decision-model", provenance: "provider_api_observed", currency: "USD" }).spent += cost.providerCostMicros;
  for (const budget of board.providerCostBudgets30d) Object.assign(line(budget), { limit: budget.limitProviderCostMicros, reached: budget.thresholdReached, email: budget.emailAlertsEnabled });
  return [...lines.values()].sort((a, b) => a.key.localeCompare(b.key));
}
export const amountText = (micros: number) => (micros / 1_000_000).toFixed(6).replace(/\.?0+$/, "");
/** Exact millionths, without rounding; null when it is not an amount from just above 0 to 1,000,000. */
export function amountIn(typed: string): number | null {
  const parts = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(typed.trim());
  if (!parts) return null;
  const micros = Number(parts[1]) * 1_000_000 + Number((parts[2] ?? "").padEnd(6, "0"));
  return micros > 0 && micros <= 1_000_000_000_000 ? micros : null;
}
export function money(micros: number, currency: string): string {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(micros / 1_000_000); } catch { return `${amountText(micros)} ${currency}`; }
}
type Alert = ManagedServiceDashboard["providerCostAlerts"][number];
const PUSH: Record<string, string> = { delivered: "Shown in your browser", no_subscription: "Browser alerts are not on", suppressed: "Browser alert held back", ambiguous: "Browser alert not confirmed" };
const EMAIL: Record<string, string> = { provider_accepted: "email sent", provider_rejected: "the email was refused", ambiguous: "email not confirmed, it is not sent again", suppressed: "email held back", no_recipient: "you have no email address here" };
export const alertDelivery = (alert: Pick<Alert, "pushDeliveryStatus" | "emailDeliveryStatus">) => [
  alert.pushDeliveryStatus ? PUSH[alert.pushDeliveryStatus] ?? "Browser alert on its way" : "", alert.emailDeliveryStatus ? EMAIL[alert.emailDeliveryStatus] ?? "email on its way" : ""].filter(Boolean).join(", ");
/** Names of companies keep their own spelling. */
const NAMES: Record<string, string> = { agentmail: "AgentMail", higgsfield: "Higgsfield", openrouter: "OpenRouter", telnyx: "Telnyx", twilio: "Twilio", agent37: "Agent37" };
export const company = (provider: string) => NAMES[provider] ?? provider.replace(/[_-]+/g, " ").replace(/^./, (first) => first.toUpperCase());
