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
