import { t } from "./i18n/translator";

/** Convert transport/provider failures into messages a person can act on. */
function baseUserFacingErrorMessage(raw: unknown, errorCode?: string, fallback = t("err.fallback")): string {
  const message = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  const value = `${errorCode ?? ""} ${message}`.toLowerCase();

  if (value.includes("destructive_mutation_denied") || value.includes("egress_dlp_blocked")) return message;
  // The agent could not verify the shared group workspace before dispatch (no model call was made).
  if (value.includes("group_authority_unavailable")) {
    return t("err.groupWorkspace");
  }
  if (value.includes("own_key_plan_required")) return t("err.ownKeyPlan");
  if (value.includes("own_openrouter_key_missing")) return t("err.ownKeyMissing");
  if (value.includes("own_openrouter_key_rejected")) return t("err.ownKeyRejected");
  if (value.includes("own_openrouter_key_out_of_credit")) return t("err.ownKeyCredit");
  // OpenRouter payer refusals (the plan's models run on Naelao's key; others and the BYOK setting need the Space's own).
  if (value.includes("byok_toggle_requires_key") || (value.includes("use my own openrouter key") && value.includes("no openrouter key"))) {
    return t("err.byokNoKey");
  }
  if (value.includes("byok_key_required") || value.includes("outside your plan's included models") || value.includes("no active key configured for this provider")) {
    return t("err.byokRequired");
  }
  if (value.includes("platform_key_unavailable")) {
    return t("err.platformKey");
  }
  // A session token the API could not verify (never show the raw JWT parser text).
  if (value.includes("malformed jwt") || value.includes("invalid jwt") || value.includes("jwt expired") || value.includes("invalid_token")) {
    return t("err.session");
  }
  if (errorCode === "owner_or_admin_required" || errorCode === "space_admin_required" || errorCode === "owner_authorization_required") {
    return t("err.ownerOnly");
  }
  if (value.includes("no active key") || value.includes("missing or invalid authorization") || value.includes("no credentials configured") || value.includes("unauthorized") || value.includes("401")) {
    return t("err.notAuthorized");
  }
  if (value.includes("agent_not_provisioned") || value.includes("not provisioned")) {
    return t("err.agentProvisioning");
  }
  if (value.includes("space_provisioning") || value.includes("space is provisioning") || value.includes("provisioning")) {
    return t("err.spaceProvisioning");
  }
  if (value.includes("invalid_argument") || value.includes("request contains an invalid argument") || value.includes("reasoner gateway error 400") || value.includes("bad request")) {
    return t("err.badModelRequest");
  }
  if (value.includes("rate limit") || value.includes("rate_limit") || value.includes("429")) {
    return t("err.busy");
  }
  // A server or network failure is blamed only on what the error itself names.
  if (value.includes("network error") || value.includes("timed out") || /\b50[0234]\b/.test(value)) {
    if (/composio|pipedream|mcp[- ]hub|mcp server|connector|connected app/.test(value)) return t("err.app");
    if (/reasoner|\bllm\b|\bmodel\b|openrouter|inference|gateway network error/.test(value)) return t("err.unavailable");
    return t("err.server");
  }
  if (value.includes("approval_expired")) {
    return t("err.approvalExpired");
  }
  if (value.includes("run not found") || value.includes("run_not_found")) {
    return t("err.runGone");
  }
  if (value.includes("browser_observation_stale")) {
    return t("err.pageChanged");
  }
  if (value.includes("captcha") || value.includes("human verification") || value.includes("automation blocked")) {
    return t("err.captcha");
  }
  if (value.includes("workflow_effect_reconciliation_required") || value.includes("workflow_effect_indeterminate")) {
    return t("err.effectUnknown");
  }
  if (value.includes("workflow_grant_revoked") || value.includes("workflow_installation_revoked") || value.includes("workflow_installation_scope_mismatch")) {
    return t("err.accessChanged");
  }
  if (value.includes("workflow_retry_not_allowed")) {
    return t("err.retryNotAllowed");
  }
  if (value.includes("workflow_compile_error") || value.includes("workflow_script_not_found")) {
    return t("err.compile");
  }
  if (value.includes("workflow_provider_errored") || value.includes("workflow_provider_unavailable")) {
    return t("err.runtimeStopped");
  }
  if (value.includes("context") && (value.includes("overflow") || value.includes("too large") || value.includes("token"))) {
    return t("err.tooLarge");
  }
  if (value.includes("step_exhaustion") || value.includes("ran out of steps")) {
    return t("err.steps");
  }
  if (value.includes("no llm credentials") || value.includes("credential vault not bound")) {
    // Plan models no longer need a provider key, so do not tell people to add one for them.
    return t("err.noConnection");
  }

  // Keep already useful application messages, but never surface a structured provider payload.
  if (message && !/[{\[]\s*["']?(?:error|success|code|message)["']?\s*:/.test(message)) return message;
  return fallback;
}

const REF_SUFFIX = /\s*\(Ref: ([A-Za-z0-9._:-]{1,128})\)$/;

/** Split a message produced by `userFacingErrorMessage` into display text and its correlation id. */
export function splitErrorRef(message: string): { text: string; ref?: string } {
  const match = REF_SUFFIX.exec(message);
  return match ? { text: message.slice(0, match.index), ref: match[1]! } : { text: message };
}

/** Same as before, plus a trailing "(Ref: <request id>)" when the failure carried a correlation id. */
export function userFacingErrorMessage(raw: unknown, errorCode?: string, fallback?: string): string {
  const message = baseUserFacingErrorMessage(raw, errorCode, fallback);
  const requestId = raw && typeof raw === "object" ? (raw as { requestId?: unknown }).requestId : undefined;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(requestId)) return message;
  // Security-boundary codes are matched by exact value to pick a dedicated card; keep them intact.
  if (message === "destructive_mutation_denied" || message === "egress_dlp_blocked" || REF_SUFFIX.test(message)) return message;
  return `${message} (Ref: ${requestId})`;
}
