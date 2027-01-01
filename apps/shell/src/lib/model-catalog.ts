// Plan model catalog for the shell: the caller's plan, its ten curated OpenRouter models (with a
// build-time price snapshot) and the cached public OpenRouter catalog for "Show more models".
// Served by GET /v1/models/catalog (router -> agents). The server is the authority on plan access;
// evaluatePlanModelAccess here only decides what to show and which upgrade hint to give.
import { t as st } from "@/lib/i18n/screens/words";
import * as React from "react";
import { evaluatePlanModelAccess, normalizeCatalogPlan, PLAN_EXTRA_MODEL_BLEND_CAP_USD_PER_1M, type PlanCatalogModel, type PlanModelAccess } from "@naelao/billing-core";
import { apiFetch, type SessionCredentials } from "@/lib/api";

export interface PublicCatalogModel {
  model: string;
  id: string;
  name: string;
  contextLength: number | null;
  inUsdPer1M: number | null;
  outUsdPer1M: number | null;
  tools: boolean;
  inputModalities: string[];
  createdAt: number | null;
}

export interface ModelCatalogResponse {
  plan_tier: string;
  default_model: string;
  plan_models: PlanCatalogModel[];
  plan_snapshot_date: string;
  extra_model_blend_cap_usd_per_1m: number | null;
  catalog_available: boolean;
  catalog_observed_at: string | null;
  catalog_stale: boolean;
  /** AI use is limited by the plan's money here, so paid plans may pick any model. */
  credit_limits_on?: boolean;
  models: PublicCatalogModel[];
  /** Models no longer offered because no host keeps nothing. */
  unavailable_models?: string[];
}

/** Product end-user sessions are only accepted on Space-scoped routes, so pass the Space (or the
 *  product Space) whose organization's plan should be read; the builder path has no Space. */
export function getModelCatalog(session: SessionCredentials, spaceId?: string): Promise<ModelCatalogResponse> {
  const path = spaceId ? `/v1/spaces/${encodeURIComponent(spaceId)}/models/catalog` : "/v1/models/catalog";
  return apiFetch<ModelCatalogResponse>(path, { session });
}

/** Loads the catalog once per mount. `catalog` stays null while loading or when it is unavailable,
 *  so callers fall back to their built-in list instead of showing an empty picker. */
export function useModelCatalog(session: SessionCredentials | null | undefined, spaceId?: string): { catalog: ModelCatalogResponse | null; error: boolean } {
  const [catalog, setCatalog] = React.useState<ModelCatalogResponse | null>(null);
  const [error, setError] = React.useState(false);
  React.useEffect(() => {
    if (!session) return;
    let cancelled = false;
    getModelCatalog(session, spaceId).then((value) => { if (!cancelled) setCatalog(value); }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.endUserId, session?.sessionToken, spaceId]);
  return { catalog, error };
}

export function formatUsdPer1M(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return st("words.price.na");
  if (value === 0) return st("words.price.free");
  return value < 0.1 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`;
}

const PLAN_ORDER = ["free", "growth", "business", "enterprise"] as const;

/** The lowest plan that may use this model, or null when no plan change would help (no tools, no known price). */
export function lowestPlanFor(model: PublicCatalogModel, creditLimitsOn?: boolean): (typeof PLAN_ORDER)[number] | null {
  if (model.inUsdPer1M === null || model.outUsdPer1M === null) return null;
  return PLAN_ORDER.find((plan) => accessForCatalogModel(plan, model, creditLimitsOn).allowed) ?? null;
}

/** Case-insensitive match on name or id; tool-capable models first, then newest. */
export function searchCatalogModels(models: readonly PublicCatalogModel[], query: string, limit = 100): PublicCatalogModel[] {
  const q = query.trim().toLowerCase();
  const hits = q ? models.filter((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)) : [...models];
  return hits
    .sort((a, b) => Number(b.tools) - Number(a.tools) || (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, limit);
}

export function accessForCatalogModel(plan: string, model: PublicCatalogModel, creditLimitsOn?: boolean): PlanModelAccess {
  if (!model.tools) {
    return { allowed: false, reason: "price_unknown", upgradeTo: null, message: st("words.access.noTools") };
  }
  const access = evaluatePlanModelAccess(plan, model.model,
    model.inUsdPer1M === null || model.outUsdPer1M === null ? null : { inUsdPer1M: model.inUsdPer1M, outUsdPer1M: model.outUsdPer1M }, { creditLimitsOn });
  if (access.allowed) return access;
  // billing-core words these in English; the same three cases are worded here in the page's language.
  const key = normalizeCatalogPlan(plan);
  const message = access.reason === "plan_does_not_include_extra_models" ? st("words.access.freeTen")
    : access.reason === "price_unknown" ? st("words.access.noPrice")
      : st("words.access.aboveCap", { plan: key, cap: String(PLAN_EXTRA_MODEL_BLEND_CAP_USD_PER_1M[key]) });
  return { ...access, message };
}
