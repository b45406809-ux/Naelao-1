// D10.8.6 part 2 / D09.8.11: the plan-allowance hold a scheduled run carries from the consumer into the
// AgentDO. The consumer reserves `<runId>:allowance` before dispatch (scheduled-job-consumer.ts); the DO
// adopts that exact hold for its own run and settles it with the actual tokens at run end.

export const SCHEDULED_RUN_ALLOWANCE_SUFFIX = ":allowance";

export function scheduledRunAllowanceReservationId(runId: string): string {
  return `${runId}${SCHEDULED_RUN_ALLOWANCE_SUFFIX}`;
}

/** A plan hold the AgentDO owns for one scheduled run until it settles or releases it. */
export interface ScheduledRunAllowanceHold {
  runId: string;
  tenantId: string;
  reservationId: string;
  /** Set once the run has settled (or released) the hold; an unsettled exit releases it. */
  settled: boolean;
}

/** Adopt the consumer's hold only when this is a system scheduled wake for the same run. A person-metered
 * caller keeps its own per-call plan reservations and never adopts a scheduled hold. Anything malformed
 * or for another run is ignored, so the request runs without a hold rather than settling someone else's. */
export function scheduledRunAllowanceHoldFromRequest(input: {
  runId?: unknown; allowanceReservationId?: unknown; trigger?: unknown; serviceIdentityId?: unknown;
  planMetered: boolean; tenantId: string;
}): ScheduledRunAllowanceHold | undefined {
  if (input.planMetered) return undefined;
  if (typeof input.runId !== "string" || input.runId.length < 1) return undefined;
  // A blackboard wake is system work too; it has no job identity, so its run id marks it.
  if (!(input.trigger === "scheduled_job" && typeof input.serviceIdentityId === "string")
    && !(input.trigger === "blackboard_wake" && input.runId.startsWith("blackboard-"))) return undefined;
  if (input.allowanceReservationId !== scheduledRunAllowanceReservationId(input.runId)) return undefined;
  return { runId: input.runId, tenantId: input.tenantId, reservationId: input.allowanceReservationId, settled: false };
}

/** What the run does with its hold at the end: charge the actual tokens to the plan, or release the hold
 * when no platform-paid model call happened (no call at all, or the owner's own key paid for it). */
export function scheduledRunAllowanceSettlement(input: { tokensUsed: number; openRouterPayer?: "platform" | "byok" | undefined }): "settle" | "release" {
  if (input.openRouterPayer === "byok") return "release";
  return input.tokensUsed > 0 ? "settle" : "release";
}
