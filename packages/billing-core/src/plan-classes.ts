/**
 * Plan classes (owner decision 2026-11-30, "classes and plans" model).
 *
 * Naelao defines plan CLASSES (one per kind of template: personal assistant, business ops, ...). Each class
 * has four plans, A (simplest) to D (most capable). A plan unlocks capacity and capabilities (concurrency,
 * sandbox size, models, phone/browser/voice, limit windows) and includes a monthly credit grant, so a Space
 * never starts at zero credits. Credits pay for usage (cost x margin); the plan price is Naelao's profit plus
 * the fixed cost of anything reserved.
 *
 * A template builder picks ONE class, shows 1-3 of its plans, and adds a markup on top of Naelao's plan price
 * within BUILDER_MARKUP_RANGE. The markup is the builder's earning.
 *
 * Pure and dependency-free: no I/O, no money movement. Prices are placeholders until the owner confirms
 * provider costs (see docs/research/naelao-usage-billing-model-spec.md).
 */
import type { CatalogPlan } from "./openrouter-plan-catalog.js";

export const PLAN_CLASSES_VERSION = "plan-classes-2026-11-30";

export type PlanLevel = "A" | "B" | "C" | "D";
export const PLAN_LEVELS: readonly PlanLevel[] = ["A", "B", "C", "D"];

/** Sandbox/container size profiles (same names as @naelao/entitlements EXECUTION_PROFILES). */
export type SandboxProfile = "lite" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
export const SANDBOX_PROFILE_ORDER: readonly SandboxProfile[] = ["lite", "standard-1", "standard-2", "standard-3", "standard-4"];

export type EffortCeiling = "low" | "medium" | "high" | "max";
const EFFORT_ORDER: readonly EffortCeiling[] = ["low", "medium", "high", "max"];

/** What a plan admits. Numbers are maximums; booleans are capabilities. */
export interface PlanCapacity {
  concurrentRuns: number;
  workersPerRun: number;
  projects: number;
  seats: number;
  /** Agent37 sandbox (AgentPort, Naelao-managed) size; sandboxes sleep when idle. */
  sandboxProfile: SandboxProfile;
  /** Sandboxes kept running while idle (the expensive part). */
  alwaysOnSandboxes: number;
  scheduledWorkflows: number;
  phoneLines: number;
  browser: boolean;
  voice: boolean;
  storageGb: number;
}

/** Credit limit windows as a percentage of the plan's monthly included credits. */
export interface PlanWindows { per5hPct: number; perDayPct: number; perWeekPct: number }

export interface ClassPlan {
  level: PlanLevel;
  name: string;
  /** Naelao's monthly price before the builder's markup (USD). */
  naelaoMonthlyUsd: number;
  /** Credits granted every billing cycle (expire at cycle end). Never 0. */
  includedCredits: number;
  /** Which OpenRouter plan catalog the plan's models come from (free=starter ten ... enterprise=all). */
  modelCatalog: CatalogPlan;
  maxEffort: EffortCeiling;
  capacity: PlanCapacity;
  windows: PlanWindows;
}

export interface PlanClass {
  id: string;
  name: string;
  description: string;
  plans: Readonly<Record<PlanLevel, ClassPlan>>;
}

/** Builder markup bounds, as a percentage of Naelao's plan price. */
export const BUILDER_MARKUP_RANGE = Object.freeze({ minPct: 0, maxPct: 100 });

/** Extra credits a customer can buy (same for every class). Bought credits roll over for 12 months. */
export const CREDIT_TOPUP_PACKS = Object.freeze([
  { credits: 1000, usd: 12 },
  { credits: 5000, usd: 55 },
  { credits: 20000, usd: 200 },
] as const);
export const TOPUP_CREDIT_VALIDITY_DAYS = 365;

const W_BASE: PlanWindows = { per5hPct: 6, perDayPct: 12, perWeekPct: 40 };
const W_PRO: PlanWindows = { per5hPct: 8, perDayPct: 15, perWeekPct: 45 };
const W_MAX: PlanWindows = { per5hPct: 10, perDayPct: 20, perWeekPct: 50 };

function cap(partial: Partial<PlanCapacity> & Pick<PlanCapacity, "concurrentRuns" | "workersPerRun" | "sandboxProfile">): PlanCapacity {
  return {
    projects: 3, seats: 1, alwaysOnSandboxes: 0, scheduledWorkflows: 2, phoneLines: 0,
    browser: false, voice: false, storageGb: 2, ...partial,
  };
}

