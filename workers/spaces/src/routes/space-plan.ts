// Plan classes, server side (records and gating only, no money). A Space's plan lives in its config_json at
// `productConfig.planSubscription`; B9 checkout will move it to a table. Everything here is pure data plus four
// Space-scoped routes (GET /plan, POST /plan/quote, POST /plan/change, PUT /plan/alerts) and the shared settings gate.
import { planChangeAuditStatement } from "./audit.js";
import {
  ACCOUNTS_PER_PROFILE, DEFAULT_PLAN_CATALOG, SANDBOX_PROFILE_ORDER, classPlan, classPlanIds, evaluateSpaceUsage, planClass, quotePlanChange, retailMonthlyUsd,
  templatePlanOffers, validateTemplateBilling, windowCredits,
  type EffortCeiling, type PlanCatalog, type PlanLevel, type PlanOffer, type PlanViolation, type SandboxProfile, type SpacePlanUsage, type TemplateBillingConfig,
} from "@naelao/billing-core";
import { requireInternalHmac } from "@naelao/http";
import type { Hono } from "hono";
import { requireSpaceMembership } from "../space-auth.js";
import { loadPlanCatalog } from "../plan-catalog.js";

export interface PlanSubscription {
  classId: string;
  level: PlanLevel;
  markupPct: number;
  cycleStart: string;
  cycleEnd: string;
  status: "trial" | "active";
  pendingDowngradeTo?: PlanLevel;
  /** Snapshot of the template's shown plans, so upgrade suggestions only name plans the customer can buy. */
  shownPlans?: PlanLevel[];
}

const ALERT_THRESHOLDS = [50, 80, 100];
/** Percent-of-credits notices the Space's admins chose; 80 and 100 until they choose. An empty list is off. */
export function usageAlertThresholds(config: Record<string, unknown>): number[] {
  const saved = obj(obj(config.productConfig).usageAlerts).thresholds;
  return Array.isArray(saved) ? ALERT_THRESHOLDS.filter((value) => saved.includes(value)) : [80, 100];
}

export interface SpacePlanEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  PLAN_GATING_ENFORCED?: string;
  PLAN_CHANGE_SELF_SERVE_ENABLED?: string;
}

export const PLAN_TRIAL_DAYS = 30;
const DAY_MS = 86_400_000;

