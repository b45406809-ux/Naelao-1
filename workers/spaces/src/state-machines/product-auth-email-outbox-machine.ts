import type { MachineSpec } from "./machine.js";

export type AuthEmailOutboxStatus = "pending" | "sending" | "accepted" | "failed" | "cancelled";
export type AuthEmailOutboxEvent =
  | "claim"
  | "claim_expired_lease"
  | "provider_accepted"
  | "retryable_failure"
  | "terminal_failure"
  | "token_inactive"
  | "reconcile_terminalize";

/**
 * `product_auth_email_outbox.status` (CHECK in migration 0227), as implemented in
 * product-auth-email-outbox.ts. `pending`/`sending` are transient and are swept by
 * reconcileProductAuthEmailOutbox when the dispatcher can no longer move them (409 replay,
 * attempts exhausted with an expired lease, or older than the token lifetime).
 */
export const PRODUCT_AUTH_EMAIL_OUTBOX_MACHINE: MachineSpec<AuthEmailOutboxStatus, AuthEmailOutboxEvent> = {
  name: "product_auth_email_outbox",
  states: { pending: "transient", sending: "transient", accepted: "terminal", failed: "terminal", cancelled: "terminal" },
  initial: ["pending"],
  transitions: [
    { event: "claim", from: ["pending"], to: "sending", guard: "attempt_count < MAX AND next_attempt_at <= now" },
    { event: "claim_expired_lease", from: ["sending"], to: "sending", guard: "attempt_count < MAX AND lease_until <= now" },
    { event: "provider_accepted", from: ["sending"], to: "accepted", guard: "lease_token matches" },
    { event: "retryable_failure", from: ["sending"], to: "pending", guard: "attempt_count < MAX AND error retryable" },
    { event: "terminal_failure", from: ["sending"], to: "failed", guard: "attempt_count >= MAX OR error non-retryable (409 replay)" },
    { event: "token_inactive", from: ["sending"], to: "cancelled", guard: "token used or expired" },
    { event: "reconcile_terminalize", from: ["pending", "sending"], to: "failed", guard: "non-retryable | attempts exhausted | stale; sending only when lease expired" },
  ],
  reconcilers: {
    pending: "reconcileProductAuthEmailOutbox (workers/spaces/src/product-auth-email-reconciler.ts)",
    sending: "reconcileProductAuthEmailOutbox (workers/spaces/src/product-auth-email-reconciler.ts)",
  },
};