function plans(defs: Record<PlanLevel, Omit<ClassPlan, "level">>): Readonly<Record<PlanLevel, ClassPlan>> {
  const out = {} as Record<PlanLevel, ClassPlan>;
  for (const level of PLAN_LEVELS) out[level] = Object.freeze({ level, ...defs[level] });
  return Object.freeze(out);
}

// OWNER DECISION: every price, credit grant and limit below is a starting placeholder.
export const PLAN_CLASSES: Readonly<Record<string, PlanClass>> = Object.freeze({
  personal_assistant: {
    id: "personal_assistant",
    name: "Personal assistant",
    description: "One person's assistant: chat, tasks, inbox and light automation.",
    plans: plans({
      A: { name: "Simple", naelaoMonthlyUsd: 9, includedCredits: 300, modelCatalog: "free", maxEffort: "low", windows: W_BASE,
        capacity: cap({ concurrentRuns: 1, workersPerRun: 1, projects: 2, sandboxProfile: "lite", scheduledWorkflows: 1, storageGb: 1 }) },
      B: { name: "Better", naelaoMonthlyUsd: 29, includedCredits: 1500, modelCatalog: "growth", maxEffort: "medium", windows: W_BASE,
        capacity: cap({ concurrentRuns: 2, workersPerRun: 3, projects: 5, sandboxProfile: "standard-1", scheduledWorkflows: 5, browser: true, storageGb: 5 }) },
      C: { name: "Pro", naelaoMonthlyUsd: 79, includedCredits: 5000, modelCatalog: "business", maxEffort: "high", windows: W_PRO,
        capacity: cap({ concurrentRuns: 5, workersPerRun: 6, projects: 15, seats: 2, sandboxProfile: "standard-2", scheduledWorkflows: 15, phoneLines: 1, browser: true, voice: true, storageGb: 20 }) },
      D: { name: "Ultimate", naelaoMonthlyUsd: 249, includedCredits: 20000, modelCatalog: "enterprise", maxEffort: "max", windows: W_MAX,
        capacity: cap({ concurrentRuns: 15, workersPerRun: 12, projects: 50, seats: 3, sandboxProfile: "standard-4", alwaysOnSandboxes: 1, scheduledWorkflows: 50, phoneLines: 3, browser: true, voice: true, storageGb: 100 }) },
    }),
  },
  business_ops: {
    id: "business_ops",
    name: "Business operations",
    description: "A business's assistants: customer messages, sales, operations and back office.",
    plans: plans({
      A: { name: "Starter", naelaoMonthlyUsd: 19, includedCredits: 800, modelCatalog: "free", maxEffort: "low", windows: W_BASE,
        capacity: cap({ concurrentRuns: 2, workersPerRun: 2, projects: 5, seats: 2, sandboxProfile: "lite", scheduledWorkflows: 5, storageGb: 5 }) },
      B: { name: "Growth", naelaoMonthlyUsd: 59, includedCredits: 3000, modelCatalog: "growth", maxEffort: "medium", windows: W_BASE,
        capacity: cap({ concurrentRuns: 4, workersPerRun: 4, projects: 15, seats: 5, sandboxProfile: "standard-1", scheduledWorkflows: 20, phoneLines: 1, browser: true, storageGb: 25 }) },
      C: { name: "Scale", naelaoMonthlyUsd: 149, includedCredits: 9000, modelCatalog: "business", maxEffort: "high", windows: W_PRO,
        capacity: cap({ concurrentRuns: 10, workersPerRun: 8, projects: 50, seats: 15, sandboxProfile: "standard-2", scheduledWorkflows: 60, phoneLines: 3, browser: true, voice: true, storageGb: 100 }) },
      D: { name: "Enterprise", naelaoMonthlyUsd: 449, includedCredits: 30000, modelCatalog: "enterprise", maxEffort: "max", windows: W_MAX,
        capacity: cap({ concurrentRuns: 25, workersPerRun: 12, projects: 200, seats: 50, sandboxProfile: "standard-4", alwaysOnSandboxes: 2, scheduledWorkflows: 200, phoneLines: 10, browser: true, voice: true, storageGb: 500 }) },
    }),
  },
  developer: {
    id: "developer",
    name: "Developer and coding",
    description: "Coding agents with real sandboxes, repositories and longer runs.",
    plans: plans({
      A: { name: "Hobby", naelaoMonthlyUsd: 15, includedCredits: 600, modelCatalog: "free", maxEffort: "medium", windows: W_BASE,
        capacity: cap({ concurrentRuns: 1, workersPerRun: 2, projects: 3, sandboxProfile: "standard-1", scheduledWorkflows: 2, storageGb: 5 }) },
      B: { name: "Builder", naelaoMonthlyUsd: 49, includedCredits: 2500, modelCatalog: "growth", maxEffort: "high", windows: W_BASE,
        capacity: cap({ concurrentRuns: 3, workersPerRun: 4, projects: 10, sandboxProfile: "standard-2", scheduledWorkflows: 10, browser: true, storageGb: 25 }) },
      C: { name: "Pro", naelaoMonthlyUsd: 129, includedCredits: 8000, modelCatalog: "business", maxEffort: "high", windows: W_PRO,
        capacity: cap({ concurrentRuns: 6, workersPerRun: 8, projects: 30, seats: 2, sandboxProfile: "standard-3", scheduledWorkflows: 30, browser: true, storageGb: 100 }) },
      D: { name: "Max", naelaoMonthlyUsd: 349, includedCredits: 25000, modelCatalog: "enterprise", maxEffort: "max", windows: W_MAX,
        capacity: cap({ concurrentRuns: 15, workersPerRun: 12, projects: 100, seats: 5, sandboxProfile: "standard-4", alwaysOnSandboxes: 1, scheduledWorkflows: 100, browser: true, voice: true, storageGb: 300 }) },
    }),
  },
  voice_phone: {
    id: "voice_phone",
    name: "Voice and phone",
    description: "Assistants that answer calls and texts.",
    plans: plans({
      A: { name: "Line", naelaoMonthlyUsd: 19, includedCredits: 600, modelCatalog: "free", maxEffort: "low", windows: W_BASE,
        capacity: cap({ concurrentRuns: 1, workersPerRun: 1, projects: 2, sandboxProfile: "lite", phoneLines: 1, voice: true, storageGb: 2 }) },
      B: { name: "Desk", naelaoMonthlyUsd: 49, includedCredits: 2000, modelCatalog: "growth", maxEffort: "medium", windows: W_BASE,
        capacity: cap({ concurrentRuns: 3, workersPerRun: 2, projects: 5, seats: 3, sandboxProfile: "lite", scheduledWorkflows: 5, phoneLines: 2, voice: true, storageGb: 10 }) },
      C: { name: "Center", naelaoMonthlyUsd: 139, includedCredits: 7000, modelCatalog: "business", maxEffort: "high", windows: W_PRO,
        capacity: cap({ concurrentRuns: 8, workersPerRun: 4, projects: 15, seats: 10, sandboxProfile: "standard-1", scheduledWorkflows: 20, phoneLines: 5, browser: true, voice: true, storageGb: 50 }) },
      D: { name: "Network", naelaoMonthlyUsd: 399, includedCredits: 25000, modelCatalog: "enterprise", maxEffort: "max", windows: W_MAX,
        capacity: cap({ concurrentRuns: 25, workersPerRun: 8, projects: 50, seats: 30, sandboxProfile: "standard-2", scheduledWorkflows: 80, phoneLines: 20, browser: true, voice: true, storageGb: 200 }) },
    }),
  },
  team_workspace: {
    id: "team_workspace",
    name: "Team workspace",
    description: "Shared assistants and projects for a team.",
    plans: plans({
      A: { name: "Small team", naelaoMonthlyUsd: 29, includedCredits: 1200, modelCatalog: "free", maxEffort: "low", windows: W_BASE,
        capacity: cap({ concurrentRuns: 2, workersPerRun: 2, projects: 10, seats: 5, sandboxProfile: "lite", scheduledWorkflows: 5, storageGb: 10 }) },
      B: { name: "Team", naelaoMonthlyUsd: 79, includedCredits: 4000, modelCatalog: "growth", maxEffort: "medium", windows: W_BASE,
        capacity: cap({ concurrentRuns: 5, workersPerRun: 4, projects: 30, seats: 15, sandboxProfile: "standard-1", scheduledWorkflows: 20, browser: true, storageGb: 50 }) },
      C: { name: "Department", naelaoMonthlyUsd: 199, includedCredits: 12000, modelCatalog: "business", maxEffort: "high", windows: W_PRO,
        capacity: cap({ concurrentRuns: 12, workersPerRun: 8, projects: 100, seats: 40, sandboxProfile: "standard-2", scheduledWorkflows: 60, phoneLines: 2, browser: true, voice: true, storageGb: 200 }) },
      D: { name: "Organization", naelaoMonthlyUsd: 599, includedCredits: 40000, modelCatalog: "enterprise", maxEffort: "max", windows: W_MAX,
        capacity: cap({ concurrentRuns: 30, workersPerRun: 12, projects: 500, seats: 150, sandboxProfile: "standard-4", alwaysOnSandboxes: 2, scheduledWorkflows: 200, phoneLines: 10, browser: true, voice: true, storageGb: 1000 }) },
    }),
  },
});

