// A plan in words a business owner uses. Numbers and prices always come from the server.

import { formatCount, formatDate, formatUsd, type PlanOfferDto, type PlanQuoteDto, type PlanViolationDto } from "@/lib/plan-format";
import { count } from "./format";

const SIZE: Record<string, string> = { lite: "Small", "standard-1": "Standard", "standard-2": "Large", "standard-3": "Larger", "standard-4": "Largest" };
const MODELS: Record<string, string> = { free: "Starter", growth: "Growth", business: "Business", enterprise: "All" };
const yes = (on: boolean) => on ? "Yes" : "No";

export const planLine = (offer: PlanOfferDto) => `${count(offer.capacity.seats, "person", "people")}, ${count(offer.capacity.projects, "bot")}`;

export function compareRows(offer: PlanOfferDto): Array<[string, string]> {
  const { capacity: c, windowCredits: w } = offer;
  return [
    ["Credits a month", formatCount(offer.includedCredits)], ["Credits in 5 hours, at most", formatCount(w.per5h)], ["Credits a day, at most", formatCount(w.perDay)], ["Credits a week, at most", formatCount(w.perWeek)],
    ["People", formatCount(c.seats)], ["Bots", formatCount(c.projects)], ["Jobs at the same time", formatCount(c.concurrentRuns)], ["Helpers per job", formatCount(c.workersPerRun)], ["Schedules and workflows", formatCount(c.scheduledWorkflows)],
    ["Models", MODELS[offer.modelCatalog] ?? offer.modelCatalog], ["Use of a browser", yes(c.browser)], ["Voice calls", yes(c.voice)], ["Phone lines", formatCount(c.phoneLines)],
    ["Computer size", SIZE[c.sandboxProfile] ?? c.sandboxProfile], ["Computers that stay on", formatCount(c.alwaysOnSandboxes)], ["Bots at once on the shared computer", formatCount(c.computerAccounts ?? 1)], ["Bots with their own computer", formatCount(c.dedicatedComputers ?? 0)],
    ["File storage", `${formatCount(c.storageGb)} GB`],
  ];
}

export function quoteWords(quote: PlanQuoteDto, name: string): { title: string; text: string; yes: string } {
  const then = `${formatUsd(quote.nextRenewalUsd)} a month`;
  if (quote.kind === "upgrade") return quote.dueNowUsd > 0
    ? { title: `Pay ${formatUsd(quote.dueNowUsd)} today for ${name}`, text: `That covers the rest of this month and adds ${formatCount(quote.creditsNow)} credits now. After that it is ${then}.`, yes: `Pay ${formatUsd(quote.dueNowUsd)}` }
    : { title: `Move to ${name}`, text: `Nothing to pay today. You get ${formatCount(quote.creditsNow)} credits now. After that it is ${then}.`, yes: `Move to ${name}` };
  if (quote.kind === "downgrade") return { title: `Switch to ${name}`, text: `Your plan stays as it is until ${formatDate(quote.effectiveAt)}. After that it is ${then}.`, yes: `Switch to ${name}` };
  return { title: `${name} is your plan`, text: "Nothing changes.", yes: "" };
}

const OVER: Record<string, string> = {
  concurrentRuns: "jobs at the same time", workersPerRun: "helpers per job", projects: "bots", seats: "people", sandboxProfile: "computer size", alwaysOnSandboxes: "computers that stay on", computerAccounts: "bots at once on the shared computer",
  dedicatedComputers: "bots with their own computer", scheduledWorkflows: "schedules and workflows", phoneLines: "phone lines", browser: "use of a browser", voice: "voice calls", storageGb: "file storage", effort: "how hard bots think",
};
/** Why a smaller plan does not fit yet, one line for each thing to bring down first. */
export const overLines = (items: PlanViolationDto[]) => items.map((item) => {
  const what = OVER[item.key] ?? item.key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  if (typeof item.allowed === "boolean" || typeof item.requested === "boolean") return `It has no ${what}`;
  if (typeof item.allowed === "string") return `Your ${what} is above it (${SIZE[String(item.requested)] ?? item.requested}, it has ${SIZE[item.allowed] ?? item.allowed})`;
  return `You use ${item.requested} ${what}, it has ${item.allowed}`;
});