export function parseConfig(json: string | null | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
const obj = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** The Space's plan record, or null for Spaces without one (no gating). */
export function readPlanSubscription(config: Record<string, unknown>, catalog: PlanCatalog = DEFAULT_PLAN_CATALOG): PlanSubscription | null {
  const raw = obj(obj(config.productConfig).planSubscription);
  const level = raw.level as PlanLevel;
  if (typeof raw.classId !== "string" || !planClass(raw.classId, catalog)) return null;
  const ids: readonly string[] = classPlanIds(raw.classId, catalog);
  if (!ids.includes(level)) return null;
  if (typeof raw.cycleStart !== "string" || typeof raw.cycleEnd !== "string" || !Number.isFinite(Date.parse(raw.cycleStart)) || !Number.isFinite(Date.parse(raw.cycleEnd))) return null;
  const pending = ids.includes(raw.pendingDowngradeTo as string) ? raw.pendingDowngradeTo as PlanLevel : undefined;
  const shown = Array.isArray(raw.shownPlans) ? (raw.shownPlans as unknown[]).filter((l): l is PlanLevel => ids.includes(l as string)) : undefined;
  return {
    classId: raw.classId, level, markupPct: typeof raw.markupPct === "number" ? raw.markupPct : 0,
    cycleStart: raw.cycleStart, cycleEnd: raw.cycleEnd, status: raw.status === "active" ? "active" : "trial",
    ...(pending ? { pendingDowngradeTo: pending } : {}), ...(shown?.length ? { shownPlans: shown } : {}),
  };
}

/** The plan a new Space starts on for a template that has `billing`: default plan, trial, 30-day cycle. */
export function initialPlanSubscription(billing: unknown, now: Date, catalog: PlanCatalog = DEFAULT_PLAN_CATALOG): PlanSubscription | null {
  const checked = validateTemplateBilling(billing, catalog);
  if (!checked.ok) return null;
  const { classId, defaultPlan, markupPct, shownPlans } = checked.config;
  return { classId, level: defaultPlan, markupPct, cycleStart: now.toISOString(), cycleEnd: new Date(now.getTime() + PLAN_TRIAL_DAYS * DAY_MS).toISOString(), status: "trial", shownPlans };
}

const EFFORT_TO_CEILING: Record<string, EffortCeiling> = { low: "low", medium: "medium", high: "high", ultra: "max", max: "max" };

/**
 * Map the settings that exist today in a Space's config_json (`productConfig.*`) onto plan-limited usage.
 * Keys read: modelConfig.effort, voice.enabled, phone.lines (number or array), browser.enabled,
 * sandbox.profile | runtime.size, concurrency (number) or concurrency.{concurrentRuns,workersPerRun}.
 * Absent settings are omitted (not checked).
 */
export function planUsageFromConfig(config: Record<string, unknown>): SpacePlanUsage {
  const pc = obj(config.productConfig);
  const usage: SpacePlanUsage = {};
  const effort = EFFORT_TO_CEILING[String(obj(pc.modelConfig).effort)];
  if (effort) usage.effort = effort;
  const voice = obj(pc.voice).enabled;
  if (typeof voice === "boolean") usage.voice = voice;
  const lines = obj(pc.phone).lines;
  if (typeof lines === "number" && Number.isFinite(lines)) usage.phoneLines = lines;
  else if (Array.isArray(lines)) usage.phoneLines = lines.length;
  const browser = obj(pc.browser).enabled;
  if (typeof browser === "boolean") usage.browser = browser;
  const profile = obj(pc.sandbox).profile ?? obj(pc.runtime).size;
  if (typeof profile === "string" && (SANDBOX_PROFILE_ORDER as readonly string[]).includes(profile)) usage.sandboxProfile = profile as SandboxProfile;
  // The Space's shared computer (productConfig.computer): its size, how many project bots may use it at
  // once, and which projects have a computer of their own.
  const computer = obj(pc.computer);
  if (usage.sandboxProfile === undefined && typeof computer.profile === "string" && (SANDBOX_PROFILE_ORDER as readonly string[]).includes(computer.profile)) usage.sandboxProfile = computer.profile as SandboxProfile;
  if (typeof computer.accounts === "number" && Number.isFinite(computer.accounts)) usage.computerAccounts = computer.accounts;
  if (Array.isArray(computer.dedicatedProjects)) usage.dedicatedComputers = new Set(computer.dedicatedProjects).size;
  const conc = pc.concurrency;
  if (typeof conc === "number" && Number.isFinite(conc)) usage.concurrentRuns = conc;
  else {
    const c = obj(conc);
    if (typeof c.concurrentRuns === "number") usage.concurrentRuns = c.concurrentRuns;
    if (typeof c.workersPerRun === "number") usage.workersPerRun = c.workersPerRun;
  }
  return usage;
}

export interface SerializedQuote { kind: string; dueNowUsd: number; creditsNow: number; nextRenewalUsd: number; effectiveAt: string }
export function quoteFor(sub: PlanSubscription, to: PlanLevel, at = new Date(), catalog: PlanCatalog = DEFAULT_PLAN_CATALOG): SerializedQuote {
  const q = quotePlanChange({ classId: sub.classId, from: sub.level, to, markupPct: sub.markupPct, cycle: { start: new Date(sub.cycleStart), end: new Date(sub.cycleEnd) }, at, catalog });
  return { ...q, effectiveAt: q.effectiveAt.toISOString() };
}

export interface PlanGateResult { ok: boolean; violations: PlanViolation[]; upgradeTo: PlanLevel | null; upgrade_quote: SerializedQuote | null }

/**
 * Compare a settings change with the Space's plan. Only settings the change actually altered are judged, so a
 * Space already past a limit (grandfathered) can still save unrelated settings.
 */
export function gateSettingsChange(sub: PlanSubscription | null, before: Record<string, unknown>, after: Record<string, unknown>, catalog: PlanCatalog = DEFAULT_PLAN_CATALOG): PlanGateResult {
  if (!sub) return { ok: true, violations: [], upgradeTo: null, upgrade_quote: null };
  const prev = planUsageFromConfig(before), next = planUsageFromConfig(after);
  const changed: SpacePlanUsage = {};
  for (const key of Object.keys(next) as (keyof SpacePlanUsage)[]) if (next[key] !== prev[key]) (changed as Record<string, unknown>)[key] = next[key];
  const result = evaluateSpaceUsage(sub.classId, sub.level, changed, sub.shownPlans, catalog);
  if (result.ok) return { ok: true, violations: [], upgradeTo: null, upgrade_quote: null };
  return { ok: false, violations: result.violations, upgradeTo: result.upgradeTo, upgrade_quote: result.upgradeTo ? quoteFor(sub, result.upgradeTo, new Date(), catalog) : null };
}

/**
 * Apply the gate to a settings save. Returns a 402 body when enforcement is on and the change exceeds the plan;
 * otherwise null, with `warnings` filled (and a structured `plan_gating_shadow` log) when it would have been refused.
 */
export function enforcePlanGate(env: Pick<SpacePlanEnv, "PLAN_GATING_ENFORCED">, spaceId: string, before: Record<string, unknown>, after: Record<string, unknown>, catalog: PlanCatalog = DEFAULT_PLAN_CATALOG):
  { refuse: false; warnings: PlanViolation[] } | { refuse: true; body: Record<string, unknown> } {
  const sub = readPlanSubscription(after, catalog) ?? readPlanSubscription(before, catalog);
  const gate = gateSettingsChange(sub, before, after, catalog);
  if (gate.ok) return { refuse: false, warnings: [] };
  if (env.PLAN_GATING_ENFORCED === "true") {
    return { refuse: true, body: { error_code: "plan_limit_exceeded", message: "This setting is above the Space's plan", violations: gate.violations, upgradeTo: gate.upgradeTo, upgrade_quote: gate.upgrade_quote } };
  }
  console.warn(JSON.stringify({ event: "plan_gating_shadow", space_id: spaceId, plan_class: sub?.classId, level: sub?.level, violations: gate.violations, upgradeTo: gate.upgradeTo }));
  return { refuse: false, warnings: gate.violations };
}

/** Public projection of the offers (drops Naelao/builder price split; offers are shown pre- and post-login). */
export function publicOffers(offers: PlanOffer[]): Array<Omit<PlanOffer, "naelaoMonthlyUsd" | "builderMonthlyUsd">> {
  return offers.map(({ naelaoMonthlyUsd: _n, builderMonthlyUsd: _b, ...rest }) => rest);
}

export function planClassSummary(config: TemplateBillingConfig, catalog: PlanCatalog = DEFAULT_PLAN_CATALOG): { id: string; name: string; description: string } | null {
  const cls = planClass(config.classId, catalog);
  return cls ? { id: cls.id, name: cls.name, description: cls.description } : null;
}

/** Template billing as the shell may show it: public class and priced offers, or nulls when absent or invalid. */
export function shellPlanProjection(billing: unknown, catalog: PlanCatalog = DEFAULT_PLAN_CATALOG): { plan_class: ReturnType<typeof planClassSummary>; plan_offers: ReturnType<typeof publicOffers> | null } {
  const checked = validateTemplateBilling(billing, catalog);
  if (!checked.ok) return { plan_class: null, plan_offers: null };
  return { plan_class: planClassSummary(checked.config, catalog), plan_offers: publicOffers(templatePlanOffers(checked.config, catalog)) };
}

async function loadSpace(env: SpacePlanEnv, spaceId: string, tenantId: string) {
  return env.PLATFORM_DB.prepare("SELECT config_json FROM spaces WHERE id = ? AND tenant_id = ? AND status != 'deleted'")
    .bind(spaceId, tenantId).first<{ config_json: string | null }>();
}

function describePlan(sub: PlanSubscription, catalog: PlanCatalog) {
  const plan = classPlan(sub.classId, sub.level, catalog)!;
  // A subscription's shown plans were limited to three when it was made; without a snapshot show up to three from its own plan up.
  const ids = classPlanIds(sub.classId, catalog);
  const shown = sub.shownPlans ?? ids.slice(Math.max(0, Math.min(ids.indexOf(sub.level), ids.length - 3)), Math.max(0, Math.min(ids.indexOf(sub.level), ids.length - 3)) + 3);
  const offers = templatePlanOffers({ classId: sub.classId, shownPlans: shown.filter((id) => ids.includes(id)), markupPct: sub.markupPct }, catalog);
  return {
    plan: {
      class_id: sub.classId, class_name: planClass(sub.classId, catalog)!.name, level: sub.level, name: plan.name, status: sub.status, markup_pct: sub.markupPct,
      cycle_start: sub.cycleStart, cycle_end: sub.cycleEnd, pending_downgrade_to: sub.pendingDowngradeTo ?? null,
      retail_monthly_usd: retailMonthlyUsd(plan, sub.markupPct), included_credits: plan.includedCredits, window_credits: windowCredits(plan),
      capacity: plan.capacity, max_effort: plan.maxEffort,
    },
    offers: publicOffers(offers),
  };
}

export function registerSpacePlanRoutes<T extends SpacePlanEnv>(app: Hono<{ Bindings: T }>): void {
  const path = "/spaces/:spaceId/plan";
  app.use(`${path}/*`, requireInternalHmac((c) => (c as unknown as { env: T }).env.PLATFORM_SECRET));
  app.use(path, requireSpaceMembership({ GET: "member" }));
  app.use(`${path}/quote`, requireSpaceMembership({ POST: "admin" }));
  app.use(`${path}/change`, requireSpaceMembership({ POST: "admin" }));
  app.use(`${path}/alerts`, requireSpaceMembership({ PUT: "admin" }));

  app.get(path, async (c) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
    const spaceId = c.req.param("spaceId");
    const row = await loadSpace(c.env, spaceId, tenantId);
    if (!row) return c.json({ error_code: "not_found", message: "Space not found" }, 404);
    const config = parseConfig(row.config_json);
    const catalog = await loadPlanCatalog(c.env);
    const sub = readPlanSubscription(config, catalog);
    if (!sub) return c.json({ plan: null, offers: [], usage: null, gating: "none", alert_thresholds: usageAlertThresholds(config) });
    const members = await c.env.PLATFORM_DB.prepare("SELECT COUNT(*) AS n FROM space_members WHERE space_id = ? AND tenant_id = ? AND suspended_at IS NULL")
      .bind(spaceId, tenantId).first<{ n: number }>();
    const described = describePlan(sub, catalog);
    const seats = members?.n ?? 0;
    return c.json({
      ...described,
      alert_thresholds: usageAlertThresholds(config),
      usage: { seats: { used: seats, allowed: described.plan.capacity.seats } },
      settings_evaluation: evaluateSpaceUsage(sub.classId, sub.level, planUsageFromConfig(config), sub.shownPlans, catalog),
      gating: c.env.PLAN_GATING_ENFORCED === "true" ? "enforced" : "shadow",
    });
  });

  const readTarget = async (c: { req: { json: () => Promise<unknown> } }, sub: PlanSubscription, catalog: PlanCatalog): Promise<PlanLevel | null> => {
    const body = obj(await c.req.json().catch(() => ({})));
    const to = body.to as PlanLevel;
    if (typeof to !== "string" || !classPlanIds(sub.classId, catalog).includes(to)) return null;
    if (sub.shownPlans && !sub.shownPlans.includes(to)) return null;
    return to;
  };

  app.put(`${path}/alerts`, async (c) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
    // Product users were checked against the Space above; a team sign-in must be an owner or admin of the team.
    if (!["owner", "admin", "product_end_user"].includes(c.req.header("x-naelao-role") ?? "")) return c.json({ error_code: "forbidden", message: "Only an owner or admin can change the alerts" }, 403);
    const spaceId = c.req.param("spaceId");
    const row = await loadSpace(c.env, spaceId, tenantId);
    if (!row) return c.json({ error_code: "not_found", message: "Space not found" }, 404);
    const input = obj(await c.req.json().catch(() => ({}))).thresholds;
    if (!Array.isArray(input) || input.some((value) => !ALERT_THRESHOLDS.includes(value as number))) return c.json({ error_code: "bad_request", message: "thresholds must be a list from 50, 80 and 100" }, 400);
    const config = parseConfig(row.config_json);
    const updated = { ...config, productConfig: { ...obj(config.productConfig), usageAlerts: { thresholds: input } } };
    await c.env.PLATFORM_DB.prepare("UPDATE spaces SET config_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
      .bind(JSON.stringify(updated), new Date().toISOString(), spaceId, tenantId).run();
    return c.json({ alert_thresholds: usageAlertThresholds(updated) });
  });

  app.post(`${path}/quote`, async (c) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
    const row = await loadSpace(c.env, c.req.param("spaceId"), tenantId);
    if (!row) return c.json({ error_code: "not_found", message: "Space not found" }, 404);
    const catalog = await loadPlanCatalog(c.env);
    const sub = readPlanSubscription(parseConfig(row.config_json), catalog);
    if (!sub) return c.json({ error_code: "no_plan", message: "This Space has no plan" }, 404);
    const to = await readTarget(c, sub, catalog);
    if (!to) return c.json({ error_code: "bad_request", message: "to must be one of the plans offered to this Space" }, 400);
    return c.json({ from: sub.level, to, quote: quoteFor(sub, to, new Date(), catalog) });
  });

  app.post(`${path}/change`, async (c) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
    const spaceId = c.req.param("spaceId");
    const row = await loadSpace(c.env, spaceId, tenantId);
    if (!row) return c.json({ error_code: "not_found", message: "Space not found" }, 404);
    const config = parseConfig(row.config_json);
    const catalog = await loadPlanCatalog(c.env);
    const sub = readPlanSubscription(config, catalog);
    if (!sub) return c.json({ error_code: "no_plan", message: "This Space has no plan" }, 404);
    const to = await readTarget(c, sub, catalog);
    if (!to) return c.json({ error_code: "bad_request", message: "to must be one of the plans offered to this Space" }, 400);
    const quote = quoteFor(sub, to, new Date(), catalog);
    // A paid upgrade only ever follows a payment. No Space-plan checkout exists yet, so the flag cannot allow one.
    if (c.env.PLAN_CHANGE_SELF_SERVE_ENABLED !== "true" || (quote.kind === "upgrade" && quote.nextRenewalUsd > 0)) {
      return c.json({ error_code: "plan_change_requires_checkout", message: "Plan changes go through checkout", from: sub.level, to, quote }, 409);
    }
    if (quote.kind === "none") return c.json({ from: sub.level, to, quote, applied: false, plan: sub });
    if (quote.kind === "downgrade") {
      const fit = evaluateSpaceUsage(sub.classId, to, planUsageFromConfig(config), undefined, catalog);
      if (!fit.ok) return c.json({ error_code: "plan_downgrade_blocked", message: "Current settings exceed the lower plan", violations: fit.violations, quote }, 409);
    }
    const { pendingDowngradeTo: _cleared, ...rest } = sub;
    const next: PlanSubscription = quote.kind === "upgrade" ? { ...rest, level: to } : { ...sub, pendingDowngradeTo: to };
    const pc = obj(config.productConfig);
    const updated = { ...config, productConfig: { ...pc, planSubscription: next } };
    await c.env.PLATFORM_DB.batch([
      c.env.PLATFORM_DB.prepare("UPDATE spaces SET config_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
        .bind(JSON.stringify(updated), new Date().toISOString(), spaceId, tenantId),
      planChangeAuditStatement(c.env.PLATFORM_DB, { tenantId, spaceId, actorId: c.req.header("x-naelao-user-id") ?? "builder", from: sub.level, to }),
    ]);
    return c.json({ from: sub.level, to, quote, applied: quote.kind === "upgrade", scheduled: quote.kind === "downgrade", plan: next });
  });
}