export function planClass(classId: string): PlanClass | undefined {
  return Object.hasOwn(PLAN_CLASSES, classId) ? PLAN_CLASSES[classId] : undefined;
}
export function classPlan(classId: string, level: string): ClassPlan | undefined {
  const cls = planClass(classId);
  return cls && (PLAN_LEVELS as readonly string[]).includes(level) ? cls.plans[level as PlanLevel] : undefined;
}

// ---- Template billing (builder side) --------------------------------------------------------------

/** What a template manifest stores under `billing`. */
export interface TemplateBillingConfig {
  classId: string;
  /** 1-3 plans of the class shown to customers, ascending. */
  shownPlans: PlanLevel[];
  /** Builder markup as % of Naelao's plan price (BUILDER_MARKUP_RANGE). */
  markupPct: number;
  /** Plan preselected for new Spaces; must be one of shownPlans. Defaults to the lowest shown plan. */
  defaultPlan?: PlanLevel;
}

export type TemplateBillingValidation = { ok: true; config: Required<TemplateBillingConfig> } | { ok: false; errors: string[] };

export function validateTemplateBilling(input: unknown): TemplateBillingValidation {
  const errors: string[] = [];
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const classId = typeof raw.classId === "string" ? raw.classId : "";
  if (!planClass(classId)) errors.push(`unknown plan class '${classId}'`);
  const shown = Array.isArray(raw.shownPlans) ? raw.shownPlans : [];
  if (shown.length < 1 || shown.length > 3) errors.push("shownPlans must list 1 to 3 plans");
  if (!shown.every((level) => typeof level === "string" && (PLAN_LEVELS as readonly string[]).includes(level))) errors.push("shownPlans may only contain A, B, C or D");
  if (new Set(shown).size !== shown.length) errors.push("shownPlans must not repeat a plan");
  const shownPlans = PLAN_LEVELS.filter((level) => shown.includes(level));
  const markupPct = typeof raw.markupPct === "number" ? raw.markupPct : Number.NaN;
  if (!Number.isFinite(markupPct) || markupPct < BUILDER_MARKUP_RANGE.minPct || markupPct > BUILDER_MARKUP_RANGE.maxPct) {
    errors.push(`markupPct must be between ${BUILDER_MARKUP_RANGE.minPct} and ${BUILDER_MARKUP_RANGE.maxPct}`);
  }
  const defaultPlan = raw.defaultPlan === undefined ? shownPlans[0] : raw.defaultPlan;
  if (defaultPlan !== undefined && !shownPlans.includes(defaultPlan as PlanLevel)) errors.push("defaultPlan must be one of shownPlans");
  if (errors.length) return { ok: false, errors };
  return { ok: true, config: { classId, shownPlans, markupPct, defaultPlan: defaultPlan as PlanLevel } };
}

