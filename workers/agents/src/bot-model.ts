// 11.G9: the model a bot's owner chose, read by every run of that bot (written by the Spaces worker).
import { evaluatePlanModelAccess, normalizeCatalogPlan, planModelCatalog, planOpensAnyModel } from "@naelao/billing-core";

/** Undefined means "use the Space default": no choice, a model the plan has since dropped, or a failed read. */
export async function readBotModel(db: D1Database, tenantId: string, spaceId: string, projectId: string | null | undefined, creditLimitsOn = false): Promise<string | undefined> {
  if (!projectId) return undefined;
  try {
    const row = await db.prepare(`SELECT b.model, o.plan_tier FROM bot_models b JOIN orgs o ON o.id = b.tenant_id
      WHERE b.tenant_id = ? AND b.space_id = ? AND b.project_id = ?`).bind(tenantId, spaceId, projectId).first<{ model: string; plan_tier: string | null }>();
    return row && (planModelCatalog(row.plan_tier ?? "free").some((one) => one.model === row.model)
      || (row.model.startsWith("openrouter/") && planOpensAnyModel(row.plan_tier, creditLimitsOn))) ? row.model : undefined;
  } catch {
    return undefined;
  }
}

/** A saved Space model the Free plan no longer includes (after moving down) gives way to the default. Paid plans and a
 *  plan that could not be read keep the choice; the run's own plan check still applies. */
export function freePlanSavedModel(model: string, plan: string | null | undefined, fallback: string): string {
  return plan !== undefined && normalizeCatalogPlan(plan) === "free" && model.startsWith("openrouter/")
    && !evaluatePlanModelAccess("free", model, null).allowed ? fallback : model;
}

/** A member's one-off model never replaces the bot's own. A group guest's choice and builder evals still do. */
export function explicitRunModel(input: { requested: string | undefined; botModel: string | undefined; productUser: boolean; guest: boolean }): string | undefined {
  return input.botModel && input.productUser && !input.guest ? undefined : input.requested;
}
