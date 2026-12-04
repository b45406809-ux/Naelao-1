export interface BudgetDenialEstimate {
  model: string;
  estimatedInputTokens: number;
  maxOutputTokens: number;
  estimatedCredits?: number;
}

export interface BudgetDenialReply {
  action: "answer";
  text: string;
}

/** Safe text for a refusal emitted in a shared group chat. The payer's exact remaining plan
 * allowance and the bot owner's project-cap balance are private usage details. */
export function budgetDenialReply(code: string, estimate?: BudgetDenialEstimate): BudgetDenialReply {
  const price = estimate && Number.isSafeInteger(estimate.estimatedCredits) && estimate.estimatedCredits! > 0
    ? ` Estimated maximum hold: ${estimate.estimatedCredits} credits for ${estimate.model} (${estimate.estimatedInputTokens} estimated input tokens plus up to ${estimate.maxOutputTokens} output tokens).`
    : "";
  if (code === "plan_token_quota_reached") return { action: "answer", text: `I couldn't run this request because the caller's plan token allowance can't admit it.${price} Check plan usage privately or ask its administrator about the allowance. No inference was sent.` };
  if (code === "project_spend_cap_reached") return { action: "answer", text: `I couldn't run this request because the bot owner's project spend cap can't admit it.${price} Ask the bot owner to review the cap or select a cheaper guest model. No inference was sent.` };
  return { action: "answer", text: `I couldn't run this request (${code}). No inference was sent.` };
}