const cents = (usd: number): number => Math.round(usd * 100) / 100;

/** Customer price = Naelao plan price + builder markup. */
export function retailMonthlyUsd(plan: ClassPlan, markupPct: number): number {
  return cents(plan.naelaoMonthlyUsd * (1 + markupPct / 100));
}

export interface PlanOffer {
  level: PlanLevel;
  name: string;
  retailMonthlyUsd: number;
  naelaoMonthlyUsd: number;
  builderMonthlyUsd: number;
  includedCredits: number;
  modelCatalog: CatalogPlan;
  maxEffort: EffortCeiling;
  capacity: PlanCapacity;
  windowCredits: { per5h: number; perDay: number; perWeek: number };
  isDefault: boolean;
}

/** The plans a template shows its customers, priced. */
export function templatePlanOffers(config: TemplateBillingConfig): PlanOffer[] {
  const validation = validateTemplateBilling(config);
  if (!validation.ok) throw new Error(`template_billing_invalid: ${validation.errors.join("; ")}`);
  const { classId, shownPlans, markupPct, defaultPlan } = validation.config;
  return shownPlans.map((level) => {
    const plan = classPlan(classId, level)!;
    const retail = retailMonthlyUsd(plan, markupPct);
    return {
      level, name: plan.name, retailMonthlyUsd: retail, naelaoMonthlyUsd: plan.naelaoMonthlyUsd,
      builderMonthlyUsd: cents(retail - plan.naelaoMonthlyUsd), includedCredits: plan.includedCredits,
      modelCatalog: plan.modelCatalog, maxEffort: plan.maxEffort, capacity: plan.capacity,
      windowCredits: windowCredits(plan), isDefault: level === defaultPlan,
    };
  });
}

