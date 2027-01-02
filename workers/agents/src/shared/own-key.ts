/**
 * Part 34: a Space with "Use my own OpenRouter key" on runs its bots' chat models on that key only.
 * When the key is missing, refused or used up, the run says so and never moves to Naelao's key.
 */
import { isPlatformPaidModel, normalizeCatalogPlan, planAllowsPlatformExtraModels } from "@naelao/billing-core";

/** Space setting "Use my own OpenRouter key (BYOK)", stored in `productConfig.modelConfig`. */
export function spaceUsesOwnOpenRouterKey(configJson: string | null | undefined): boolean {
  try {
    return (JSON.parse(configJson || "{}") as { productConfig?: { modelConfig?: { useOwnOpenRouterKey?: unknown } } })
      .productConfig?.modelConfig?.useOwnOpenRouterKey === true;
  } catch { return false; }
}

/** Reads the setting. A failed read throws: guessing "off" would spend Naelao's key. */
export async function spaceRequiresOwnKey(db: D1Database | undefined, tenantId: string, spaceId: string): Promise<boolean> {
  if (!db?.prepare) return false;
  const row = await db.prepare("SELECT config_json FROM spaces WHERE id = ? AND tenant_id = ?").bind(spaceId, tenantId).first<{ config_json: string | null }>();
  return spaceUsesOwnOpenRouterKey(row?.config_json);
}

/** Own keys are for Growth and Business (owner, 2027-01-01). Removing a key is always possible. */
export async function ownKeyAllowed(db: D1Database | undefined, tenantId: string): Promise<boolean> {
  if (!db?.prepare) return true;
  const row = await db.prepare("SELECT plan_tier FROM orgs WHERE id = ?").bind(tenantId).first<{ plan_tier: string | null }>();
  return normalizeCatalogPlan(row?.plan_tier) !== "free";
}

/** Who a run is metered as. A run with no payer evidence and no Space key runs on Naelao's key, so it
 *  is metered as Naelao's and never recorded as the Space's own. */
export function meteredRoute<T extends { payer: "platform" | "byok" }>(admitted: T | null,
  override: { openRouterApiKey?: string; ownKeyOnly?: boolean }, platformKeyConfigured: boolean): T | { payer: "platform"; platformEvidence?: undefined } | null {
  return admitted?.payer === "byok" && !override.openRouterApiKey && !override.ownKeyOnly && platformKeyConfigured
    ? { payer: "platform" } : admitted;
}

/** For a run on Naelao's key that carries no admission evidence: true when the plan cannot run this
 *  model there at all. Paid plans may also run unlisted models within their price ceiling, which only
 *  admission can price, so they are not refused here. */
export async function modelOutsidePlan(db: D1Database | undefined, tenantId: string, model: string): Promise<boolean> {
  if (!db?.prepare) return false;
  const row = await db.prepare("SELECT plan_tier FROM orgs WHERE id = ?").bind(tenantId).first<{ plan_tier: string | null }>();
  return !isPlatformPaidModel(row?.plan_tier, model) && !planAllowsPlatformExtraModels(row?.plan_tier);
}

export const OWN_KEY_FAILURES = {
  own_key_plan_required: "Your own OpenRouter key needs the Growth or Business plan. Upgrade, choose one of your plan's models, or turn \"Use my own OpenRouter key\" off in Settings.",
  own_openrouter_key_missing: "This Space uses its own OpenRouter key, and no key could be read. An owner or admin needs to add it again in Settings.",
  own_openrouter_key_rejected: "OpenRouter refused this Space's own key. An owner or admin needs to check it in Settings.",
  own_openrouter_key_out_of_credit: "This Space's own OpenRouter key is out of credit or over its limit. An owner or admin needs to add credit or change the key.",
} as const;

export type OwnKeyFailure = keyof typeof OWN_KEY_FAILURES;

/** Which of the above a provider reply means, or null when it is not about the key. */
export function ownKeyFailure(status: number, detail: string): OwnKeyFailure | null {
  if (status === 402 || (status === 403 && /limit|credit|fund|payment/i.test(detail))) return "own_openrouter_key_out_of_credit";
  return status === 401 ? "own_openrouter_key_rejected" : null;
}
