import type { MachineSpec } from "./machine.js";

/**
 * `spaces.status` as the code really behaves (derived 2026-11-30 from create-space.ts,
 * workers/provisioner/src/index.ts, workers/workflows space-provisioning-state.ts and
 * DataErasureWorkflow.ts, spaces index.ts PATCH/DELETE, routes/space-provisioning-retry.ts).
 *
 * Discrepancies vs the spec's "provisioning -> active | error -> recovering -> active":
 *  - There is no `recovering` state. Recovery is `error -> provisioning` (retry route / reconciler).
 *  - `draft`, `paused`, `suspended`, `deleted` exist in code. `deleted` is the only terminal state.
 *  - A Space created while PROVISION_QUEUE is unbound starts `active` (create-space.ts initialStatus).
 *  - PATCH /spaces/:id could write draft|active|paused over ANY non-suspended status (including
 *    `provisioning`, `error`, `deleted`); fixed in this audit to the `PATCHABLE` source set.
 */
export type SpaceStatus = "provisioning" | "active" | "draft" | "paused" | "error" | "suspended" | "deleted";
export type SpaceEvent =
  | "provision_begin"
  | "provision_ok"
  | "provision_fail"
  | "retry_requeue"
  | "owner_set_active"
  | "owner_set_draft"
  | "owner_set_paused"
  | "erasure_suspend"
  | "erasure_restore"
  | "soft_delete";

/** Sources from which the owner/admin PATCH may change status. Mirrors the SQL guard in index.ts. */
export const PATCHABLE_SPACE_STATUSES = ["active", "draft", "paused"] as const;

export const SPACE_MACHINE: MachineSpec<SpaceStatus, SpaceEvent> = {
  name: "space",
  states: {
    provisioning: "transient",
    error: "transient",
    active: "stable",
    draft: "stable",
    paused: "stable",
    suspended: "stable",
    deleted: "terminal",
  },
  initial: ["provisioning", "active"],
  transitions: [
    { event: "provision_begin", from: ["provisioning", "error"], to: "provisioning", guard: "provisioner: status IN ('provisioning','error')" },
    { event: "provision_ok", from: ["provisioning"], to: "active", guard: "status='provisioning' AND owner member seeded (when creator known) AND org active" },
    { event: "provision_fail", from: ["provisioning", "error"], to: "error", guard: "status IN ('provisioning','error')" },
    { event: "retry_requeue", from: ["error"], to: "provisioning", guard: "status='error' AND saved outbox intent valid" },
    { event: "owner_set_active", from: PATCHABLE_SPACE_STATUSES, to: "active", guard: "owner/admin; suspension_reason IS NULL" },
    { event: "owner_set_draft", from: PATCHABLE_SPACE_STATUSES, to: "draft", guard: "owner/admin; suspension_reason IS NULL" },
    { event: "owner_set_paused", from: PATCHABLE_SPACE_STATUSES, to: "paused", guard: "owner/admin; suspension_reason IS NULL" },
    { event: "erasure_suspend", from: ["active"], to: "suspended", guard: "DataErasureWorkflow: pending gdpr request" },
    { event: "erasure_restore", from: ["suspended"], to: "active", guard: "suspension_reason='erasure' and request cancelled" },
    { event: "soft_delete", from: ["provisioning", "active", "draft", "paused", "error", "suspended", "deleted"], to: "deleted", guard: "DELETE /spaces/:id, deprovisioner, erasure cleanup" },
  ],
  reconcilers: {
    provisioning: "reconcileStuckSpaces (workers/spaces/src/space-reconciler.ts)",
    error: "reconcileStuckSpaces (workers/spaces/src/space-reconciler.ts)",
  },
};