/** Credit caps per window, from the plan's included credits. */
export function windowCredits(plan: ClassPlan): { per5h: number; perDay: number; perWeek: number } {
  const of = (pct: number) => Math.max(1, Math.floor(plan.includedCredits * pct / 100));
  return { per5h: of(plan.windows.per5hPct), perDay: of(plan.windows.perDayPct), perWeek: of(plan.windows.perWeekPct) };
}

// ---- Space settings against the plan (customer side) ----------------------------------------------

/** The settings of a Space that a plan limits. Omitted keys are not checked. */
export interface SpacePlanUsage {
  concurrentRuns?: number;
  workersPerRun?: number;
  projects?: number;
  seats?: number;
  sandboxProfile?: SandboxProfile;
  alwaysOnSandboxes?: number;
  scheduledWorkflows?: number;
  phoneLines?: number;
  browser?: boolean;
  voice?: boolean;
  storageGb?: number;
  effort?: EffortCeiling;
}

export interface PlanViolation { key: keyof SpacePlanUsage; requested: number | string | boolean; allowed: number | string | boolean }

export type PlanEvaluation =
  | { ok: true }
  | { ok: false; violations: PlanViolation[]; upgradeTo: PlanLevel | null };

function violationsFor(plan: ClassPlan, usage: SpacePlanUsage): PlanViolation[] {
  const out: PlanViolation[] = [];
  const c = plan.capacity;
  const numeric = ["concurrentRuns", "workersPerRun", "projects", "seats", "alwaysOnSandboxes", "scheduledWorkflows", "phoneLines", "storageGb"] as const;
  for (const key of numeric) {
    const requested = usage[key];
    if (typeof requested === "number" && requested > c[key]) out.push({ key, requested, allowed: c[key] });
  }
  for (const key of ["browser", "voice"] as const) {
    if (usage[key] === true && !c[key]) out.push({ key, requested: true, allowed: false });
  }
  if (usage.sandboxProfile && SANDBOX_PROFILE_ORDER.indexOf(usage.sandboxProfile) > SANDBOX_PROFILE_ORDER.indexOf(c.sandboxProfile)) {
    out.push({ key: "sandboxProfile", requested: usage.sandboxProfile, allowed: c.sandboxProfile });
  }
  if (usage.effort && EFFORT_ORDER.indexOf(usage.effort) > EFFORT_ORDER.indexOf(plan.maxEffort)) {
    out.push({ key: "effort", requested: usage.effort, allowed: plan.maxEffort });
  }
  return out;
}

/**
 * Whether a Space's proposed settings fit its plan. When they do not, `upgradeTo` is the lowest higher plan
 * (among `offeredPlans`, default all four) that admits every setting, or null when none does.
 */
