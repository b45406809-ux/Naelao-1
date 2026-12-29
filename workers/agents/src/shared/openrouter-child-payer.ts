import { isPlatformPaidModel, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel, type OpenRouterModelCandidate } from "./openrouter-model-catalog.js";

/**
 * Payer evidence for a delegated worker / sub-agent / goal-DAG child spawned from a run.
 *
 * A child dispatch used to carry no admission evidence, so the child DO treated every OpenRouter
 * model as BYOK and failed on Spaces that have no key of their own. A child of a platform-paid
 * parent inherits the platform payer: the same evidence when the model is unchanged, otherwise
 * fresh plan-catalog evidence for the child's model under the parent's admitted plan. A model
 * outside that plan (or any parent that was not platform-paid) yields undefined, so the child stays
 * on the Space's own key and never escalates to platform pay.
 */
export function inheritPlatformPayerEvidence(
  parent: OpenRouterModelCandidate | undefined,
  childModel: string,
  platformKeyConfigured: boolean,
): OpenRouterModelCandidate | undefined {
  if (!parent || parent.payer !== "platform" || !parent.payerPlan || !platformKeyConfigured) return undefined;
  if (!childModel.startsWith("openrouter/")) return undefined;
  // The same model was already admitted for the parent, listed or within the plan's price ceiling (a paid plan may
  // pick an unlisted one). The child's dispatch checks that admission again.
  if (parent.model === childModel) return parent;
  if (!isPlatformPaidModel(parent.payerPlan, childModel)) return undefined;
  return platformCandidateForModel(childModel, parent.payerPlan, platformModelPricing(childModel));
}
