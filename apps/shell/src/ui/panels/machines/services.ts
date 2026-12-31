// What outside services cost and how an alert about it reached the person.

import { dateLocale } from "@/lib/i18n/translator";
import { t } from "@/lib/i18n/screens/machines";
import type { ManagedServiceDashboard } from "@/lib/api";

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
  try { return new Intl.NumberFormat(dateLocale(), { style: "currency", currency }).format(micros / 1_000_000); } catch { return `${amountText(micros)} ${currency}`; }
}
type Key = Parameters<typeof t>[0];
type Alert = ManagedServiceDashboard["providerCostAlerts"][number];
const PUSH: Record<string, Key> = { delivered: "machines.pushDelivered", no_subscription: "machines.pushNoSub", suppressed: "machines.pushHeld", ambiguous: "machines.pushAmbiguous" };
const EMAIL: Record<string, Key> = { provider_accepted: "machines.emailSent", provider_rejected: "machines.emailRefused", ambiguous: "machines.emailAmbiguous", suppressed: "machines.emailHeld", no_recipient: "machines.noRecipient" };
export const alertDelivery = (alert: Pick<Alert, "pushDeliveryStatus" | "emailDeliveryStatus">) => [
  alert.pushDeliveryStatus ? t(PUSH[alert.pushDeliveryStatus] ?? "machines.pushOnWay") : "", alert.emailDeliveryStatus ? t(EMAIL[alert.emailDeliveryStatus] ?? "machines.emailOnWay") : ""].filter(Boolean).join(", ");
/** Names of companies keep their own spelling. */
const NAMES: Record<string, string> = { agentmail: "AgentMail", higgsfield: "Higgsfield", openrouter: "OpenRouter", telnyx: "Telnyx", twilio: "Twilio", agent37: "Agent37" };
export const company = (provider: string) => NAMES[provider] ?? provider.replace(/[_-]+/g, " ").replace(/^./, (first) => first.toUpperCase());