export function evaluateSpaceUsage(classId: string, level: PlanLevel, usage: SpacePlanUsage, offeredPlans: readonly PlanLevel[] = PLAN_LEVELS): PlanEvaluation {
  const plan = classPlan(classId, level);
  if (!plan) throw new Error("plan_class_unknown");
  const violations = violationsFor(plan, usage);
  if (!violations.length) return { ok: true };
  const higher = PLAN_LEVELS.slice(PLAN_LEVELS.indexOf(level) + 1).filter((l) => offeredPlans.includes(l));
  const upgradeTo = higher.find((l) => violationsFor(classPlan(classId, l)!, usage).length === 0) ?? null;
  return { ok: false, violations, upgradeTo };
}

// ---- Proration and credit buckets ----------------------------------------------------------------

export interface BillingCycle { start: Date; end: Date }

/** Fraction of the cycle still ahead at `at` (0..1). */
export function remainingCycleFraction(cycle: BillingCycle, at: Date): number {
  const total = cycle.end.getTime() - cycle.start.getTime();
  if (!(total > 0)) throw new Error("billing_cycle_invalid");
  const left = cycle.end.getTime() - at.getTime();
  return Math.min(1, Math.max(0, left / total));
}

export interface PlanChangeQuote {
  kind: "upgrade" | "downgrade" | "none";
  /** Charged now for an upgrade (prorated retail difference); 0 otherwise. */
  dueNowUsd: number;
  /** Included credits granted now for an upgrade (prorated difference); 0 otherwise. */
  creditsNow: number;
  /** New monthly retail price from the next renewal. */
  nextRenewalUsd: number;
  /** When the change takes effect. Downgrades wait for the cycle end. */
  effectiveAt: Date;
}

/**
 * Plan change rules: an upgrade applies now, charging the prorated retail difference and granting the prorated
 * extra credits; a downgrade is scheduled for the end of the cycle (no mid-cycle refund).
 */
export function quotePlanChange(input: { classId: string; from: PlanLevel; to: PlanLevel; markupPct: number; cycle: BillingCycle; at: Date }): PlanChangeQuote {
  const from = classPlan(input.classId, input.from);
  const to = classPlan(input.classId, input.to);
  if (!from || !to) throw new Error("plan_class_unknown");
  const nextRenewalUsd = retailMonthlyUsd(to, input.markupPct);
  const rank = PLAN_LEVELS.indexOf(input.to) - PLAN_LEVELS.indexOf(input.from);
  if (rank === 0) return { kind: "none", dueNowUsd: 0, creditsNow: 0, nextRenewalUsd, effectiveAt: input.at };
  if (rank < 0) return { kind: "downgrade", dueNowUsd: 0, creditsNow: 0, nextRenewalUsd, effectiveAt: input.cycle.end };
  const fraction = remainingCycleFraction(input.cycle, input.at);
  return {
    kind: "upgrade",
    dueNowUsd: cents((retailMonthlyUsd(to, input.markupPct) - retailMonthlyUsd(from, input.markupPct)) * fraction),
    creditsNow: Math.floor((to.includedCredits - from.includedCredits) * fraction),
    nextRenewalUsd,
    effectiveAt: input.at,
  };
}

export interface CreditBucket {
  id: string;
  kind: "plan" | "topup" | "promo";
  remaining: number;
  expiresAt: Date;
}

/**
 * Spend order: plan credits first, then promo, then bought (top-up) credits; within a kind the soonest to
 * expire first. Expired buckets are skipped. Returns the draws and any shortfall (never negative balances).
 */
export function drawCredits(buckets: readonly CreditBucket[], amount: number, at: Date): { draws: { id: string; credits: number }[]; shortfall: number } {
  if (!Number.isFinite(amount) || amount < 0) throw new Error("credit_amount_invalid");
  const order = { plan: 0, promo: 1, topup: 2 } as const;
  const usable = buckets
    .filter((b) => b.remaining > 0 && b.expiresAt.getTime() > at.getTime())
    .sort((a, b) => order[a.kind] - order[b.kind] || a.expiresAt.getTime() - b.expiresAt.getTime());
  let left = Math.ceil(amount);
  const draws: { id: string; credits: number }[] = [];
  for (const bucket of usable) {
    if (left <= 0) break;
    const take = Math.min(bucket.remaining, left);
    draws.push({ id: bucket.id, credits: take });
    left -= take;
  }
  return { draws, shortfall: left };
}

/** Limit windows apply to plan credits only; bought credits are limited only per minute, by concurrency and per run. */
export function windowsApplyTo(kind: CreditBucket["kind"]): boolean {
  return kind === "plan" || kind === "promo";
}
