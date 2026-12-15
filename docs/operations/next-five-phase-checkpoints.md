# Naelao: first five implementation phases

Status: proposed execution plan, December 10, 2026. The [master spec §12](https://github.com/b45406809-ux/Naelao-1/blob/b05d70222498f0f75655a8abd7ff7c14070ced93/docs/specs/naelao-master-spec.md#part-12--execution-order-checkpoints-and-the-definition-of-done) and the [implementation queue](https://github.com/b45406809-ux/Naelao-1/blob/b05d70222498f0f75655a8abd7ff7c14070ced93/docs/operations/implementation-queue.md) govern. Phase numbers below are delivery checkpoints, not replacement spec waves. Pin fresh default branch, PR, staging revision and latest exact CI at the start of every phase. Carry forward evidence only when it still covers the actual route and code.

## Starting point

- W0 has a recorded closeout with explicit blockers. Reopen only if an assumption fails or a resume condition is satisfied.
- W1 is open: D06 agent loop, D08 tools, D08b browser and D10 billing admission. Reported passing package tests do not make the red root/cross-layer CI baseline green. The D-028 defect register says the original issue is fixed, while a newer cross-layer receipt is red: reconcile on the current exact SHA before calling it reopened or a stale fixture.
- [Staging run #807](https://github.com/b45406809-ux/Naelao-1/actions/runs/48456764432) deployed draft PR #87 at `b05d7022`, not the default branch. It proved signed-in desktop splash and standalone model selector; live mobile was not verified. The Cloudflare rung selector passes local matrix tests but does not control live dispatch. SOC 2 evidence is readiness, not attestation.
- The reported phone screenshot is a failed Spaces-list load. It does not establish the HTTP response or root cause. Do not weaken authorization, infer a lost Space, or require email verification as a workaround.

## Phase 1 — Stabilize the active staging experience

**Implement**
1. Propagate the saved Bot avatar from known Project records to Workflows list, detail, chooser, plan header and assigned steps. Audit other visible surfaces; fix only verified Bot records, not human initials, a group/Space identity, or invented avatars for records the viewer cannot see. Keep current workflow assignments and the canonical Space Bot's actual avatar.
2. Repair the Spaces error surface: retry without a blank-looking page, distinguish expired sign-in, access denial, connectivity and service failure, and show a safe request reference when available. Diagnose the upstream reason only from a matched receipt. No automatic account resets, data writes or verification bypass.
3. Preserve what shipped: light logo-only cold boot, standalone selector outside tabs, one-record Bot creation and immediate sidebar updates. Check dictation on the active route as its own acceptance item, not as a claim about the selector.

**Stage gate**: T0/T1 regression fixtures for avatar selection, missing records and each load outcome; T2 signed-in desktop and phone live journeys for avatar save ↔ Workflow Plan ↔ reload, first boot/route change, retry/recovery, plus model/effort/cost and unsent draft. Test ordinary Bot owner vs unrelated user where applicable. Use inert synthetic jobs; never click “Run from here” for an avatar test. Re-run fresh CI and classify current failures as regression, known baseline or fixture defect. Keep the exact failing test open if unreconciled.

## Phase 2 — Finish the W1 agent and tool contracts (D06/D08)

**Implement**
1. Re-derive the first ready leaf from actual source, tests and the queue. Complete remaining D08.8 item 7 current-route coverage (the plan calls for 34 routes, but validate the live inventory): success, auth/tenant denial, error branches, idempotency and no effects on rejection. Legacy/BYO compatibility is not a request to provision Agent37.
2. Reconcile D06 run-loop admission, exact tool registration, bounded retries, interruption/replay and terminal state evidence. Reuse the 300-case shell corpus and benchmark; don't repeat the Just-Bash comparison as new work. Take subsequent D08 items only if still ready and not superseded by the master.
3. Isolate open owner-chat D-047 using an approved read-only, request-correlated Spaces/Agents trace or synthetic replay. Keep owner/group authority fail-closed. Change only the boundary proved faulty; no blind repeated paid chat, and no claim that the Spaces screenshot is D-047.

**Stage gate**: T0/T1 route and caller tests across affected journeys, exact-SHA CI and component records, replay/interrupt and no-duplicate checks, staging health and signed-in read-only journey. For eligible D06/D08 evaluations, compare exact token/task, success and dispatch metrics against the spec threshold. Live inference acceptance stays blocked until the required admission, credentials and spend receipt exist.

## Phase 3 — Wire the Cloudflare ladder (D08/D08b + Execution Ladder addendum)

**Implement**
1. Audit callers, consume the existing lowest-rung selector where specified, pin rung/reason at session open and record receipts. Keep Kitesurf for read-only browser work, Browser Run Chromium for interactive browser work, and per-Bot Cloudflare Containers for CLI/desktop. Browser-only paths must not wake a container; unavailable capabilities fail closed. No managed Agent37 or Notte fallback.
2. Follow addendum §14 package order and dependencies: CLI/desktop build split, policy and fencing, lifecycle/checked R2 handoff, vault, and separately gated desktop bridge, takeover and capacity. Ship small eligible slices; don't call the full runtime done after adding a selector or stub.
3. Run only defensive isolation and policy checks with approved synthetic fixtures. Desktop D0, C1–C3, D1–D5 and receipt/rollback evidence are separate gates. D10 and §§15.5/22.4 still govern any billable/live workload.

**Stage gate**: T0/T1 routing matrix, forbidden transitions and no wake/dispatch, lease and cross-Bot access denial, replay and teardown. T2 capture signed-in route receipts, prove browser-only no-wake on the deployed build, then exercise eligible CLI/desktop with approved fixture and spend. Benchmark the specified concurrency levels only after admission; record measured p95, queue time, peak memory, cost/success and denial rate. If live capacity/companion scope is unresolved, name the specific missing evidence and keep those packages open.

## Phase 4 — Close W1 billing and prove one real workflow (D10)

**Implement**
1. Reconcile payer/actor/Bot/chat, reservations before dispatch, retry/reconciliation, missing-price deferred settlement, daily caps and one consistent usage view. Preserve already-proven Decisions/dictation work and replay tests.
2. Choose a bounded approved staging workflow with inert fixture tools. Verify the actual signed-in entry point and complete a run from intent to final result, with trace, usage receipt and no external side effect. Require correct owner vs group scope. Separate product/dictation proof from outbound calls or scheduled live actions.
3. Run T3 only where model behavior is under evaluation and all §§15.5/22.4 checks pass: exact model/provider, approved actor and fixture, current shared ledger and holds, reservation before dispatch, cancellation and settled receipts. Unknown headroom means no paid test.

**Stage gate**: D10 T0/T1 reconciliation and concurrency fixtures pass; real staging run reaches expected terminal status and reconciles spend exactly once under the audited payer. Capture measured reliability/cost against D06/D10 targets and §2.10 closure for each eligible leaf. If no true end-to-end proof, report why and keep the corresponding W1 acceptance open. No later wave starts because the stage deploy is green.

## Phase 5 — Trust boundaries on staging (W2: D14, D01, D02, D15)

Start this phase only when §12.1 permits moving beyond W1. If a W1 dependency remains blocking, repair that first rather than quietly carrying it into W2.

**Implement**
1. Work the first open security/approvals, identity, Space-membership and checked-publication leaves in their spec order. Pin ordinary owner/member/admin and unrelated-tenant controls. Record every requested/allowed/denied effect identity and verify no downstream effect after denied or revoked access.
2. Verify canonical WorkspaceCoordinator publication, version/generation fencing, conflict and rollback handling with synthetic data; don't add a second write path.
3. Collect redacted SOC 2 design and operating evidence separately. Don't treat the audit inventory as an audit. Batch approvals after Rehearse, SkillOpt, calls and Extension Signals remain separate proposals or gated items. If D15 reaches R-D15-2, implement that append-only prerequisite in its own place; it is not approval for Signals or managed checkout.

**Stage gate**: exact-build permissions matrix and negative integration fixtures; signed-in two-tenant staging journeys; approved expiry/revocation, no-effect and data restore/rollback proof; relevant a11y, latency and regression counts. Keep explicit status on S0/S1 and any S2/S3 rulings.

## Apply at every phase boundary

1. Before changing anything: pin commit and prior staging build, confirm relevant spec leaf and dependencies, write failing regression for a bug, and separate baseline failures from new defects.
2. Before deploying: run applicable focused + affected package/route tests, typecheck/lint, exact-SHA CI and reviewed migration checks. Build, deploy **staging only**, check health and verify the exact revision before UI/eval. If drift or new regression appears, hold or safely roll back the affected change; never silently flip production flags.
3. After deploying: test actual signed-in user entry points with approved synthetic data. Record desktop/mobile and mock/local/staging-live separately. Record numbers, fixtures, approved spend, request/run receipts, benchmark comparators and cleanup. A green deploy isn't a passing journey.
4. Close a leaf only under §2.10: contract pins, severity gate, extreme cases, target/plateau, competitor evidence as applicable, staging-live E2E for user-facing work, and committed Component Record. A blocked leaf stays blocked with an exact resume condition. Write the §12.2 checkpoint and next exact leaf before continuing. Do not silently waive the phase's named acceptance or source-of-truth order.

## Continue after the first five

Re-derive ready leaves from the actual repo and test receipts. Follow the rest of §12.1: W3 Bot/group ownership and payer model → W4 memory, planning and extensions → W5 time/automation → W6 connectors/channels/email/voice/AgentPort → W7 UI/sites/SDK → W8 hardening → W9 prioritized remaining gaps. Split every wave into testable phases using the same exact-SHA staging gate. Use §12.3 for final programme proof, including the required soak, property/mutation runs, economic and accessibility thresholds. Use approved defensive security verification only. A phase estimate or green subset is not programme completion.

