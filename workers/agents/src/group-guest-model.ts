import { isCheaperCompatiblePlannerFallback, type OpenRouterModelCandidate } from "./shared/openrouter-model-catalog.js";

/** Guest model ids are owner configuration, not authorization. Each selected id still passes the
 * normal caller-plan, Space-policy, live catalog and price checks before inference. */
export function isGuestOpenRouterModelId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 &&
    /^openrouter\/[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/-]*$/i.test(value);
}

/** A target bot owner's configured guest model takes precedence over the invoking caller's
 * request. Unconfigured bots preserve the existing caller/default selection behavior. */
export function selectGroupGuestModel(requestedModel: unknown, ownerGuestModel?: string): string | undefined {
  if (ownerGuestModel) return ownerGuestModel;
  return typeof requestedModel === "string" && requestedModel.trim() ? requestedModel : undefined;
}
/** Retry an affordability denial on a validated, cheaper owner fallback; never mask provider errors. */
export function mayRetryGroupGuestFallback(
  denial: boolean | string,
  primary: OpenRouterModelCandidate | undefined,
  fallback: { model: string; evidence: OpenRouterModelCandidate } | undefined,
): fallback is { model: string; evidence: OpenRouterModelCandidate } {
  if ((denial !== "project_spend_cap_reached" && denial !== "plan_token_quota_reached")
    || !fallback || fallback.model !== fallback.evidence.model) return false;
  return isCheaperCompatiblePlannerFallback(primary, fallback.evidence);
}
