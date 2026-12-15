// Pure editor-state operations for the plan class editor. A draft is a plain mutable PlanClass; every operation
// returns a new draft (never mutates). Validation is the billing-core validatePlanClass, shared with the server.
import { MAX_PLANS_PER_CLASS, retailMonthlyUsd, validatePlanClass, windowCredits, type ClassPlan, type PlanClass } from "@naelao/billing-core";

export interface DraftClass { id: string; name: string; description: string; plans: ClassPlan[] }

export const MARKUP_STEPS = [0, 25, 50, 100] as const;

export function toDraft(cls: PlanClass): DraftClass {
  return { id: cls.id, name: cls.name, description: cls.description, plans: cls.plans.map(clonePlan) };
}

export function clonePlan(plan: ClassPlan): ClassPlan {
  return { ...plan, capacity: { ...plan.capacity }, windows: { ...plan.windows } };
}

/** A minimal valid first plan. */
export function blankPlan(level = "A"): ClassPlan {
  return {
    level, name: "New plan", naelaoMonthlyUsd: 10, includedCredits: 500, modelCatalog: "free", maxEffort: "low",
    capacity: { concurrentRuns: 1, workersPerRun: 1, projects: 1, seats: 1, sandboxProfile: "lite", alwaysOnSandboxes: 0, computerAccounts: 1, dedicatedComputers: 0, scheduledWorkflows: 1, phoneLines: 0, browser: false, voice: false, storageGb: 1 },
    windows: { per5hPct: 6, perDayPct: 12, perWeekPct: 40 },
  };
}

export function blankClass(id: string, name: string, description = ""): DraftClass {
  return { id, name, description, plans: [blankPlan("A")] };
}

/** Copy an existing class under a new id/name. */
export function copyClass(from: PlanClass, id: string, name: string, description?: string): DraftClass {
  return { ...toDraft(from), id, name, description: description ?? from.description };
}

/** Turns "My Class!" into "my_class" (a valid class id candidate; validation still decides). */
export function slugifyClassId(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[a-z]/.test(slug) ? slug.slice(0, 48) : slug ? `c_${slug}`.slice(0, 48) : "";
}

/** The next free plan id: "B" after "A" while single letters are free, else "plan_N". */
export function nextPlanId(plans: readonly ClassPlan[], hint?: string): string {
  const used = new Set(plans.map((p) => p.level));
  if (hint) {
    for (let n = 2; n < 100; n++) { const id = `${hint}_${n}`.slice(0, 32); if (!used.has(id)) return id; }
  }
  for (let c = 65; c <= 90; c++) { const id = String.fromCharCode(c); if (!used.has(id)) return id; }
  for (let n = plans.length + 1; ; n++) { const id = `plan_${n}`; if (!used.has(id)) return id; }
}

export function canAddPlan(draft: DraftClass): boolean { return draft.plans.length < MAX_PLANS_PER_CLASS; }

/** Append a plan: a copy of the last (priced a little higher so the ladder stays valid) or a blank one. */
export function addPlan(draft: DraftClass): DraftClass {
  if (!canAddPlan(draft)) return draft;
  const last = draft.plans[draft.plans.length - 1];
  const level = nextPlanId(draft.plans);
  if (!last) return { ...draft, plans: [blankPlan(level)] };
  const next = clonePlan(last);
  next.level = level;
  next.name = `${last.name} +`.slice(0, 60);
  next.naelaoMonthlyUsd = Math.round((last.naelaoMonthlyUsd * 1.5 + 1) * 100) / 100;
  next.includedCredits = Math.ceil(last.includedCredits * 1.5) + 1;
  return { ...draft, plans: [...draft.plans, next] };
}

/** Insert a copy right after the plan at `index`. */
export function duplicatePlan(draft: DraftClass, index: number): DraftClass {
  const src = draft.plans[index];
  if (!src || !canAddPlan(draft)) return draft;
  const copy = clonePlan(src);
  copy.level = nextPlanId(draft.plans, src.level);
  copy.name = `${src.name} copy`.slice(0, 60);
  const plans = [...draft.plans];
  plans.splice(index + 1, 0, copy);
  return { ...draft, plans };
}

