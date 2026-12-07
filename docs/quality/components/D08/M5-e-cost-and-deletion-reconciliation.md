id: D08.M5.e              catalog: C0647      owner-domain: D08 External computers / cost and deletion
contract: Receipted provider cost stays separate from Naelao credits/estimates; provider identity is hashed, imports are idempotent and conflicts fail. Deletion intent is journaled before dispatch, uncertain DELETE is reconciled by read-only inspect, and confirmed absence is recorded before allocation cleanup.
callers: Sandboxes owner/admin receipt import and summary; computer delete → `queueSandboxComputerDeletion` → scheduled/provider reconciliation → Agent37 or OpenSandbox inspect/delete; operations metrics report pending/indeterminate/age and billing variance.
stores: D1 `sandbox_provider_cost_receipts`, `sandbox_provider_deletion_operations`, allocation and reconciliation receipts; raw provider/account/operator references are hashed in cost/manual evidence receipts.
tests: `provider-cost-receipts.test.ts` — hashed fields, replay, conflicting amount; `provider-deletion-reconciliation.test.ts` — one DELETE then inspect-only, interruption recovery, confirmed absence without DELETE, credential outage; `ops-metrics.test.ts` — bounded aggregate signals, age/indeterminate alerts and no resource identifiers; `billing-reconciliation.test.ts` — provider/currency variance accounting.
cost classes used: T0 local Vitest; simulated provider behavior only
metrics: cost/deletion/ops/billing focused suites = 15/15; duplicate DELETE after ambiguous dispatch = 0 in fixtures; deletion pending >5m emits warning and any indeterminate deletion emits critical alert.
defects: none opened in this slice.
rulings: preserve unresolved deletion operation until provider absence is observed or owner records a hashed evidence receipt; operator-imported costs remain distinct from credits and estimates — cost if wrong: unsettled provider charges/deletions remain visible until evidence arrives.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: deterministic operation keys, idempotent cost receipt IDs and inspect-only recovery after dispatch uncertainty.
status: open — local accounting and deletion recovery pass. No provider-backed usage/deletion checks were run. Modal is not included in the provider cost receipt enum or deletion reconciler, but its host is dormant/unbound; add Modal receipts and journaled deletion integration before that provider can be admitted.
