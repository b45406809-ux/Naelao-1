export interface BudgetDenialEstimate {
  model: string;
  estimatedInputTokens: number;
  maxOutputTokens: number;
  estimatedCredits?: number;
}

/** Safe text for a refusal emitted in a shared group chat. The payer's exact remaining plan
 * allowance and the bot owner's project-cap balance are private usage details. */
export function denialReason(code: string, estimate?: BudgetDenialEstimate): string {
  const price = estimate && Number.isSafeInteger(estimate.estimatedCredits) && estimate.estimatedCredits! > 0
    ? ` Estimated maximum hold: ${estimate.estimatedCredits} credits for ${estimate.model} (${estimate.estimatedInputTokens} estimated input tokens plus up to ${estimate.maxOutputTokens} output tokens).`
    : "";
  if (code === "plan_token_quota_reached") return `plan_token_quota_reached: the caller's plan token allowance cannot admit this request.${price} Check plan usage privately or ask its administrator about the allowance`;
  if (code === "project_spend_cap_reached") return `project_spend_cap_reached: this bot owner's project spend cap cannot admit the request.${price} Ask the bot owner to review the cap or select a cheaper guest model`;
  return `${code}: inference refused`;
}
