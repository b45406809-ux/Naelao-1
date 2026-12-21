/** Convert transport/provider failures into messages a person can act on. */
function baseUserFacingErrorMessage(raw: unknown, errorCode?: string, fallback = "The assistant couldn't complete that request. Please try again."): string {
  const message = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  const value = `${errorCode ?? ""} ${message}`.toLowerCase();

  if (value.includes("destructive_mutation_denied") || value.includes("egress_dlp_blocked")) return message;
  // The agent could not verify the shared group workspace before dispatch (no model call was made).
  if (value.includes("group_authority_unavailable")) {
    return "This group chat's shared workspace could not be verified, so the run did not start. Try again; if it keeps happening, reopen the chat.";
  }
  // OpenRouter payer refusals (the plan's models run on Naelao's key; others and the BYOK setting need the Space's own).
  if (value.includes("byok_toggle_requires_key") || (value.includes("use my own openrouter key") && value.includes("no openrouter key"))) {
    return "\"Use my own OpenRouter key\" is on, but this Space has no OpenRouter key yet. Add a key in Space settings, or turn that setting off to use the plan's included models.";
  }
  if (value.includes("byok_key_required") || value.includes("outside your plan's included models") || value.includes("no active key configured for this provider")) {
    return "This model needs your own OpenRouter key. Add one in Space settings, or choose one of the models included in your plan (they run without a key).";
  }
  if (value.includes("platform_key_unavailable")) {
    return "The included model connection is temporarily unavailable. Try again shortly, or add your own OpenRouter key in Space settings.";
  }
  // A session token the API could not verify (never show the raw JWT parser text).
  if (value.includes("malformed jwt") || value.includes("invalid jwt") || value.includes("jwt expired") || value.includes("invalid_token")) {
    return "Your session could not be verified. Sign in again to continue.";
  }
  if (errorCode === "owner_or_admin_required" || errorCode === "space_admin_required" || errorCode === "owner_authorization_required") {
    return "Only the Space owner or an admin can manage this.";
  }
  if (value.includes("no active key") || value.includes("missing or invalid authorization") || value.includes("no credentials configured") || value.includes("unauthorized") || value.includes("401")) {
    return "This model connection is not authorized. Add or select the provider key in Space settings, and check the Cloudflare Gateway token if your space uses one.";
  }
  if (value.includes("agent_not_provisioned") || value.includes("not provisioned")) {
    return "This agent is still being set up in the space. Try again after provisioning finishes.";
  }
  if (value.includes("space_provisioning") || value.includes("space is provisioning") || value.includes("provisioning")) {
    return "This space is still being set up. Try again when provisioning finishes.";
  }
  if (value.includes("invalid_argument") || value.includes("request contains an invalid argument") || value.includes("reasoner gateway error 400") || value.includes("bad request")) {
    return "The selected model rejected this request. Try again, or choose another model from the model menu.";
  }
  if (value.includes("rate limit") || value.includes("rate_limit") || value.includes("429")) {
    return "The model is busy right now. Please try again in a moment.";
  }
  if (value.includes("gateway network error") || value.includes("network error") || value.includes("timed out") || value.includes("503") || value.includes("502") || value.includes("500")) {
    return "The model service is temporarily unavailable. Please try again in a moment.";
  }
  if (value.includes("approval_expired")) {
    return "This approval expired before the paused work could resume, so nothing was run. Ask again if it is still needed.";
  }
  if (value.includes("run not found") || value.includes("run_not_found")) {
    return "That run is no longer available. Please send the request again.";
  }
  if (value.includes("browser_observation_stale")) {
    return "The page changed while the assistant was working. It will inspect the current page and continue from the latest state; if sign-in or verification is needed, finish that step in the open browser and resume the task.";
  }
  if (value.includes("captcha") || value.includes("human verification") || value.includes("automation blocked")) {
    return "The site requires a human verification step. Continue in the same browser session, then resume the task; the assistant will keep its completed work and continue from there.";
  }
  if (value.includes("workflow_effect_reconciliation_required") || value.includes("workflow_effect_indeterminate")) {
    return "A workflow step may have completed before it stopped. Review that step's result before retrying so an external action is not repeated.";
  }
  if (value.includes("workflow_grant_revoked") || value.includes("workflow_installation_revoked") || value.includes("workflow_installation_scope_mismatch")) {
    return "This workflow's access changed while it was running. Review the project membership and extension installation, then start a new run if access is still intended.";
  }
  if (value.includes("workflow_retry_not_allowed")) {
    return "This workflow cannot be retried because it expired or reached its retry limit. Review its completed steps before starting a new run.";
  }
  if (value.includes("workflow_compile_error") || value.includes("workflow_script_not_found")) {
    return "The custom workflow could not be loaded or compiled. Check the workflow script and fix it before running it again.";
  }
  if (value.includes("workflow_provider_errored") || value.includes("workflow_provider_unavailable")) {
    return "The workflow runtime stopped unexpectedly. Check its run status and completed steps before retrying.";
  }
  if (value.includes("context") && (value.includes("overflow") || value.includes("too large") || value.includes("token"))) {
    return "This conversation is too large for the selected model. Start a new thread or ask a shorter question.";
  }
  if (value.includes("step_exhaustion") || value.includes("ran out of steps")) {
    return "The assistant ran out of steps before finishing. Try breaking the request into smaller parts.";
  }
  if (value.includes("no llm credentials") || value.includes("credential vault not bound")) {
    // Plan models no longer need a provider key, so do not tell people to add one for them.
    return "This space's model connection isn't available right now. Choose one of the plan's included models from the model menu (no key needed), or add your own OpenRouter key in Space settings.";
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
