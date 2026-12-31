// What a paused action asks for, in words and lines a person can check.

import { t as st } from "@/lib/i18n/screens/people";
import { t } from "@/lib/i18n/translator";
import type { PendingApproval, PendingApprovalWithSpace, ScheduledJob } from "@/lib/api";
import { toRunPendingQuestion } from "@/lib/approval-question";
import { describeCron } from "@/lib/cron-label";
import { humanAction } from "../../chat/human-action";
import { cap, timeOf } from "./format";

/** The server also sends when it was answered; the shared type does not say so yet. */
export type Ask = PendingApprovalWithSpace & { resolved_at?: string | null };

const words = (name: string) => cap(name.replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim());

function plain(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return st("people.req.none");
  if (typeof value === "boolean") return st(value ? "people.yes" : "people.no");
  if (Array.isArray(value)) return value.every((item) => typeof item !== "object") ? value.join(", ") : value.map(plain).join("\n");
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${words(key)}: ${plain(item)}`).join("\n");
  return String(value);
}

/** Everything the bot wants to use is shown: saying yes to a payment without its amount is not a choice. */
export function details(raw: string): Array<{ key: string; label: string; value: string }> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return Object.entries(parsed).map(([key, value]) => ({ key, label: words(key), value: plain(value) }));
  } catch { /* Not JSON: show it as it is. */ }
  return raw ? [{ key: "input", label: st("people.req.details"), value: raw }] : [];
}

const MONEY = ["total", "amount", "amount_usd", "price", "cost", "sum", "value_usd"];
export function moneyOf(raw: string): string | null {
  const lines = details(raw);
  const hit = MONEY.map((key) => lines.find((line) => line.key.toLowerCase() === key)).find(Boolean);
  if (!hit || !/\d/.test(hit.value) || hit.value.length > 24) return null;
  const currency = lines.find((line) => line.key.toLowerCase() === "currency")?.value.toUpperCase() ?? (/_usd$/i.test(hit.key) ? "USD" : "");
  return currency === "USD" && /^[\d.,]+$/.test(hit.value) ? `$${hit.value}` : currency ? `${hit.value} ${currency}` : hit.value;
}

export const isPayment = (tool: string) => /(^|[._:-])(pay|payout|payment|payments|checkout|purchase|charge|commerce|buy)([._:-]|$)|create_?payment|place_?order/i.test(tool);
export const isQuestion = (item: PendingApproval) => item.kind === "question";

export const actionTitle = (tool: string) => cap(humanAction(tool));
/** Where the action belongs, e.g. "Gmail" for "gmail.send_email". Empty when its name does not say. */
export function actionSource(tool: string): string {
  const head = /^([a-z][\w-]*)[._:]/i.exec(tool)?.[1];
  return head && !/^(app|mcp|tool)$/i.test(head) ? words(head) : "";
}

/** One line for a list. */
export function askTitle(item: PendingApproval): string {
  if (isQuestion(item)) return toRunPendingQuestion(item as PendingApprovalWithSpace).questions?.[0]?.question ?? item.question?.trim() ?? t("appr.hasQuestion");
  const text = item.action_description?.trim();
  return text && text !== item.tool_name ? text : t("appr.wantsShort", { action: humanAction(item.tool_name) });
}
/** Who or what it is about, so a yes from the list is an informed one. */
export function askHint(item: PendingApproval): string {
  if (isQuestion(item)) return "";
  const text = askTitle(item), money = moneyOf(item.tool_input), lines = details(item.tool_input);
  const about = ["to", "recipient", "recipients", "title", "subject", "name", "url", "path", "command"].map((key) => lines.find((line) => line.key.toLowerCase() === key && line.value.trim())?.value.trim().split("\n")[0]).find(Boolean);
  const hints = [money && !text.includes(money.replace(/[^\d.,]/g, "")) ? money : "", about && !text.toLowerCase().includes(about.toLowerCase()) ? about.length > 60 ? `${about.slice(0, 59)}…` : about : ""];
  return hints.filter(Boolean).join(", ");
}
export function askKind(item: PendingApproval) { return isQuestion(item) ? t("appr.question") : isPayment(item.tool_name) ? t("appr.payment") : actionTitle(item.tool_name); }

/** A question with one or two short answers can be answered from the list, without opening it. */
export function quickAnswers(item: PendingApproval): string[] {
  if (!isQuestion(item)) return [];
  const asked = toRunPendingQuestion(item as PendingApprovalWithSpace);
  if ((asked.questions?.length ?? 0) > 1) return [];
  const options = asked.questions?.[0]?.options ?? asked.options ?? [];
  return options.length > 0 && options.length <= 2 && options.every((option) => option.length <= 18) ? options : [];
}

export const oldestFirst = (a: PendingApproval, b: PendingApproval) => timeOf(a.created_at) - timeOf(b.created_at);
export const newestFirst = (a: Ask, b: Ask) => (timeOf(b.resolved_at ?? b.created_at) || 0) - (timeOf(a.resolved_at ?? a.created_at) || 0);

export function outcomeOf(item: Ask): { label: string; tone: "green" | "red" | undefined } {
  const status: string = item.status;
  if (status === "approved") return { label: t("appr.approved"), tone: "green" };
  if (status === "answered") return { label: t("appr.answered"), tone: "green" };
  if (status === "rejected") return { label: t("appr.skippedLabel"), tone: "red" };
  return { label: t("appr.expiredLabel"), tone: undefined };
}

export function changeText(job: ScheduledJob): string {
  const next = job.pending_change;
  if (!next) return "";
  const parts = [next.cron_expression && next.cron_expression !== job.cron_expression ? st("people.req.run", { schedule: describeCron(next.cron_expression).toLowerCase() }) : "", next.goal && next.goal !== job.goal ? st("people.req.doThis", { goal: next.goal }) : ""].filter(Boolean);
  return parts.length ? st("people.req.wantsTo", { changes: parts.join(st("people.req.andSep")) }) : st("people.req.wantsChange");
}
