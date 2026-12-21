import { resolvePayer, type PayerResolution } from "./payer-resolution.js";

/** D10.8.10 / D10.M5.2 / D04.M4.1: chat-context payer, guest model and fallback choice, and the
 * price/balance reply. Pure: the caller supplies verified identities, prices and headroom. */
export interface ChatPayerInput {
  /** `owner`: the bot owner's own chat. `guest`: a caller in a group thread (or a guest bot run). */
  chat: "owner" | "guest";
  requestedModel: string;
  /** Verified bot owner (owner chat). Never inferred from the caller. */
  botOwnerId?: string;
  /** Verified caller identity (the person whose message triggered the run). */
  callerId: string;
  /** Owner-configured guest model and optional cheaper fallback (D10.M5.2). */
  guestModel?: string;
  guestFallbackModel?: string;
  /** Estimated credits for one call on a model; `undefined` means the model is unpriced. */
  estimateCredits: (model: string) => number | undefined;
  /** Credits the caller can still spend (their own balance or headroom). */
  callerHeadroomCredits: number;
  groupPool?: { groupId: string; payerId: string; active: boolean; remainingCredits: number; callerRemainingCredits: number };
}

export type ChatPayerDecision =
  | { outcome: "run"; model: string; fallback_used: boolean; notice?: string; payer: PayerResolution }
  | { outcome: "price_balance_reply"; estimate_credits: number; balance_credits: number; message: string }
  | { outcome: "unpriced_refused"; message: string };

export const FALLBACK_NOTICE = "Ran on the host's fallback model because your balance cannot cover the guest model.";

// exactOptionalPropertyTypes: absent optional identities are omitted, never passed as undefined.
const ownerField = (input: ChatPayerInput) => (input.botOwnerId === undefined ? {} : { botOwnerId: input.botOwnerId });
const poolField = (input: ChatPayerInput) => (input.groupPool === undefined ? {} : { groupPool: input.groupPool });

function groupPayer(input: ChatPayerInput, model: string, estimate: number): PayerResolution {
  return resolvePayer({ kind: "group", model, callerId: input.callerId, estimatedCredits: estimate, ...ownerField(input), ...poolField(input) });
}

function priceBalanceReply(estimate: number, balance: number): ChatPayerDecision {
  return {
    outcome: "price_balance_reply",
    estimate_credits: estimate,
    balance_credits: balance,
    message: `Running this costs about ${estimate} credits; your balance is ${balance}. Top up or ask the host to sponsor.`,
  };
}

/** Resolve who pays and which model runs for one chat call. Throws (fail closed) when a required
 * identity is absent, exactly as `resolvePayer` does. */
export function resolveChatPayer(input: ChatPayerInput): ChatPayerDecision {
  if (input.chat === "owner") {
    const payer = resolvePayer({ kind: "owner_chat", model: input.requestedModel, callerId: input.callerId, ...ownerField(input) });
    return { outcome: "run", model: input.requestedModel, fallback_used: false, payer };
  }

  const primary = input.guestModel ?? input.requestedModel;
  const primaryEstimate = input.estimateCredits(primary);
  if (primaryEstimate === undefined) {
    return { outcome: "unpriced_refused", message: "This model's price could not be checked, so the run was not started." };
  }
  const primaryPayer = groupPayer(input, primary, primaryEstimate);
  // A funded host pool already covers the estimate inside resolvePayer; no caller headroom check.
  if (primaryPayer.payer_kind === "group_pool" || primaryEstimate <= input.callerHeadroomCredits) {
    return { outcome: "run", model: primary, fallback_used: false, payer: primaryPayer };
  }

  const fallback = input.guestFallbackModel;
  if (fallback && fallback !== primary) {
    const fallbackEstimate = input.estimateCredits(fallback);
    if (fallbackEstimate !== undefined && fallbackEstimate <= input.callerHeadroomCredits) {
      const payer = groupPayer(input, fallback, fallbackEstimate);
      return { outcome: "run", model: fallback, fallback_used: true, notice: FALLBACK_NOTICE, payer };
    }
  }
  return priceBalanceReply(primaryEstimate, input.callerHeadroomCredits);
}
