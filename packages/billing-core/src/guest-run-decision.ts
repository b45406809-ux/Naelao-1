/**
 * D10.M5.2 guest run decision (pure, no I/O).
 *
 * Before a bot runs for a caller, the owner's guest model is priced against the caller's
 * available credits. Three outcomes: run on the guest model, run on the owner's fallback model
 * (with a one-line notice), or reply with the price and balance without any model call.
 *
 * Inputs are host-derived integers (credits). Message metadata is never an input.
 */

export interface GuestRunInput {
  guestModel: string;
  /** Owner-configured optional fallback. Ignored when equal to the guest model. */
  guestFallbackModel?: string | undefined;
  /** Estimated credits for one run on the guest model. */
  estimateCredits: number;
  /** Estimated credits for one run on the fallback model. Absent means no fallback is affordable. */
  fallbackEstimateCredits?: number | undefined;
  callerBalanceCredits: number;
  /** Remaining per-caller allowance. When lower than the balance, it limits what the caller can spend. */
  callerHeadroomCredits?: number | undefined;
}

export type GuestRunDecision =
  | { action: "run"; model: string }
  | { action: "run_fallback"; model: string; notice: string }
  | { action: "reply"; message: string };

const isCredits = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function decideGuestRun(input: GuestRunInput): GuestRunDecision {
  if (typeof input.guestModel !== "string" || input.guestModel.length === 0) throw new Error("guest_run_model_required");
  const { estimateCredits, callerBalanceCredits, callerHeadroomCredits, fallbackEstimateCredits } = input;
  const numbers = [estimateCredits, callerBalanceCredits, callerHeadroomCredits ?? 0, fallbackEstimateCredits ?? 0];
  if (!numbers.every(isCredits)) throw new Error("guest_run_invalid_input");
  if (callerHeadroomCredits !== undefined && !isCredits(callerHeadroomCredits)) throw new Error("guest_run_invalid_input");

  // The effective spendable amount is the lesser of balance and headroom.
  const available = callerHeadroomCredits === undefined
    ? callerBalanceCredits
    : Math.min(callerBalanceCredits, callerHeadroomCredits);
  if (available >= estimateCredits) return { action: "run", model: input.guestModel };

  const fallback = input.guestFallbackModel;
  if (fallback && fallback !== input.guestModel && fallbackEstimateCredits !== undefined && fallbackEstimateCredits <= available) {
    return {
      action: "run_fallback",
      model: fallback,
      notice: `Running on the host's fallback model; this run costs about ${fallbackEstimateCredits} credits.`,
    };
  }

  return {
    action: "reply",
    message: `Running this costs about ${estimateCredits} credits; your balance is ${available}. Top up or ask the host to sponsor.`,
  };
}
