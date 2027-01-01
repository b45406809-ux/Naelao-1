// Pure helpers for the Plan page and plan-limit notices. No I/O.
// Types are local: the API sends plain JSON and plan ids are arbitrary strings (not only A-D).
import { t as st } from "@/lib/i18n/screens/words";
import { currentLocale, dateLocale } from "@/lib/i18n/translator";


export interface PlanCapacityDto {
  concurrentRuns: number; workersPerRun: number; projects: number; seats: number; sandboxProfile: string;
  alwaysOnSandboxes: number; computerAccounts?: number; dedicatedComputers?: number; scheduledWorkflows: number; phoneLines: number; browser: boolean; voice: boolean; storageGb: number;
}

/** One entry of GET /plan `offers` (the public projection: no Naelao/builder price split). */
export interface PlanOfferDto {
  level: string;
  name: string;
  retailMonthlyUsd: number;
  includedCredits: number;
  modelCatalog: string;
  maxEffort: string;
  capacity: PlanCapacityDto;
  windowCredits: { per5h: number; perDay: number; perWeek: number };
  isDefault: boolean;
}

export interface PlanViolationDto { key: string; requested: number | string | boolean; allowed: number | string | boolean }
type PlanOffer = PlanOfferDto;
type PlanViolation = PlanViolationDto;

/** PlanChangeQuote as the API returns it: dates are ISO strings. */
export interface PlanQuoteDto {
  kind: "upgrade" | "downgrade" | "none";
  dueNowUsd: number;
  creditsNow: number;
  nextRenewalUsd: number;
  effectiveAt: string;
}

// English stays as it was written for the US; other languages use their own way.
export const locale = () => currentLocale() === "en" ? "en-US" : dateLocale();

export function formatUsd(n: number): string {
  const v = Number.isFinite(n) ? n : 0;
  return Number.isInteger(v) ? `$${v.toLocaleString(locale())}` : `$${v.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatCount(n: number): string {
  return (Number.isFinite(n) ? Math.round(n) : 0).toLocaleString(locale());
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return st("words.plan.cycleEnd");
  return d.toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** One sentence describing what confirming a plan change will do. */
export function quoteText(q: PlanQuoteDto): string {
  if (q.kind === "upgrade") {
    return `Due now ${formatUsd(q.dueNowUsd)} (prorated), +${formatCount(q.creditsNow)} credits now, then ${formatUsd(q.nextRenewalUsd)}/month`;
  }
  if (q.kind === "downgrade") return `Changes on ${formatDate(q.effectiveAt)}, then ${formatUsd(q.nextRenewalUsd)}/month`;
  return "This is your current plan.";
}

const PROFILE_LABEL: Record<string, string> = { lite: "Lite", "standard-1": "Standard 1", "standard-2": "Standard 2", "standard-3": "Standard 3", "standard-4": "Standard 4" };
const CATALOG_LABEL: Record<string, string> = { free: "Starter models", growth: "Growth models", business: "Business models", enterprise: "All models" };

export function sandboxLabel(profile: string): string { return PROFILE_LABEL[profile] ?? profile; }
export function modelTierLabel(catalog: string): string { return CATALOG_LABEL[catalog] ?? catalog; }

/** Display name for a plan id when only the id is known: short ids read "Plan C", longer ones are shown as-is. */
export function planLetter(level: string): string { return level.length <= 2 ? st("words.plan.letter", { level }) : level; }

/** Key capacities as label/value rows, in display order. */
export function capacityRows(offer: PlanOffer): Array<[string, string]> {
  const c = offer.capacity;
  const yn = (b: boolean) => (b ? "Included" : "Not included");
  return [
    ["Concurrent runs", formatCount(c.concurrentRuns)],
    ["Workers per run", formatCount(c.workersPerRun)],
    ["Projects", formatCount(c.projects)],
    ["Seats", formatCount(c.seats)],
    ["Sandbox size", sandboxLabel(c.sandboxProfile)],
    ["Always-on sandboxes", formatCount(c.alwaysOnSandboxes)],
    ["Bots on the shared computer at once", formatCount(c.computerAccounts ?? 1)],
    ["Projects with their own computer", formatCount(c.dedicatedComputers ?? 0)],
    ["Scheduled workflows", formatCount(c.scheduledWorkflows)],
    ["Phone lines", formatCount(c.phoneLines)],
    ["Browser", yn(c.browser)],
    ["Voice", yn(c.voice)],
    ["Storage", `${formatCount(c.storageGb)} GB`],
  ];
}

export function windowText(w: PlanOffer["windowCredits"]): string[] {
  return [
    `Up to ${formatCount(w.per5h)} credits per 5 hours`,
    `Up to ${formatCount(w.perDay)} credits per day`,
    `Up to ${formatCount(w.perWeek)} credits per week`,
  ];
}

const VIOLATIONS = ["concurrentRuns", "workersPerRun", "projects", "seats", "sandboxProfile", "alwaysOnSandboxes", "computerAccounts", "dedicatedComputers", "scheduledWorkflows", "phoneLines", "browser", "voice", "storageGb", "effort"] as const;

export interface PlanLimitInfo { violations: PlanViolation[]; upgradeTo?: string | null }

/** "Voice calling needs Plan C" style lines, one per violation. */
export function violationLines(info: PlanLimitInfo): string[] {
  const plan = info.upgradeTo ? planLetter(info.upgradeTo) : st("words.plan.higher");
  return info.violations.map((v) => {
    const known = VIOLATIONS.find((one) => one === v.key);
    const label = known ? st(`words.viol.${known}`) : String(v.key);
    return typeof v.allowed === "boolean" ? st("words.viol.needs", { label, plan }) : st("words.viol.needsAllows", { label, plan, allowed: String(v.allowed) });
  });
}

/** Extract plan violations from an ApiError body or a save response; null when there are none. */
export function readPlanLimitInfo(body: unknown): PlanLimitInfo | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const raw = Array.isArray(b.violations) ? b.violations : Array.isArray(b.plan_warnings) ? b.plan_warnings : null;
  if (!raw || raw.length === 0) return null;
  const violations = raw.filter((v): v is PlanViolation => !!v && typeof v === "object" && typeof (v as { key?: unknown }).key === "string");
  if (!violations.length) return null;
  const upgradeTo = typeof b.upgradeTo === "string" ? (b.upgradeTo as string) : null;
  return { violations, upgradeTo };
}
