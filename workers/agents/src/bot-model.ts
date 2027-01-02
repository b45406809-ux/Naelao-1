// 11.G9: the model a bot's owner chose, read by every run of that bot (written by the Spaces worker).
import { payerTier } from "@naelao/entitlements";
import { planModelCatalog, planOpensAnyModel } from "@naelao/billing-core";

/** Undefined means "use the Space default": no choice, a model the plan has since dropped, or a failed read. */
export async function readBotModel(db: D1Database, tenantId: string, spaceId: string, projectId: string | null | undefined, creditLimitsOn = false): Promise<string | undefined> {
  if (!projectId) return undefined;
  try {
    const row = await db.prepare("SELECT model FROM bot_models WHERE tenant_id = ? AND space_id = ? AND project_id = ?")
      .bind(tenantId, spaceId, projectId).first<{ model: string }>();
    if (!row) return undefined;
    const plan = await payerTier(db, tenantId, { spaceId });
    return planModelCatalog(plan).some((one) => one.model === row.model)
      || (row.model.startsWith("openrouter/") && planOpensAnyModel(plan, creditLimitsOn)) ? row.model : undefined;
  } catch {
    return undefined;
  }
}

/** A member's one-off model never replaces the bot's own. A group guest's choice and builder evals still do. */
export function explicitRunModel(input: { requested: string | undefined; botModel: string | undefined; productUser: boolean; guest: boolean }): string | undefined {
  return input.botModel && input.productUser && !input.guest ? undefined : input.requested;
}
