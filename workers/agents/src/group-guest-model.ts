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
