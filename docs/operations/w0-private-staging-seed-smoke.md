# W0 private staging seed smoke

This is the first narrow live slice of Master Spec §4.4, not Wave 0 closure. It provisions a Space through the product helper under the dedicated synthetic staging organization and proves the Auth lab mark, a single Billing usage row, and a single Artifact object through Agents' existing service proxy. Spaces' synthetic chat/schedule routes, Agents scheduled-run history, and other W0 cases remain separate.

## Admission and operation

- There is no public HTTP entry point. The existing Spaces Worker cron invokes the runner only on staging, with the QA gate and secret, and on the exact operator-selected tick. The tenant and test owner are pinned to the dedicated fixture and checked against Auth's active owner record.
- After CI and the authorized staging deployment, set the **staging Spaces Worker only** secret `QA_SEED_RUN_REQUEST` to `prepare:<five-minute UTC epoch milliseconds>`. Select a future clock tick. Inspect Workers logs for `w0_staging_qa_space_created` and verify the exact target Space becomes active through the normal provisioning queue. Do not repair or force an active state with SQL.
- Only after confirming the active Space, replace the request with `smoke:<new five-minute UTC epoch milliseconds>`. The scoped lease prevents duplicate dispatch during the short admission window. The worker obtains a tenant-bound internal token without exporting either server secret. The usage row is a synthetic non-billable record, not an actual model call.
- Save the redacted `w0_staging_qa_receipt` with exact deployment SHA, Space, batch and both unseed receipts. If cleanup is uncertain, do not retry seed. Use `cleanup:<new tick>:<original smoke tick>` only for the affected batch; it never seeds. An empty cleanup replay must return zero. Delete only the temporary request binding after collecting evidence; it is inert after its exact tick anyway.
- Do not activate this in production, change any billing configuration or paid/provider limits, make model calls, generate mail, or seed an existing non-QA organization.

## Evidence

Local smoke-core Vitest: 4/4 (scope/time/opt-in, exact success receipts, ambiguous delivery and cleanup, mismatched cleanup). No staging activation, seed, or cleanup has occurred for this change.

## Cron clock tolerance (2026-12-12)

The armed prepare request `prepare:1797043500000` (02:45:00.000Z) produced no runner marker at its tick. The
Workers telemetry for the cron showed the provisioning outbox about 4.1 s after the tick, with a `scheduledTime`
value of 1797043503, which reads as 02:45:03Z in epoch seconds. The guard required an exact millisecond tick
equal to the cron clock, so the runner most likely returned silently (no runner marker was logged). The fix (this change) takes the run identity from the
armed tick and bounds the cron clock: it is normalised from seconds to milliseconds when below 1e11, and must
fall 0–120 s after the armed tick. Lock and batch ids use the armed tick. Tests cover drift, seconds units, wrong
ticks, malformed ticks, expiry, production denial and extra segments. The units claim rests on telemetry, not the
runtime's `ScheduledController` type; the official docs did not state the unit. Staging evidence still to come.

## Staging smoke evidence — 2026-12-13

- Exact staging runtime: `bd453b99aa9581214541cc21fd1a60468760bf05`, deployed by [49029594971](https://github.com/b45406809-ux/Naelao-1/actions/runs/49029594971). Private helper: `314758343354a039044163e075d2a4e8a32dbba7`.
- Read-only [observe 49070029083](https://github.com/b45406809-ux/Naelao-1/actions/runs/49070029083) verified one active Space for the pinned synthetic staging owner. This is an observation, not a recovered original prepare receipt. No new Space was created.
- [Smoke 49070113223](https://github.com/b45406809-ux/Naelao-1/actions/runs/49070113223/job/150941473879) armed exactly once at 05:15:00 UTC. The captured `w0_staging_qa_receipt` matched batch `w0-smoke-1797138900000`, with `success=true` and `cleanupOnly=false`. Billing and Artifact each returned `seeded=true`, `cleaned=true`, and `empty=true`. The approved runner confirmed its Auth/QA-lab prerequisite before running the batch; this does not separately prove that it wrote a new Auth marker. No model calls or production changes.
- This closes the narrow live Billing and Artifact smoke, including its Agents service proxy and cleanup. Under §4.4 and §12.1, Wave 0 remains open: reconcile the original prepare evidence if required, and keep Spaces private-chat/schedule, Agents scheduled-history, public invitation, groups, and checked-publication coverage separate. This is not an NPR6 receipt or approval to remove the legacy shell runner.
