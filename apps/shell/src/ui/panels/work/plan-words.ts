// A plan in words a business owner uses. Numbers and prices always come from the server.

import { formatCount, formatDate, formatUsd, type PlanOfferDto, type PlanQuoteDto, type PlanViolationDto } from "@/lib/plan-format";
import { dateLocale } from "@/lib/i18n/translator";
import { t } from "@/lib/i18n/screens/people";

const SIZE = { lite: "people.plan.small", "standard-1": "people.plan.standard", "standard-2": "people.plan.large", "standard-3": "people.plan.larger", "standard-4": "people.plan.largest" } as const;
const MODELS = { free: "people.plan.starter", growth: "people.plan.growth", business: "people.plan.business", enterprise: "people.plan.all" } as const;
const size = (name: string) => { const key = SIZE[name as keyof typeof SIZE]; return key ? t(key) : name; };
const yes = (on: boolean) => t(on ? "people.yes" : "people.no");

export const planLine = (offer: PlanOfferDto) => t("people.plan.line", {
  people: t("people.plan.people", { count: offer.capacity.seats, n: offer.capacity.seats.toLocaleString(dateLocale()) }),
  bots: t("people.plan.botCount", { count: offer.capacity.projects, n: offer.capacity.projects.toLocaleString(dateLocale()) }),
});

export function compareRows(offer: PlanOfferDto): Array<[string, string]> {
  const { capacity: c, windowCredits: w } = offer;
  const models = MODELS[offer.modelCatalog as keyof typeof MODELS];
  return [
    [t("people.plan.creditsMonth"), formatCount(offer.includedCredits)], [t("people.plan.credits5h"), formatCount(w.per5h)], [t("people.plan.creditsDay"), formatCount(w.perDay)], [t("people.plan.creditsWeek"), formatCount(w.perWeek)],
    [t("people.plan.seats"), formatCount(c.seats)], [t("people.plan.bots"), formatCount(c.projects)], [t("people.plan.jobs"), formatCount(c.concurrentRuns)], [t("people.plan.helpers"), formatCount(c.workersPerRun)], [t("people.plan.schedules"), formatCount(c.scheduledWorkflows)],
    [t("people.plan.models"), models ? t(models) : offer.modelCatalog], [t("people.plan.browser"), yes(c.browser)], [t("people.plan.voice"), yes(c.voice)], [t("people.plan.phone"), formatCount(c.phoneLines)],
    [t("people.plan.computerSize"), size(c.sandboxProfile)], [t("people.plan.alwaysOn"), formatCount(c.alwaysOnSandboxes)], [t("people.plan.shared"), formatCount(c.computerAccounts ?? 1)], [t("people.plan.own"), formatCount(c.dedicatedComputers ?? 0)],
    [t("people.plan.storage"), `${formatCount(c.storageGb)} GB`],
  ];
}

export function quoteWords(quote: PlanQuoteDto, name: string): { title: string; text: string; yes: string } {
  const then = t("people.plan.aMonth", { price: formatUsd(quote.nextRenewalUsd) });
  if (quote.kind === "upgrade") return quote.dueNowUsd > 0
    ? { title: t("people.plan.payTitle", { price: formatUsd(quote.dueNowUsd), name }), text: t("people.plan.payText", { credits: formatCount(quote.creditsNow), then }), yes: t("people.plan.pay", { price: formatUsd(quote.dueNowUsd) }) }
    : { title: t("people.plan.moveTitle", { name }), text: t("people.plan.moveText", { credits: formatCount(quote.creditsNow), then }), yes: t("people.plan.moveTitle", { name }) };
  if (quote.kind === "downgrade") return { title: t("people.plan.switchTitle", { name }), text: t("people.plan.switchText", { date: formatDate(quote.effectiveAt), then }), yes: t("people.plan.switchTitle", { name }) };
  return { title: t("people.plan.currentTitle", { name }), text: t("people.plan.noChange"), yes: "" };
}

const OVER = {
  concurrentRuns: "people.over.jobs", workersPerRun: "people.over.helpers", projects: "people.over.bots", seats: "people.over.people", sandboxProfile: "people.over.computerSize", alwaysOnSandboxes: "people.over.alwaysOn", computerAccounts: "people.over.shared",
  dedicatedComputers: "people.over.own", scheduledWorkflows: "people.over.schedules", phoneLines: "people.over.phone", browser: "people.over.browser", voice: "people.over.voice", storageGb: "people.over.storage", effort: "people.over.effort",
} as const;
/** Why a smaller plan does not fit yet, one line for each thing to bring down first. */
export const overLines = (items: PlanViolationDto[]) => items.map((item) => {
  const key = OVER[item.key as keyof typeof OVER], what = key ? t(key) : item.key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  if (typeof item.allowed === "boolean" || typeof item.requested === "boolean") return t("people.over.hasNo", { what });
  if (typeof item.allowed === "string") return t("people.over.above", { what, yours: size(String(item.requested)), theirs: size(item.allowed) });
  return t("people.over.youUse", { requested: item.requested as number, what, allowed: item.allowed as number });
});