export function removePlan(draft: DraftClass, index: number): DraftClass {
  if (draft.plans.length <= 1 || index < 0 || index >= draft.plans.length) return draft;
  return { ...draft, plans: draft.plans.filter((_, i) => i !== index) };
}

/** Move a plan one place left (-1) or right (+1). */
export function movePlan(draft: DraftClass, index: number, delta: -1 | 1): DraftClass {
  const to = index + delta;
  if (index < 0 || index >= draft.plans.length || to < 0 || to >= draft.plans.length) return draft;
  const plans = [...draft.plans];
  [plans[index], plans[to]] = [plans[to]!, plans[index]!];
  return { ...draft, plans };
}

export type PlanFieldPath =
  | "level" | "name" | "naelaoMonthlyUsd" | "includedCredits" | "modelCatalog" | "maxEffort"
  | `capacity.${keyof ClassPlan["capacity"]}` | `windows.${keyof ClassPlan["windows"]}`;

/** Set one field of one plan. */
export function setPlanField(draft: DraftClass, index: number, path: PlanFieldPath, value: string | number | boolean): DraftClass {
  const plan = draft.plans[index];
  if (!plan) return draft;
  const next = clonePlan(plan) as unknown as Record<string, unknown>;
  const [head, tail] = path.split(".") as [string, string | undefined];
  if (tail) (next[head] as Record<string, unknown>)[tail] = value;
  else next[head] = value;
  const plans = [...draft.plans];
  plans[index] = next as unknown as ClassPlan;
  return { ...draft, plans };
}

/** Parse a number input: "" and garbage become NaN so validation flags them instead of silently saving 0. */
export function parseNumberInput(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text);
}

export function validateDraft(draft: DraftClass): { ok: true; planClass: PlanClass } | { ok: false; errors: string[] } {
  // JSON round trip: NaN becomes null, which validatePlanClass rejects, the same as the server would.
  const result = validatePlanClass(JSON.parse(JSON.stringify(draft)));
  return result.ok ? { ok: true, planClass: result.planClass } : { ok: false, errors: result.errors };
}

/** Customer price at a builder markup, and the credit amounts of the limit windows (both tolerate half-edited plans). */
export function customerPrice(plan: ClassPlan, markupPct: number): number {
  return Number.isFinite(plan.naelaoMonthlyUsd) ? retailMonthlyUsd(plan, markupPct) : Number.NaN;
}

export function windowAmounts(plan: ClassPlan): { per5h: number; perDay: number; perWeek: number } {
  if (!Number.isFinite(plan.includedCredits) || !["per5hPct", "perDayPct", "perWeekPct"].every((k) => Number.isFinite(plan.windows[k as keyof ClassPlan["windows"]]))) {
    return { per5h: Number.NaN, perDay: Number.NaN, perWeek: Number.NaN };
  }
  return windowCredits(plan);
}

export function priceRange(cls: PlanClass): { min: number; max: number } {
  const prices = cls.plans.map((p) => p.naelaoMonthlyUsd);
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

export function isDirty(draft: DraftClass, saved: PlanClass | null): boolean {
  return JSON.stringify(draft) !== JSON.stringify(saved ? toDraft(saved) : null);
}

/** Keep each server error attached to the plan it names ("plan 2: ...") so the table can mark that column. */
export function errorsByPlan(errors: readonly string[]): { general: string[]; byPlan: Map<number, string[]> } {
  const general: string[] = [];
  const byPlan = new Map<number, string[]>();
  for (const e of errors) {
    const m = /^plan (\d+):/.exec(e);
    if (m) { const i = Number(m[1]) - 1; byPlan.set(i, [...(byPlan.get(i) ?? []), e.replace(/^plan \d+:\s*/, "")]); }
    else general.push(e);
  }
  return { general, byPlan };
}