const COMPUTER_PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;

/**
 * Shape check for productConfig.computer before it is saved. The plan gate checks it against the plan; this
 * checks what the plan cannot: values are well formed and the chosen computer is big enough for the number of
 * bots allowed on it at once. Returns an error message, or null when the setting is fine.
 */
export function computerSettingsError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "computer must be an object";
  const computer = value as Record<string, unknown>;
  const unknown = Object.keys(computer).filter((key) => !["profile", "accounts", "dedicatedProjects"].includes(key));
  if (unknown.length) return `Unsupported computer settings: ${unknown.join(", ")}`;
  const profile = computer.profile ?? "standard-1";
  if (typeof profile !== "string" || !(SANDBOX_PROFILE_ORDER as readonly string[]).includes(profile)) return `computer.profile must be one of ${SANDBOX_PROFILE_ORDER.join(", ")}`;
  if (computer.accounts !== undefined) {
    if (typeof computer.accounts !== "number" || !Number.isInteger(computer.accounts) || computer.accounts < 1 || computer.accounts > 64) return "computer.accounts must be a whole number from 1 to 64";
    const fits = ACCOUNTS_PER_PROFILE[profile as SandboxProfile];
    if (computer.accounts > fits) return `A ${profile} computer can run ${fits} bot${fits === 1 ? "" : "s"} at once; choose a bigger computer or fewer bots`;
  }
  if (computer.dedicatedProjects !== undefined) {
    if (!Array.isArray(computer.dedicatedProjects) || computer.dedicatedProjects.length > 500
      || computer.dedicatedProjects.some((id) => typeof id !== "string" || !COMPUTER_PROJECT_ID.test(id))) return "computer.dedicatedProjects must be a list of project ids";
  }
  return null;
}
