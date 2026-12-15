import type { MachineSpec } from "./machine.js";

/**
 * `notification_delivery_attempts.outcome` (CHECK in migration 0235) as implemented in
 * index.ts (recordNotificationDeliveryAttempt / claim+finishSynchronousNotification).
 *
 * Real behaviour worth knowing (the D-021 root cause):
 *  - A synchronous `/internal/notify` claims the stable `notification_id` as
 *    `attempt_ambiguous` + failure_code `dispatch_in_progress` BEFORE provider egress.
 *  - Any later request with the same id replays the stored outcome and is NEVER re-dispatched:
 *    accepted/persisted -> 200, provider_rejected -> 502, everything else -> 409. A caller that
 *    retries the same id after `not_sent`/`attempt_ambiguous` therefore gets 409 forever.
 *  - If the worker dies between claim and finish, the row stays `dispatch_in_progress` forever.
 *  - The queue path upserts and may overwrite any non-accepted outcome; accepted/persisted are sticky.
 */
export type DeliveryOutcome = "provider_accepted" | "persisted" | "provider_rejected" | "not_sent" | "dead_lettered" | "attempt_ambiguous";
export type DeliveryEvent = "sync_finish" | "queue_attempt" | "mark_abandoned";

const NON_TERMINAL: DeliveryOutcome[] = ["provider_rejected", "not_sent", "dead_lettered", "attempt_ambiguous"];

/** Outcomes each event may produce. `to` in the transition table is one representative target. */
export const EVENT_TARGETS: Record<DeliveryEvent, readonly DeliveryOutcome[]> = {
  sync_finish: ["provider_accepted", "provider_rejected", "not_sent", "attempt_ambiguous", "persisted"],
  queue_attempt: ["provider_accepted", "provider_rejected", "not_sent", "attempt_ambiguous", "dead_lettered", "persisted"],
  mark_abandoned: ["attempt_ambiguous"],
};

export const DELIVERY_ATTEMPT_MACHINE: MachineSpec<DeliveryOutcome, DeliveryEvent> = {
  name: "notification_delivery_attempts",
  states: {
    provider_accepted: "terminal",
    persisted: "terminal",
    provider_rejected: "stable",
    not_sent: "stable",
    dead_lettered: "stable",
    attempt_ambiguous: "transient",
  },
  initial: ["attempt_ambiguous", "provider_accepted", "provider_rejected", "not_sent", "dead_lettered", "persisted"],
  transitions: [
    { event: "sync_finish", from: ["attempt_ambiguous"], to: "provider_accepted", guard: "outcome='attempt_ambiguous' AND failure_code='dispatch_in_progress'" },
    { event: "queue_attempt", from: NON_TERMINAL, to: "provider_accepted", guard: "ON CONFLICT keeps accepted/persisted" },
    { event: "mark_abandoned", from: ["attempt_ambiguous"], to: "attempt_ambiguous", guard: "dispatch_in_progress older than threshold -> dispatch_abandoned (operator signal)" },
  ],
  reconcilers: {
    attempt_ambiguous: "reconcileDeliveryAttempts (workers/notifications/src/delivery-reconciler.ts)",
  },
};
