# W0 private staging seed smoke

This is the first narrow live slice of Master Spec §4.4, not Wave 0 closure. The existing `smoke` mode provisions a Space through the product helper under the dedicated synthetic staging organization and proves the Auth lab mark, a single Billing usage row, and a single Artifact object through Agents' existing service proxy. Do not rerun those legs for the foreground-chat task; they have their own receipts. Spaces' synthetic chat/schedule routes, Agents scheduled-run history, and other W0 cases remain separate.

## Admission and operation

- There is no public HTTP entry point. The existing Spaces Worker cron invokes the runner only on staging, with the QA gate and secret, and on the exact operator-selected tick. The tenant and test owner are pinned to the dedicated fixture and checked against Auth's active owner record.
- After CI and the authorized staging deployment, set the **staging Spaces Worker only** secret `QA_SEED_RUN_REQUEST` to `prepare:<five-minute UTC epoch milliseconds>`. Select a future clock tick. Inspect Workers logs for `w0_staging_qa_space_created` and verify the exact target Space becomes active through the normal provisioning queue. Do not repair or force an active state with SQL.
- Only after confirming the active Space, replace the request with `smoke:<new five-minute UTC epoch milliseconds>`. The scoped lease prevents duplicate dispatch during the short admission window. The worker obtains a tenant-bound internal token without exporting either server secret. The usage row is a synthetic non-billable record, not an actual model call.
- Save the redacted `w0_staging_qa_receipt` with exact deployment SHA, Space, batch and both unseed receipts. If cleanup is uncertain, do not retry seed. Use `cleanup:<new tick>:<original smoke tick>` only for the affected batch; it never seeds. An empty cleanup replay must return zero. Delete only the temporary request binding after collecting evidence; it is inert after its exact tick anyway.
- Do not activate this in production, change any billing configuration or paid/provider limits, make model calls, generate mail, or seed an existing non-QA organization.

## Existing private-chat foreground fixture (local preparation)

The separate `foreground` cron mode is prepared to seed one inert row into an existing eligible
owner chat in the same disposable owner/Space. It does not create a Space, bot, project, thread, or
session, and it does not invoke the old Billing or Artifact legs. Existing `qa-seed-private-runner`
had no chat mode. The public API CLI's `seedOwnerChat` creates a chat if its batch-named chat is
absent and depends on product login credentials, so it is not suitable for this existing-chat-only
operation. The new mode first uses the canonical
Spaces project and owner-private thread listing routes (`GET /spaces/:spaceId/projects` and
`GET /spaces/:spaceId/threads?project_id=…&bot_chat=true`) through a staging-only Spaces service
binding. It accepts exactly one active thread with `thread_kind=primary`,
`thread_tier=tier_4_scratchpad`, `status=active`, owner creator, linked session, and
`client_encrypted=0`; ambiguous or missing metadata fails before any write. It reads metadata only,
not message contents. The canonical internal QA seed/unseed routes then validate the session,
Space, tenant, owner, encryption flag, and batch again in SpaceDO.

The fixture uses a one-element `messages` array with an inert synthetic user row. Cleanup always
uses only that run's known batch and selected session; a lost seed response triggers cleanup only,
never another seed. A successful foreground receipt requires `inserted_or_reconciled=1`, scoped
`deleted=1`, and empty replay `deleted=0`. QA message writes skip session/project recency updates;
otherwise cleanup would remove the row but leave an unintended recent-activity change behind.
Operator output omits owner, Space, bot, session, and message content.

Run mode is `foreground:<five-minute UTC epoch milliseconds>`. If cleanup is uncertain, use
`foreground-cleanup:<new five-minute tick>:<original foreground tick>`; it performs no seed. Both
modes require strict staging, `QA_SEED_ENABLED=true`, the existing secret/internal-token checks,
the pinned active disposable owner and Space, `qa_lab=1`, the existing short admission window and
lock, and the staging-only `QA_SEED_SPACES_WORKER` binding. Foreground mode refuses to set the QA
lab mark itself. Production has no binding or runnable mode.

**Evidence:** local synthetic/model-free only. Focused Spaces tests pass 19/19 under Node 22.24.0;
the missing `template-stt.js.map` warning is non-failing. The self service binding has not been
deployed or runtime-verified, and no staging metadata read, seed, cleanup, provider/model call,
email, or state change occurred in this preparation pass. The next staging receipt requires an
authorized staging deployment of the reviewed revision, followed by one explicitly armed
`foreground` tick on that exact deployed SHA and redacted receipt review. Do not rerun the previous
Billing/Artifact seed smoke.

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
