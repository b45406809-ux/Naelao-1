**Bots/groups readiness checkpoint (2026-12-05):** P3.3.5 substep 6 (`f26d5008`) is verified by CI
`47500581106` (lint/typecheck and focused suite 10/10) and staging deploy `47500581111` (health
11/11). Broad CI failures remain in the recurring repository baseline. P3.3.5 implementation is
complete; two-owner live billing/host-pool acceptance is blocked on an already authorized second
staging owner and natural quota. P7.2.3 has the same identity blocker. P7.3.2 historical `/projects`
500 correlation is blocked pending authenticated builder access or request-correlated staging logs;
evidence is `docs/quality/benchmarks/evidence/p732-space-read-correlation-2026-12-05.json`.
Readiness review found no independent code-only work remaining in bots/groups. QA is paused at
NQA-022's request-correlated runtime-evidence blocker; do not make another live model call. D-032
is fixed: CI `47511180730` passes all four targeted Knowledge suites, and staging deploy
`47511180725` passes health 11/11. D-048 is fixed and staging-verified in commit `d1c9a441`
(CI `47517357802`, staging `47517357762`). Managed Providers MS-52 completes the MS-51 Shell
runtime-profile preview and safe retry UI. Its focused tests and staging deployment passed; the
feature flag remains off and live image build/approval is still blocked. No account, quota,
production or external-message changes. The queue review found NQA05/D-028 is already complete
(`37d3d2fc`, `22dfdb6a`, and 170/170 contract tests), despite an older NQA08 paragraph still naming
it as next. NQA10 J2.4 and J2.5 are complete. J2.6 deletion/access and local erasure-outbox acceptance, and J2.7 rapid-submit/name-collision probes, have passed their browser matrices. D-049 self-service leave remains open. Staging deploy `47538283207` succeeded; `/health/dependencies` returned 11 checked, 0 failed.

**NQA10 closeout (2026-12-05):** J2.6 deletion/access and local erasure-outbox dispatch are accepted; J2.7 duplicate-submit, concurrent-tab and owner-name collision probes pass. Staging deploy `47538283207` succeeded; `/health/dependencies` returned 11 checked, 0 failed. CI `47538283214` passed lint/full typecheck and the named focused queue-redelivery tests; broad suite failures remain recorded as baseline categories. D-049 self-service Space leave remains separately open and does not block NQA10's scoped J2.6/J2.7 acceptance. No staging account or production data was mutated.

**Active task — NQA11 J3 Conversation, model-free portion:** inspect existing Shell conversation controls and tests, then add/run deterministic local or mocked browser coverage for send/stop/regenerate/edit state, reconnect handling, attachment validation, context meter/compact affordances, and error/loading states where no provider request is needed. J3.5 attachment validation, J3.6 model/effort persistence, J3.7 mocked dispatch-error recovery, J3.8 context-meter/manual-compaction, and J3.9 mocked loading/Stop/cancel are verified on all four browser profiles. J3.10 exercises edit-and-ask-again against a seeded local user message and an intercepted 400 dispatch; its prior trace showed a local Wrangler/DO proxy failure on the idempotent truncate DELETE, so the test retries that precise DELETE once and requires HTTP 200. In the latest matrix, J3.10 itself passed on the retry; its first mobile-WebKit attempt failed earlier at QA signup (HTTP 500 with missing local Durable Object binding in the worker log), so that failure did not exercise edit behavior. J3.11's mocked terminal stream and duplicate-delta check passes, with one mobile-Chromium first-attempt signup fixture failure that passed on retry. J3.12 now covers a dropped mocked stream falling back to polling and finalizing one answer. No Shell regenerate control was found in source; record this as unavailable and keep provider-dependent regeneration blocked while NQA-022 pauses live model calls. Do not send a live message or use account quota.

**NQA11 J3.5 checkpoint (2026-12-05):** commit `8c148985` isolates setup by creating the QA Space, Project and chat through local APIs and opening the chat directly. Browser matrix `47542578321` succeeded across desktop Chromium, tablet, mobile Chromium and mobile WebKit; J3.5 passed on every profile without retries. The overall matrix included unrelated existing J1/J2 navigation retries on tablet/mobile WebKit; all retried tests passed, so these are recorded separately from J3.5. No upload or agent-run request occurred. `git diff --check` passed; no local install or live model call was made. **Next action:** add the next safe model-free conversation assertion (model/effort picker state and persistence), run the focused browser matrix, and keep provider-dependent send/stream/stop/regenerate paths blocked by NQA-022.

**NQA11 J3.6 checkpoint (2026-12-05):** commit `f6439d5f` adds a chat UI preference test that selects high effort for GLM 5.3 Flash, verifies local preference persistence after reload, and asserts that no agent-run request is sent. Browser matrix `47543564929` succeeded on desktop Chromium, tablet, mobile Chromium and mobile WebKit; J3.5 and J3.6 passed on all four profiles without retries. Existing J1/J2 tests had unrelated retries on tablet and mobile WebKit; all retried tests passed. `git diff --check` passed; no live model call or account quota was used. **Next action:** add a mocked dispatch-rejection browser case to verify the chat clears loading state, removes the optimistic turn and displays the failure without reaching a provider; keep successful live sends, streaming, stop and regeneration blocked by NQA-022.

**NQA11 J3.7 fixture correction (2026-12-05):** first attempt in browser matrix `47544286025` failed on all four profiles because the test waited two minutes for `/agent/run` but had created only a structural thread; the expected chat transport session was not seeded. The test route did not observe the mocked dispatch, so this is a fixture/setup failure, not a confirmed product defect. The same matrix still exercised J3.5/J3.6; their tests passed on all profiles. Staging deploy `47544285947` succeeded. **Next action:** create a local chat session linked to the QA thread before opening it, seed the session ID, cap J3.7 at 30 seconds, then rerun and inspect the request trace. No live model call or account quota was used.

**NQA11 J3.7 retry (2026-12-05):** corrected browser matrix `47545884423` confirmed that J3.5 and J3.6 pass on all four profiles and that the local `POST /v1/spaces/:id/sessions` fixture call returns 404 before any mocked `/agent/run` request. J3.7 failed on all four profiles at session setup, so this still does not demonstrate a product-dispatch defect. Three other tablet/WebKit navigation flakes are baseline browser-harness noise; their retries later passed. Added a test-only assertion that includes the session setup response body for the next run, with no source behavior change. No live model call or account quota was used. **Next action:** rerun the browser matrix with this diagnostic, read the exact 404 response, and correct only the fixture route/setup; retain the 30-second J3.7 cap.

**NQA11 J3.7 fixture bridge diagnosis (2026-12-05):** diagnostic matrix `47546815811` showed the test bridge itself returned `fixture_route_not_found` for `/v1/spaces/:id/sessions` on all four profiles; the app Router was never called. Added session paths to the bridge's existing product-runtime proxy allowlist. The diagnostic response assertion remains so future fixture-routing failures surface their body. Broad CI `47546815785` is red in previously unrelated root/package/worker baseline tests; lint passed. No product source or live model calls. **Next action:** run `node --check tests/plan/support/assistant-journey-api.mjs`, `git diff --check`, then push and rerun the browser matrix; confirm local session creation, mocked 400 handling, and no provider request.

**NQA11 J3.7 dispatch behavior (2026-12-05):** browser matrix `47547730024` confirmed the fixture bridge now forwards session creation and J3.7 reaches the intercepted 400 on all profiles. The recoverable error appears and the optimistic user bubble clears; only the test's assumption that the composer collapses failed. Inspection of `Chat.handleSubmit` shows it deliberately clears the draft before dispatch and leaves the composer open, so the assertion now checks one visible empty textarea as the retry-ready state. Existing local server logs include `idFromName` errors on unrelated ancillary calls, but the browser page records no JS errors; investigate only if they affect the focused case. CI `47547730018`: lint and full-workspace TypeScript passed; broad unit/contract/package baseline remains failing. No model call or account quota. **Next action:** rerun J3.7 across four profiles with the corrected composer expectation; verify dispatch count is one and no provider request occurs.

**NQA11 J3.7 verified (2026-12-05):** browser matrix `47548674359` passed on desktop Chromium, mobile Chromium, tablet, and mobile WebKit. J3.5/J3.6/J3.7 all passed in the four-profile run; J3.7 proved one intercepted 400 dispatch, visible recovery error, optimistic user bubble removal, empty composer left open for retry, and no live provider call. CI `47548674307` passed lint and full-workspace TypeScript; broad unit/contract/package job remains red with 11 files and 19 tests failing across the repository's existing baseline areas. Staging deploy `47548674309` succeeded. No application source changed and no account quota was used. **Next action:** add a model-free context-meter/manual-compact interaction test using intercepted local API responses; assert threshold display and compacting feedback without a provider request.

**NQA11 J3.8 verified (2026-12-05):** test-only browser coverage mounts a linked chat session, mocks a 65% context response and successful compact endpoint, and asserts the meter/button, completion feedback, usage refetch, one compact request and zero `/agent/run` requests. Browser matrix `47550838363` passed across desktop Chromium, tablet, mobile Chromium and mobile WebKit. The first matrix `47549893546` failed only on desktop due an ambiguous Compact selector; correction `b6c7da04` scopes the action and completion assertion to the composer meter. CI `47550838393` passed lint and workspace typecheck; its broad unit/integration job failed in the existing baseline (11 package/worker files, 19 tests, plus one native Node expectation). Staging deploy `47550838340` succeeded through Workers and Pages. No live model call or quota use.
**NQA11 J3.9 first matrix (2026-12-05):** browser run `47552409470` failed on all four profiles due to a test-only strict locator: page-wide “Stop” matched the stop action plus conversation title/navigation rows. The mocked run reached the loading state and no product/provider request was made. A J2.4 signup in desktop was a transient failure that passed on retry; the matrix's final failure was J3.9. Scoped Stop to `project-workspace` in `978156f8`. **J3.9 verified:** rerun `47553340777` passed on desktop Chromium, tablet, mobile Chromium and mobile WebKit. The mocked request shows partial output/loading, then one cancel request, then settles; the run dispatch is intercepted and cannot reach a provider. CI `47553340787` passed lint and workspace typecheck; broad unit/integration failed with the existing baseline of 11 package/worker files and 19 tests, plus one native Node expectation. Staging deploy `47553340775` is in its Pages step. **Next action:** run the J3.10 four-profile matrix after the current staging deployment finishes, record its result, then inspect remaining model-free J3 cases; keep live/provider-dependent cases blocked by NQA-022.

**NQA11 J3.10 first matrix (2026-12-05):** browser matrix `47554485067` passed J3.10 on desktop Chromium, mobile Chromium and tablet. Mobile WebKit failed on its first attempt; rerunning the failed profile made the matrix green, but Playwright still marked J3.10 flaky. The artifact download returned 403 and the retained CI log omitted the assertion detail, so this is recorded as test instability rather than a confirmed product defect. Staging deploy `47554485093` succeeded. CI lint and workspace TypeScript passed; broad unit/integration failed in the recurring baseline with 12 files/20 tests (one additional `space-data-ops` file/test compared with `47553340787`). Added an explicit tap on the user message row before using its touch-revealed Edit action. No live provider call or quota use. **Next action:** commit/push that test-only touch interaction and rerun the browser matrix; if WebKit is stable, inspect and cover the next remaining model-free conversation interaction.

**NQA11 J3.10 touch reveal verified with intermittent browser failure (2026-12-05):** commit `2e925965` adds a deliberate message-row tap before Edit. Browser matrix `47556687580` completed successfully across desktop Chromium, tablet, mobile Chromium and mobile WebKit. J3.10 passed on all profiles, but its first mobile Chromium attempt failed and retry passed; other profiles showed no J3.10 retry. Do not classify this as fully stable: a downloadable trace was not available. Staging deploy `47556687604` succeeded. CI `47556687581` passed lint and all-workspace TypeScript; broad contract/package/worker tests failed in the recorded baseline (11 package/worker files, 19 tests, plus two contract tests). No provider call or usage quota was consumed. **Next action:** push a mocked completed-stream browser case that replays an identical delta and verifies one finalized answer, then inspect its four-profile result and remaining model-free J3 coverage.

**NQA11 J3.11 stream case and J3.10 trace diagnosis (2026-12-05):** commit `20ec6457` adds a mocked terminal stream case which replays an identical delta and confirms one finalized answer. Browser matrix `47557806369` passed J3.11 on desktop Chromium, tablet, mobile Chromium and mobile WebKit; only J3.10 failed, on mobile Chromium and mobile WebKit. The downloaded mobile Chromium trace shows the local bridge's transcript-truncate DELETE returned 500 `router_invalid_json`, followed by the expected mocked 400 dispatch and both original/corrected user turns. The mobile WebKit worker log records a local proxy `Network connection lost` on the same DELETE. `submitEdit` intentionally continues after a best-effort truncate failure, so this is a local Wrangler/DO harness transport failure with the stale transcript consequence, not proof of an application endpoint defect. Staging deploy `47557806293` succeeded. CI `47557806306` passed lint and workspace typecheck; the broad suite remains red in its existing baseline, with the exact summary to be collected from CI. No provider call or quota was used. **Ruling:** retry only J3.10's idempotent local truncate DELETE once and assert its final status is 200 — this isolates the successful edit-and-reask flow while retaining a hard failure if the retry also fails — cost if wrong: a persistent local transport problem takes one extra attempt to expose. **Next action:** commit/push this test-harness-only bounded retry and queue evidence, rerun the four-profile matrix, and inspect whether J3.10 is stable on first attempt.

**NQA11 J3.10 retry and J3.11 regression checkpoint (2026-12-05):** commit `ab5cf519` adds the one-time idempotent truncate retry and explicit 200 assertion for J3.10. Browser matrix `47559513559` passed all four shards; J3.10 passed desktop Chromium, tablet and mobile Chromium on first attempt, while mobile WebKit's first attempt failed before the conversation test at QA signup (HTTP 500; local worker log reports an undefined Durable Object binding's `idFromName`) and passed on the retry with a fresh fixture. J3.11 passed all profiles; its mobile-Chromium first attempt failed on the same signup setup path and passed on retry. These are local fixture/runtime failures, not failures of the tested conversation behavior. Staging deploy `47559513543` succeeded. CI `47559513485` passed lint and workspace typecheck; broad unit/integration remains at the known baseline: 11 files and 19 tests failed, plus one native Node expectation. No provider calls or quota used. **Ruling:** keep the single retry narrowly on the transcript truncate request and do not retry signup inside the fixture — that setup operation is not known to be idempotent after an ambiguous 500 — cost if wrong: transient fixture setup errors continue to mark matrix cases flaky. J3.12 adds deterministic stream-drop-to-poll coverage; `git diff --check` passes. Push `a8beb3d9` ran the existing four-profile matrix successfully (`47560565885`) and staging deploy succeeded (`47560565653`); its browser workflow still selected only through J3.11, so no acceptance is claimed for J3.12. CI (`47560565654`) passed lint/typecheck; broad unit tests repeat the 11-file/19-test baseline and one native Node failure. **Next action:** extend the browser workflow allowlist to J3.12 and push, then use that new four-profile run as the first actual validation of the dropped-stream fallback.

**NQA11 J3.12 first matrix and test expectation correction (2026-12-05):** commit `dc5202dc` extends the browser workflow allowlist to J3.12. Browser matrix `47561489297` failed in all four profiles on the test's final `streamCalls >= 2` assertion. The captured desktop/mobile Chromium and tablet artifacts show the partial text rendered, the UI switched to polling, and the final assistant reply appeared exactly once; `pollCalls >= 1` passed. Source `Chat.tsx` intentionally closes the EventSource after its first error and uses polling, so expecting EventSource itself to reconnect was incorrect. Staging deploy `47561489318` succeeded. CI `47561489373` passed lint and workspace typecheck; broad unit/integration remains at the existing 11-file/19-test and native Node failure baseline. No provider calls or quota used. **Ruling:** model a closed SSE response as one stream attempt followed by polling — this matches the implemented fallback contract and keeps the duplicate-reply check — cost if wrong: a transport that reconnects before surfacing an error is not separately covered. **Next action:** assert exactly one SSE attempt and at least one poll, then push and rerun the full browser matrix.

**Queued after NQA11 — NQA-023 new-account usage attribution investigation:** the owner reports a newly created staging account on its first session showing 948.7K/1M daily, 948.7K/2.5M weekly and 948.7K/5M monthly usage, while the visible conversation estimate is 16 tokens and the last run failed; provider usage is unavailable. Determine whether this reflects expected shared-plan/tenant usage, delayed settlement, incorrect user/space attribution, or cross-account leakage. Compare the authenticated account and owning tenant scopes, the exact usage API/UI response and the existing usage aggregation/reservation rows using read-only staging evidence; inspect ownership keys and query filters in code. Do not infer leakage from the screenshot alone, expose another user's data, change quotas/plan limits, edit billing rows, or trigger model calls. **Next action after NQA11:** gather sanitized read-only account and meter evidence, correlate attributable usage rows to the account/tenant and document confirmed, inconclusive, or expected behavior with exact time and IDs.

**J2.6 implementation checkpoint (2026-12-05; deletion/outbox case accepted):** added an
isolated browser journey that creates a QA child Space and Project through the product session,
soft-deletes that Space using a test-only owner helper constrained to the matching `qa-*` tenant,
then asserts the Space disappears from `my-spaces` and Project reads are denied. It also starts the
existing owner erasure request with a captured local queue, checks the persisted outbox reaches
`sent`, and cancels the pending 24-hour erasure before cleanup. The real workflow is never started;
no external queue or destructive cleanup runs. `node --check` for the bridge, generated inventory
check, and `git diff --check` pass. Local Playwright/TypeScript dependencies are absent. CI
`47532825862` and `47534656409` passed lint and full typecheck; broad unit/integration, contract,
package/worker and native Node jobs failed in recurring baseline categories (reasoner expectations,
stale schema fixtures and other recorded suite failures); conformance and generated inventory
passed. Staging `47532825847` and `47534656351` both passed their health probes (11 checked, 0
failed); both deployments were staging-only.
Browser matrix `47532825894` passed the prior J1.2–J2.5 selection across all four profiles, but
audit found that J2.6 was excluded by its grep. Matrix `47533868495` then executed J2.6 on all four
profiles but failed on a harness expectation (`expected 202, received 200`). `/builder/erasure`
returns 202, but the QA fixture wraps successful JSON in a new `Response.json()` and returns 200.
Commit `14b76848` corrected the expected wrapper status; matrix `47534656406` then passed all four
profiles, and J2.6 passed on each without retries. Mobile WebKit had four unrelated flaky retries
(J2.1, J1.4, J1.5, J2.5); tablet had three (J2.1, J1.4, J2.5); all passed on retry. **Ruling:**
assert the status at the browser-test-helper boundary, not the underlying worker route, and assign
the request ID before assertions — keeps test evidence aligned with the actual transport wrapper
and cleanup still runs if an expectation fails — cost if wrong: wrapper behavior changes will
require updating this expectation. **Ruling:**
J2.6 tests Space deletion as the existing owner/admin soft-delete contract and tests outbox dispatch
only; it must not claim physical erasure because the real workflow has a 24-hour cooling-off period
and is destructive — keeps the browser journey reversible while verifying the actual queue handoff
— cost if wrong: full workflow deletion acceptance remains a separate staging-safe proof. Source
inventory found no product-user self-leave route or Shell control; D-049 remains open. **Ruling:**
treat trimmed, case-insensitive Space names as unique within one Product user's active Space roster; different owners may use the same label, and deleted Spaces release the name — duplicate labels make the switcher ambiguous while owner-scoping preserves independent accounts — cost if wrong: owners who intentionally reused a label must rename a Space. The submitted single-owner-bots/groups contract is already present as `docs/research/single-owner-bots-groups-caller-pays-and-rename-plan.md` and queued after the active QA work; do not duplicate it or switch while this task remains ready.

**J2.7 implementation and verification checkpoint (2026-12-05):** source fix `4f2a9957` and active-roster scope correction `e0adb0e4` are pushed. Browser assertion follow-up `3c58376b` scopes UI feedback to the Create Space dialog alert after run `47537398673` correctly returned 409 but exposed a strict locator matching both the inline alert and toast. Corrected matrix `47538283255` passed J2.7 on all four profiles without retries. Existing queue redelivery tests pass: `queue-message-handler.test.ts` 4/4 and `provisioning-state.test.ts` 9/9 in CI `47538283214`. TypeScript and lint pass; quality-register validation, generated inventory check, TOML parse, SQLite scope smoke and `git diff --check` pass locally. Broad CI remains red: 20/5,464 package/worker tests fail across the same files as previous CI `47537398694`, along with recurring root/contract/native failures; `quality-inventory.test.ts` timed out under CI load although the dedicated local inventory check passes. D-050 is closed with browser evidence. Staging deploy `47538283207` passed with health 11/11. **Next action:** proceed with the model-free NQA11 J3 conversation UI coverage; NQA-022 remains paused and no live model request may be made.

**J2.7 browser assertion follow-up (2026-12-05):** the first four-profile matrix `47537398673`
reached J2.7 on every profile and confirmed the sequential UI duplicate returns 409 with both the
inline dialog alert and toast present. The test failed only because a page-wide exact-text locator
matched both nodes. Updated it to assert the alert inside the Create Space dialog. `git diff --check`,
quality-register validation (49 defects / 11 journey groups / 45 cases / 62 capabilities), and
inventory check pass. **Next action:** commit and push the assertion correction, then inspect the
new browser matrix, CI and staging deploy before closing D-050 or J2.7.

Review correction: the collision query uses the same current, unsuspended `space_members` roster as `/my-spaces`; a suspended or removed membership does not reserve a label. `created_by` is not used as a separate visibility grant. Query smoke still confirms normalized same-owner collisions, other-owner exclusion, and deleted-Space exclusion.

**NQA10 J2.5 checkpoint (2026-12-05; accepted):** Browser matrix `47530529874` completed
successfully across mobile Chromium, tablet, mobile WebKit and desktop Chromium. Cleanup status
passed in all four profiles after retry where needed. The desktop-only Tier 6 branch-allocation
reuse check passed its targeted DynamicSandboxDO tests (2 passed, 53 skipped). Tablet and mobile
WebKit each had one first-attempt navigation interruption entering `/projects/all`; retry passed.
This remains browser-harness timing flakiness, not a confirmed product defect. The exact Router
product-session allowlist regression test passed 2/2 in CI. CI `47530470412` passes lint and full
workspace TypeScript; its broad test job remains red on known baseline categories (reasoner
expectations, stale D1 fixtures, Router preferred-language, package/worker, native Node and
inventory). Regenerated route/external inventory now passes `node infra/scripts/quality-inventory.mjs
--check`. Staging deployment `47530470436` completed successfully through migrations, Workers,
Pages and health probe; staging only. No live model calls or customer/staging account mutations
were made. **Next action:** inspect local Space deletion, authorization, and erasure-outbox
contracts, then implement J2.6 using the isolated fixture.

**J2.5 implementation history:** Initial implementation commit `0f281be4` failed browser run
`47523701193` before Project creation. Commit `442e9252` selected the created Space through the
visible switcher and captured diagnostics; run `47525405604` reached cleanup. Commit `a52dbdde`
exposed HTTP 503 because the local Spaces fixture lacked `AGENTS_WORKER`. Commit `aa13f86e` wired
the real local Agents Worker, local WorkspaceCoordinator/Concurrency DOs and isolated R2 buckets;
Wrangler TOML parsing, `git diff --check`, lint and full TypeScript passed. Browser run `47527178320`
reached cleanup and confirmed the missing binding. Commit `a26a3a3d` fixed the duplicate modal Close
selector and added a local Spaces service adapter for Agents' scope lookup. Commit `969dd77d` added
status-response diagnostics. Browser matrix `47528809462` returned `fixture_route_not_found` because
the local API bridge lacked the status route. Commit `0e75f00a` added the bridge route; matrix
`47529680968` then received HTTP 401 `Malformed JWT`. Router's `PRODUCT_END_USER_PATH_PATTERNS`
allowed `/projects/:projectId` but omitted the exact Space cleanup status path, so product `nps_`
sessions fell through to platform JWT validation; the Spaces endpoint independently enforces
current owner/admin membership. **Ruling:** add only the exact cleanup-status route to product-session
resolution and regression-test the allowlist — preserves downstream Space-admin authorization and
avoids broad path access — cost if wrong: one browser rerun. Commit `a7c3988e` contains the fix;
focused test 2/2, full lint/typecheck, inventory check and staging deployment pass. Broad CI failures
remain baseline and are not attributed to this change. Local browser dependencies were not installed.

**Readiness ruling:** D-028 is already fixed and NQA05 is checked complete, so skip the stale
“Next ready substep: NQA05 D-028” references in the older NQA08 archive. J2.4 and J2.5 are complete from four-project browser evidence; J2.6 is the next ordered, local-verifiable QA journey — preserves the quality plan order while avoiding duplicate route-triage work — cost if wrong: a covered lifecycle surface may be tested again before later NQA tasks.

**NQA-022 checkpoint — staging deployment allocation probe prepared (2026-12-05):** The deployed authority retry and paired capture remain as recorded below: run `1d468bb6-2b20-4b9f-adaa-6cd794a019b8` returned `group_authority_unavailable` with trace 0; exact Agent capture `47497028444` found 404 `not_found` and `space_do_runtime_marker_probe_missing`; SpaceDO capture `47497028629` had zero matching events. Added a staging-only, workflow-dispatch-only Cloudflare deployment-list query for `naelao-spaces-staging`; it reports only sanitized version IDs, percentages and timestamps and performs no writes. Query `47498607540` reports the latest Spaces version at 100%; no split deployment. Workflow-only deploy `47497899089` passed staging health 11/11; Spaces `e841c288-7796-4129-9f29-ed50c2ed5b42` at 08:15:43Z, Agents `bbe29f98-fd54-4ebb-90ce-2c6ab4e1754a` at 08:18:36Z. CI `47497899181` passed lint/typecheck; broader failures match baseline categories. `git diff --check` and structured evidence validation pass. **Ruling:** repeat one tiny owner-chat retry after the redeploy window — tests whether redeploying unchanged code changes the per-object marker behavior — cost if wrong: one additional minimal model call that settles no usage on immediate authority failure. **Next action:** after 08:23:36Z, paired captures and one tiny GLM retry; keep authority fail-closed.

**NQA-022 checkpoint — post-window correlated retry still unmarked (2026-12-05):** After the deployed DO update window, GLM 5.3 Flash run `1d468bb6-2b20-4b9f-adaa-6cd794a019b8` (session `e7db88ec-a538-4bf8-94fc-a91e0fc20f4f`, thread `dd345d01-9de8-438e-9a47-be1334d63ca3`, request `qa-d858f50d-34ee-4ac2-aca3-ecf3a1c3e972`) failed `group_authority_unavailable`, trace 0, assistant reply 0. Agent capture `47497028444` matched exact 404 `not_found`, stage `space_do_runtime_marker_probe_missing`; the same-session sentinel POST also returned no fixed DO marker. SpaceDO capture `47497028629` observed zero events. Read-only quota was daily 0/1M, weekly 1,884,187/2.5M, monthly 1,884,187/5M. No code behavior or authorization changed. `git diff --check` and evidence JSON/JSONL parsing pass. **Next action:** verify the staging `SPACE_DO` binding/runtime class path with a staging-only read-only diagnostic, then make a code change only if the failing boundary is identified. Do not spend another live-model call until then; keep group authority fail-closed.

**NQA-022 checkpoint — progress note synchronized (2026-12-05):** Updated `docs/quality/QA_PROGRESS.md` to reflect deployed commit `972cb0f1`, CI `47495992159`, staging health `47495995258`, and the latest correlated failed run/captures. `git diff --check` passed; no source or runtime behavior changed. **Next action:** after the Agents DO update window ends at 08:00:12Z, run paired staging captures and one tiny GLM retry if quota permits; classify the fixed marker before changing authorization behavior.

**NQA10 checkpoint — missing vs unknown probe marker deployed (2026-12-05):** Commit `972cb0f1` is deployed. CI `47495992159`: full-workspace TypeScript and lint passed; Agents authority diagnostics 5/5 and Spaces authority route tests 9/9 passed. The broad unit/contract/package/native/inventory job is red on unrelated repository baseline failures. Staging deploy `47495995258` succeeded; Spaces Worker `96ecfe3e-e58e-4ee6-a378-5fbc1b951a79` deployed at `07:52:17 UTC`, Agents Worker `776a3a8c-b6aa-41e2-845e-84322c158b1a` at `07:55:12 UTC`; health 11 checked, 0 failed. After both five-minute windows, capture paired logs and run one tiny GLM 5.3 Flash retry if quota permits. Previous correlated live attempt `413bae20-369f-434a-83b1-03a231d56d88` (session `5901925b-4576-46dc-8de0-ee382ae479f6`, thread `c7560dea-5055-409f-b695-850609ad0344`, request `qa-36f71778-5dba-42bd-9bc4-6f72c52d5ce9`) failed `group_authority_unavailable`, trace 0, no assistant reply; Agent tail `47495635651` correlated the original 404 at `space_do_runtime_marker_probe_missing`, SpaceDO tail `47495635680` had 0 events. Commit `972cb0f1` now distinguishes absent markers from unknown non-null markers without logging marker contents. `git diff --check`, JSON evidence and defects JSONL parsing passed before push. Evidence: `docs/quality/benchmarks/evidence/nqa22-same-session-probe-2026-12-05.json`. **Next action:** wait until `08:00:12 UTC` for the Agents DO update window, then paired staging captures and one tiny live retry; inspect the fixed stage before choosing a functional repair. Keep group authority fail-closed.

**NQA10 checkpoint — sentinel stage captured; original request still unmarked (2026-12-05):** Commit `1a296dfa` adds `space_do_authority_post_probe_matched` and `..._unmatched` to the sanitized Agents capture allowlist. Local workflow YAML/staging-gate checks, shell syntax, fixed-enum fixture, JSONL parsing, and `git diff --check` pass. CI `47489653194`: lint and full TypeScript pass; broad unit/contract/worker/native/inventory job remains red in the repository's known baseline categories. Staging deploy `47489653222` succeeded; Spaces version `56208475-a131-49d9-9de0-bb06fc889d92` at `06:37:35 UTC`; `/health/dependencies` reports 11 checked, 0 failed. After >5 minutes, live retry `c8849a8a-d262-4495-be90-77f82b5607d0` (session `eb719821-fe8f-43f0-ab58-02c79730d90a`, thread `2c947d54-92ad-47e2-b9ef-9854f7e82599`, request `qa-184f71a6-99dd-4fa9-bb2a-bbdd598bfb31`) again returned `group_authority_unavailable`, trace 0, no assistant reply; UI failed. GLM 5.3 Flash only; enqueue returned 202. Agent capture `47490887780` exactly matched the request and recorded downstream 404 `not_found` with stage `space_do_authority_post_probe_matched`: the original response had no DO marker, but the same stub's same POST authority route matched for the absent-session sentinel. SpaceDO capture `47490884753` again had 0 log events, so absence of logs is not evidence the handler was skipped. Read-only context-usage from the active test account showed daily 0/1M, weekly 1,884,187/2.5M, monthly 1,884,187/5M; no quota or account change. **Ruling:** probe the same exact session path with a harmless sentinel bot ID instead of an absent sentinel session — separates session-specific pre-dispatch/dispatch behavior while retaining a body-free, fixed-enum summary — cost if wrong: one extra read-only authority lookup after an already-failed 404. **Next action:** fetch/inspect remote changes, commit/push the same-session probe and focused test, and wait for CI/staging. The test asserts exact-session path, sentinel-only body, and request-ID propagation. Local Vitest is unavailable in this clone; `git diff --check` passes. After deployment, repeat a paired capture and one tiny retry only if quota allows.

# Naelao implementation queue

**NQA10 checkpoint — sentinel POST deployed; stale expectation fixed locally (2026-12-05):** Commit `14f8b9b5` is remote-verified; staging deployment `47487469885` succeeded, Spaces version `94a6c190-c92a-4456-a7d9-8ad71591b87e` at `06:12:45 UTC`. CI `47487469878` passes lint/full TypeScript and Agents diagnostics 5/5; six of seven Spaces authority route tests pass. The single failure expects the replaced GET-probe enum; the new implementation correctly emits `space_do_authority_post_probe_unmatched`. **Next action:** push this expectation correction with a queue checkpoint, verify focused CI/deploy, then after the updated Spaces deployment's five-minute window run paired captures and one tiny GLM retry.


**NQA10 checkpoint — JSON-string logs still absent; same-method probe prepared (2026-12-05):** Commit `43c3c403` deployed successfully as Spaces version `53d43e83-138b-4b73-bc35-4a25dff6a18e` at `05:57:56 UTC`; health 11/11. CI `47486261945` passes lint, full TypeScript and changed authority integration 6/6; known broad failures persist (root 376, contracts 2, package/worker 29, stale inventory). After >5 minutes and >10 seconds tail readiness, one tiny GLM retry `b3af73d8-45df-46bc-8394-b293dd704e28` (session `f3c77ece-869d-4add-be4b-152fb4849b9a`, thread `eef3bb0b-ac50-413c-9550-4fe21f294e3b`, request `qa-482fe2eb-8149-41ec-af4f-53cd8c47620c`) again failed pre-planner, trace 0, no assistant reply. Agent capture `47486918608` matched exact request with 404 `not_found`, `space_do_authority_unmarked_404_probe_unmatched`; SpaceDO capture `47486915931` had zero events even after switching diagnostics to JSON strings. Stats snapshot contained no numeric usage. The GET probe was only a method-mismatch catchall check. **Ruling:** replace it with a no-write sentinel POST to the same authority path; log only a fixed matched/unmatched/missing enum — directly checks the route branch while preserving fail-closed behavior — cost if wrong: transient per-object/runtime differences can remain. Local change adds three classification outcomes plus SpaceDO and Agents regression tests; **Next action:** run `git diff --check`, commit/push, inspect CI and staging, then after the Spaces deploy's five-minute window pair captures with one tiny GLM retry.


**NQA10 checkpoint — correlated retry; SpaceDO events still absent (2026-12-05):** Capture parser commit `ba67c47d` is remote-verified. CI `47485108747` passes lint and full TypeScript; broad unit/integration is red on established schema/reasoner/scheduled-job/auth/inventory categories, contracts 2/178 fail, and package/worker 29 fail/5,411 pass/7 skipped. Staging deploy `47485108744` succeeded; health 11/11; Spaces version `ad8e157b-fe80-46be-88e9-f921a359bc4e` at `05:44:09 UTC`. After >5 minutes and >10 seconds tail readiness, one tiny GLM 5.3 Flash retry `73c2d911-e30e-49bd-bdea-f2762209c9f6` (session `fcb15416-3c47-4b45-8564-8c0cabded32e`, thread `aa7fd456-0094-44e3-b0b5-1d3b14c91e41`, request `qa-25a24a47-68e7-4a15-8303-fd0967e730e5`) again failed pre-planner: `group_authority_unavailable`, trace 0, assistant reply 0, UI failed; response 202 only indicates enqueue. Agent capture `47485873277` exactly matched the request and reported downstream 404 `not_found`, stage `space_do_authority_unmarked_404_probe_unmatched`; structured SpaceDO capture `47485870400` had zero events. Numeric usage was not visible in the run snapshot. Source comparison: Agent diagnostic is JSON-stringified; SpaceDO diagnostic passes an object to `console.info`. **Ruling:** encode the two SpaceDO diagnostics as JSON strings and assert parsed JSON in the route integration test — aligns with the proven Agent capture encoding without adding fields — cost if wrong: absent events may be a runtime/tail visibility issue. Current local change passes `git diff --check`; no local Vitest installation. **Next action:** commit/push this narrow log-encoding/test slice; inspect CI and staging; after the new DO deploy's five-minute window, repeat one paired capture and tiny retry. If SpaceDO remains empty while Agent correlates, add a separately sanitized Hono entry/exit marker to isolate service dispatch versus DO logging. Keep authority fail-closed; no quota/account changes or production activity.


**NQA10 checkpoint — structured-log parser replaces string grep (2026-12-05):** Paired post-window captures `47484517341` (SpaceDO) and `47484519847` (Agents) ran after the 5-minute window and after a 10-second tail readiness delay. The Agent capture matched request `qa-85a0999f-d4db-423b-9bc9-91e136eef0df` and recorded downstream 404 `not_found`, stage `space_do_authority_unmarked_404_probe_unmatched`; the SpaceDO capture still had zero events. Cloudflare documents that `wrangler tail` includes Durable Object console/exception logs ([official DO troubleshooting](https://developers.cloudflare.com/durable-objects/observability/troubleshooting/)), so the empty capture may result from the log object's structured shape not being serialized as a literal event substring; it is not yet evidence the DO handler was skipped. The workflow now parses the structured tail JSON incrementally in memory and writes only allowlisted event/request/status/duration fields; raw tail messages are never written or uploaded. Nested structured-log fixture, sanitizer assertions, YAML parse, `bash -n`, Node syntax and `git diff --check` pass. **Next action:** commit/push this capture-only correction, inspect CI/deploy, wait five minutes after any Spaces deployment, start both captures and wait 10 seconds after tail activation, then make one small GLM retry. If parsed SpaceDO events remain absent while the Agent event correlates, add independent Hono before/after dispatch markers to distinguish DO log visibility from DO invocation.

**NQA10 checkpoint — local-side event filter deployed (2026-12-05):** Commit `79a7b8f8` is remote-verified. The staging capture no longer uses Wrangler's server-side search; it pipes tail JSON through a local exact-prefix grep and only then stores matching lines for the structured whitelist sanitizer. A local fixture with extra `user_id`/`session_id` fields confirmed the artifact excludes them; YAML parse, `bash -n`, Node syntax and `git diff --check` pass. CI `47483669343`: lint and full TypeScript pass; authority integration suite 6/6; known broad failures remain (root 376, cross-layer 2, package/worker 29, native Node 1, quality inventory drift; conformance passed 4/4). Staging deployment `47483669227` succeeded, health checked 11/11, Spaces version `7a50dfd4-f131-4dca-920c-1696dfd2f19a` deployed at `05:29:14 UTC`. **Next action:** wait until after `05:34:14 UTC`, start paired sanitized captures, wait 10 seconds after both tail steps show active, then submit one tiny GLM prompt and check exact request ID against both results. No production or quota changes.

**NQA10 checkpoint — post-window SpaceDO capture still empty (2026-12-05):** After the five-minute deferred-update window, retry `0c450176-cd0f-4101-aa61-73526bde38f0` (session `57c66f64-26db-48a3-84c4-f0f328448d89`, thread `afa90809-f280-4fd1-9813-89c793243b4f`, request `qa-fe6ea708-f412-4522-8061-aaaf5b6c3e0b`) still failed with zero trace and no assistant reply. Capture runs `47483295083` (SpaceDO) and `47483298558` (Agents) both completed with zero matching events, despite active capture steps; no correlated handler log was observed. This could mean no current DO handler invocation or an issue with Wrangler's server-side filter/log serialization. **Ruling:** remove Wrangler-side filtering and retain only raw lines containing the fixed authority event prefix on the ephemeral runner before structured allowlist sanitization — distinguishes server-filter behavior from absent events while never uploading raw lines; cost if wrong: no event may still reflect Worker/DO log delivery limitations. **Next action:** validate the local filter/sanitizer, commit/push the capture-only change, then after CI (no code deploy needed) repeat one paired capture with an explicit 10-second readiness delay before the tiny staging prompt. Do not infer a missing handler until the local-side filter is tried.

**NQA10 checkpoint — boundary instrumentation deployed; first log window was early (2026-12-05):** Commit `5d8aafd8` is pushed. CI `47482189626`: lint and full TypeScript pass; updated authority route integration suite passes 6/6. Broad failures persist: root 376 failed/3,024 passed; cross-layer 2 failed/176 passed; package/worker 30 failed/5,410 passed/7 skipped; native Node 1 failed/60 passed; conformance 4/4 passed; quality inventory stale. Staging deploy `47482189677` passed Workers, Pages and `/health/dependencies` (`ok=true`, 11 checked). It deployed Spaces Worker version `d82ce9e8-f44e-4599-95ce-e20b4777f3f9` at `05:13:21.860 UTC`. Retry `ff42c1e1-9376-4047-b1f9-63ca4874d8a2` (session `abcd7efb-033a-46e5-ab55-9b47a22ab285`, thread `d72238ca-6743-46f9-b341-36be35a94da8`, request `qa-4a82460c-8528-4ea5-ae2d-cb56174f2a5f`) still failed pre-planner, zero trace/no assistant. Agent capture `47482930757` matched a 404 `not_found`, stage `space_do_authority_unmarked_404_probe_unmatched`. SpaceDO capture `47482928369` returned zero events, but it ran `05:16:08–05:17:38 UTC`, less than five minutes after the Spaces deployment; it cannot yet establish whether deferred DO code update explains the missing new logs. **Ruling:** repeat once after the full five-minute code-update window — avoids diagnosing a newly deployed DO from a potentially old object version; cost if wrong: one additional bounded staging capture and tiny failed run. **Next action:** dispatch both sanitized captures and one tiny GLM 5.3 Flash retry now that the window has elapsed, compare exact request IDs, then follow the observed boundary without weakening authorization.

**NQA10 checkpoint — SpaceDO boundary evidence instrumentation drafted (2026-12-05):** Added only fixed `space_do_group_workspace_authority_started` / `finished` events with a regex-validated request ID, numeric response status and bounded duration; the test asserts the log allowlist contains no session, user or body fields. Added a `workflow_dispatch`-only staging tail that uploads only sanitized event/request/status/duration summaries, never raw tail logs. Validation to date: `git diff --check`, workflow YAML parse and extracted Node capture-script syntax check pass. No local dependency install was attempted; focused unit/type checks are delegated to CI. **Next action:** inspect the complete diff and pointer docs, then commit/push this isolated evidence slice; inspect focused CI and staging deployment before launching the bounded capture and at most one tiny GLM call.

**NQA10 checkpoint — observational probe enum deployed; failure correlated again (2026-12-05):** Commit `025ba52d` is pushed and remote-verified. It renames the stage to `space_do_authority_unmarked_404_probe_unmatched`, updates sanitizer/workflow allowlists and tests, and removes unsupported runtime-version claims. `git diff --check` and workflow YAML parsing pass. CI `47480795461`: lint and full TypeScript pass; focused `group-workspace-authority-route.test.ts` 6/6 and Agents diagnostic suite 5/5 pass. Broad suites remain red: root unit/integration 376 failed/3,024 passed; cross-layer contracts 2 failed/176 passed; package/worker 29 failed/5,411 passed/7 skipped; native Node 1 failed/60 passed; conformance 4/4 passed; quality inventory is stale. Staging deploy `47480795470` succeeded through schema checks, Workers, Pages and health probe. The live GLM 5.3 Flash run `7ff527ba-c66f-4be9-88fa-d101e850bf8b` (session `e851ec27-f9f4-4d23-9889-902a43926784`, thread `01e0c104-1577-448e-8a2f-11a9773d3ba0`, request `qa-5522f246-a00a-488e-8485-4fced841e0fd`) again ended `failed` with `group_authority_unavailable`, zero trace steps and no assistant message. Capture `47481525459` matched that request: downstream 404 `not_found`, stage `space_do_authority_unmarked_404_probe_unmatched`; thus the follow-up GET returned the `unmatched` marker, while the original POST remains unmarked. No root cause is established. **Ruling:** add fixed, request-correlated entry/exit events inside the exact SpaceDO authority handler and capture them via a read-only staging-only workflow — distinguishes handler reachability from a downstream response without logging tenant/user/session/body data; cost if wrong: another staging deploy/capture may still leave the platform boundary ambiguous. **Next action:** add the sanitized DO entry/exit events and tests plus a `workflow_dispatch`-only log capture that emits only event, request ID, status and timing; then run focused CI, push, deploy staging, and make one bounded captured tiny GLM retry. Keep access fail-closed and do not change quota or create accounts.

## Paused task — QA plan and D-048 provider reasoning metadata fix

The bots/groups plan implementation is complete and staging-deployed. Host-funded group-pool and cross-owner billing acceptance is blocked on an authorized second staging owner and natural quota; P7.2.3 has the same identity gate. P7.3.2's historical 500 correlation is blocked on authenticated builder access or request-correlated read-only staging logs; no auth bypass or extra account. See `docs/quality/benchmarks/evidence/p732-space-read-correlation-2026-12-05.json`.

NQA-022's remaining runtime-boundary diagnosis is blocked on request-correlated evidence; keep it parked and authorization fail-closed. D-032 is closed: commits `94fc81f4`, `4c82bc50`, `15684229`; CI `47511180730` passes all four targeted Knowledge suites, and staging deploy `47511180725` passes health 11/11. D-048 is fixed in `eccfe6fc`, `9d37967a`, `ab9b2953`, `f825aa43`, and `d1c9a441`: opaque same-model reasoning context is replayed only with protocol-complete tool results for one validated execution; ambiguous parallel turns are omitted; indexed stream blocks are ordered deterministically and unkeyed fragments remain distinct. CI `47517357802` passes lint, full TypeScript, and focused Agents suites (stream 11/11, reasoner replay 2/2, context budget 4/4); staging deploy `47517357762` passes health 11/11. Aggregate CI remains red on baseline root/contract/package-worker failures and stale generated quality inventory. No live model call was made. The QA plan's remaining D-024/D-025 billing evidence, D-033/D-034 production release, D-035 message-consumption, D-045 two-Space acceptance, and NQA-022/D-047 authority diagnosis remain blocked on provider evidence, production approval, or already-authorized test identities.

**Ruling:** pause QA at its documented access/provider blockers and advance to Managed Providers MS-51 closeout — MS-51 itself records the missing activation preview and retry UI as code-only work, while the QA items require external evidence or authorization — cost if wrong: a useful QA follow-up is delayed until its real prerequisite becomes available.

## Completed task — MS-52: runtime-profile preview and safe recovery

The existing Managed, Providers and AgentPort plan's MS-51 runtime-profile work is implemented behind `TEMPLATE_RUNTIME_PROFILE_ENABLED`. MS-52 completed the missing Shell activation preview and `retry_required` recovery UI without enabling the flag or building/approving an image. The preview renders profile, size, required/optional status, plan floor, and hourly credit estimate. Activation outcomes persist per Project in the result view. Recovery compares the current profile and image before writing with the observed version; it never replays template activation. Existing authorization and plan/image checks remain authoritative.

**Ruling:** make recovery an explicit per-Project retry against the existing owner profile route, after a fresh GET and exact-match check — handles ambiguous network outcomes without repeating template side effects or overwriting a newer owner choice — cost if wrong: the owner may need to refresh and retry after a version conflict.

**Checkpoint:** implementation commit `e42a1e77` initially omitted existing Shell API imports; corrected in `75225586`. The restored-import checkpoint passed full TypeScript and lint; Spaces runtime-profile tests 11/11, staging deployment and health succeeded, and browser matrix passed 4/4. Added a focused Shell recovery test to CI in `8c45b4b0`. CI `47521545127` passes TypeScript and lint; focused recovery tests pass 3/3, Spaces runtime-profile tests pass 11/11, and conformance passes 4/4. Broad suites remain red: repository unit/integration 376 failures / 3,025 passes, cross-layer contract tests 2 failed files / 15 passed, packages/workers 19 failures / 5,437 passes / 7 skipped, native Node 1 failure / 60 passes, and generated quality inventory drift. The failures are outside the changed suites; no causal link to MS-52 was found. Staging deploy `47521545124` succeeds for Workers, Shell and dashboard; `/health/dependencies` reports 11 checked, 0 failed. Browser matrix `47520558143` passed 4/4 against the same feature code. **Code task complete.** `TEMPLATE_RUNTIME_PROFILE_ENABLED` stays off; live image build/approval remains blocked on its approved pipeline. No live model call, account, quota or production changes.

## Paused task — NQA10 staging browser acceptance follow-up

**NQA10 checkpoint — correlated probe result and observational enum correction (2026-12-05):** The post-deploy browser run `ccb2f123-26d8-49d2-904a-ae7d8458b8a9` (session `ee57fae3-c0a3-418a-b688-e2bed1876cb1`, thread `f3ddc08c-0c70-4a8c-a4a2-d363f6b97cd9`, request `qa-97728006-6b9b-43bc-8517-103b8600f6b2`) used GLM 5.3 Flash and again failed with `group_authority_unavailable`: HTTP 202 enqueue, terminal run failed, trace 200 with zero steps, no assistant message, UI shows failed; elapsed 19.1s. Daily plan usage remains 0/1M. Sanitized capture run `47480257846` matched the exact request ID; it records the original downstream 404 `not_found` with stage `space_do_response_marker_missing_current_runtime`. The follow-up GET on the same namespace stub returned an explicit `unmatched` route marker. This proves only that the stub emitted that marker for the later GET; it does not prove which code version handled the preceding POST. **Ruling:** rename the enum to `space_do_authority_unmarked_404_probe_unmatched` and describe only the follow-up observation — avoids a claim about runtime version unsupported by evidence; cost if wrong: another targeted diagnostic may be needed. The source comment and focused test now state this limit. **Next action:** run `git diff --check`, YAML parsing and focused CI validation, then commit/push this correction; inspect CI and staging deployment before one bounded capture and at most one tiny GLM 5.3 Flash retry. Keep authority fail-closed and do not alter quota or create accounts.

**NQA10 checkpoint — Hono stage confirmed, SpaceDO 404 persists (2026-12-05):** Checkpoint `700b4528` passed TypeScript, lint, and the new Agents diagnostic test (5/5), and deployed successfully to staging (`47474425984`). Broad CI remains red: root tests 376 failed/3,024 passed; cross-layer contracts 2 failed/176 passed; package/worker 30 failed/5,409 passed/7 skipped; quality inventory drift; conformance 4/4 passed. Two exact-request-ID tiny GLM 5.3 Flash runs reproduced `group_authority_unavailable` before planner work: run `920a9e98-70d3-4c48-b4a9-df28242316dc` / session `bab0fe45-d4a8-43ea-9063-0ac081e4bd57` / thread `504c46f9-f8df-44c5-b310-3cf1346f0305` / request `qa-38044a31-f374-4350-b666-220c91006663`; and run `287c86f6-64ea-440b-a9ea-7cb1222cc7e5` / session `710906dc-acb5-4902-ab30-3639fb57d8b9` / thread `4083cec6-914f-4877-a98b-baa5fb915886` / request `qa-caed1f31-d188-4b06-bebc-7dd269b841c1`. Both are terminal `failed`, have zero trace steps and no assistant message. Capture `47476782612` exactly matched the second request and reports 404 `not_found`, stage `downstream_error_unclassified`. The explicit stage value proves the Spaces Hono route ran and labeled an unmarked downstream response; this rules out a missing Hono stage header for the correlated call, but does not identify why the SpaceDO response lacked its expected marker. Capture `47475892788` missed the first request because its tail subscription was not ready; the second run waited for the capture to start. **Ruling:** a queued HTTP 202, the prompt text, and a transient “OK” substring do not count as success — require terminal run status plus an assistant message tied to that run; cost if wrong: a false pass could hide a still-broken chat. The corrected monitor confirmed both failures. The failed-chat reload also shows `Messages 1` and `Last run —`, tracked under NQA-004. Usage displays the shared-organization explanation and 0/1M today, 1.9M/2.5M week, 1.9M/5M month; no quota refusal occurred. **Next action:** inspect the actual `SPACE_DO` binding/namespace ID and deployed DO class handling the internal forwarded path, plus all 404 return paths that can bypass route markers. Add a focused regression for the evidence-backed cause, then deploy and rerun the bounded capture before any further model call. Keep authority fail-closed; do not change quota or create accounts.

**NQA10 checkpoint — exact route/config audit (2026-12-05):** Read-only review confirms Agents binds `SPACES_WORKER` to `naelao-spaces-staging`; Spaces binds `SPACE_DO` to `SpaceDO`; `spaceDoStub` hashes exactly the `(tenant_id, space_id)` tuple; and the Hono handler forwards the exact encoded `/sessions/:sessionId/group-workspace-authority` POST. In current source, body-read failures before diagnostic setup are only 400/413; the session-owner 404, exact resolver, and catchall mark their responses. The current resolver returns HTTP 200 `{data:{is_group:false}}` when the session is absent or is an owner chat, so current route logic does not explain the observed unmarked 404. Deploy logs record the Spaces Worker version but do not identify the SpaceDO code version servicing a particular RPC. **Ruling:** don’t change authority behavior based on a status-only diagnosis — cost if wrong: fail-open workspace access or a misleading fix. **Next:** add a read-only same-instance marker probe that distinguishes an old/unexpected DO runtime from an unmarked response on the current route, with focused tests; deploy staging and use one tiny GLM retry only after the probe is ready. Keep the existing fail-closed authority response.

**NQA10 checkpoint — exact staging correlation verified (2026-12-05):** Commit `c28cc3da` deployed successfully to staging (`47469991228`); CI lint and full workspace TypeScript passed. New root route coverage passed 2/2, Agents workflow correlation tests passed within `run-route-agent-do-key.test.ts` (14/14); conformance passed. Broad CI remains red in existing categories: repository tests 376 failed/3,023 passed; cross-layer contracts 2 failed/15 passed; package/worker tests 29 failed/829 passed; quality inventory check failed. The bounded capture workflow `47470896957` overlapped GLM 5.3 Flash UI run `57e59452-9d23-4234-bf46-22b4852c08f3`, session `606fe803-4f4e-42de-8dd4-d30a70d30542`, thread `3e14f6b3-b106-409a-aea0-3fc28a56e6f9`. Browser supplied request `qa-b4cbe4e6-c830-496f-b335-ead6ca51fcf3`; router returned that same ID; Agents capture recorded the same ID with HTTP 404 `not_found`, stage `downstream_error_unclassified`. Run status is `failed` with `group_authority_unavailable`, trace length 0; the assistant did not complete. Daily plan usage stayed at 0/1M. **Ruling:** request correlation is fixed, but keep authority fail-closed because a matching unmarked 404 still does not prove which runtime boundary emitted it — cost if wrong: another bounded staging deploy/retry while the source remains unresolved. **Next action:** inspect SpaceDO binding/version and every possible unmarked-return path for this route, including runtime deployment state, add a targeted diagnostic/test only where evidence supports it, then deploy and validate a bounded staging retry. Do not send another live prompt until the investigation identifies a concrete candidate fix.

**NQA10 checkpoint — SpaceDO path-shape probe and integrated route test (2026-12-05):** Read-only source review confirms `SpaceDO.fetch` returns 400/413 before route markers on body-read failures; its exact authority POST returns a marked response; the session-owner 404 is marked; and its catchall 404 is marked. The Spaces Hono route constructs `/sessions/<encoded-session-id>/group-workspace-authority` and preserves the DO marker. Deployment `47469991228` reports Spaces Worker version `d7aaa754-e120-405f-98b0-564c29900552` at 02:54:54Z; the browser screenshot for the correlated failed request is timestamped 03:02:32Z, 458 seconds later. Wrangler config/deploy command specify no override to Durable Object code-update mode; Cloudflare documents a default deferred update capped at 300 seconds ([code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)). **Ruling:** do not attribute the missing marker to the normal deferred-update window or change authority behavior without evidence — the captured call was beyond the documented default window, although a script version still does not prove which class code handled that request; cost if wrong: runtime skew may be missed and one more diagnostic deploy/retry is needed. Checkpoint `eaf84576` was deployed to staging successfully (`47473535621`). Focused tests passed in CI: Agent diagnostics 4/4, SpaceDO group-thread tests 22/22, real Spaces Hono + SpaceDO integration 5/5; TypeScript and lint passed. Broad CI remains red with recorded repository baseline categories: root unit/integration 376 failed/3,024 passed, cross-layer contracts 2 failed/176 passed, package/worker 29 failed/5,409 passed/7 skipped; conformance 4/4 passed. No local dependency install was performed. A follow-up now distinguishes a missing/unrecognized Spaces stage header from an explicit `downstream_error_unclassified` value using fixed enums only. **Next action:** validate and push that narrow classifier/test/artifact slice, inspect its focused CI and staging deployment, then dispatch the sanitized capture and only afterward retry one tiny GLM 5.3 Flash owner chat. Keep NQA-022 open and fail-closed until correlated evidence identifies the failing boundary.

**NQA10 checkpoint — preserve missing stage-header evidence (2026-12-05):** Independent review confirmed that Agents currently converts both a missing `x-naelao-authority-stage` header and the explicit value `downstream_error_unclassified` into the same log enum. Therefore the exact-correlated 404 does not establish whether the Spaces Hono handler ran; the previously described DO-only interpretation was too narrow. **Ruling:** add separate constant enums for a missing versus unrecognized Spaces stage header, while preserving explicit `downstream_error_unclassified` — retains enough boundary evidence without logging arbitrary headers or paths; cost if wrong: one additional deploy/capture may still be needed if a proxy strips response headers. The local follow-up adds both cases to the Agents sanitizer and bounded staging artifact allowlist. `git diff --check` and YAML parsing pass locally; no local dependency install was attempted. **Next action:** commit and push this narrow log-classification correction, inspect its focused CI and staging deployment, then dispatch the sanitized capture and only afterward retry one tiny GLM 5.3 Flash owner chat. Keep the request fail-closed.

**NQA10 checkpoint — async correlation propagated (2026-12-05):** Source review located the missing links: `/agent/run` did not include its request ID in `AgentTaskWorkflow` params; the workflow internal POST omitted `x-request-id`; and `/internal/tasks/:taskId/run` called the Agent DO without `getAgentDO` request-ID wrapping. The change carries the middleware-validated ID through all three hops. Added worker coverage for workflow-header validation and root route coverage proving the incoming ID reaches the Agent DO. Local `git diff --check` passes. Local focused tests are blocked because `pnpm exec` attempted dependency resolution in this clone without `node_modules`; it was interrupted immediately, no installation completed and no dependency directories were created. **Ruling:** forward only IDs matching the shared middleware 1–128 character allowlist — adds observability without changing authorization; cost if wrong: the ID may still not identify which downstream request returned the 404. **Next action:** commit/push this code and test slice, inspect CI and staging deploy, then make one tiny GLM 5.3 Flash run with the staging capture active and compare exact request IDs before changing authority behavior.

**NQA10 checkpoint — staging authority failure remains uncorrelated (2026-12-05):** The latest deploy at `3b24f99a` succeeded (`47465694273`); CI lint and workspace TypeScript passed. Focused diagnostics passed: Agents authority sanitizer 4/4, Spaces forwarding 3/3, SpaceDO group threads 22/22. Broad CI remains red: repository tests 376 failed/3,023 passed; contracts 2/178; package/worker 29 failed/5,405 passed/7 skipped; conformance 4/4. A real UI run on GLM 5.3 Flash, `a752dcda-4af3-4fa0-a0c5-ee3e58ab7375` (session `416b3ba6-200d-4d93-8669-8703c4a66fc7`, thread `c5f53a62-c4ff-4045-9c5d-5ba6bd1f9f0b`), failed with `group_authority_unavailable`; trace length 0. Capture `47467978902` overlapped it but recorded a different request ID (`9ccf9b90-38d2-4303-a5cd-9276942c5947`), so its unclassified 404 is not attributable to this run. A second UI run `4dfd50c6-da7b-4563-a766-555295d32465` (session `35cc333f-4379-4d56-8dbe-12aa8f467c65`, thread `e8a538b5-ee6d-4fb5-a4cc-ba08df742702`) failed the same way with no trace. The browser supplied request ID `d87ab843-07a6-4683-8f4f-0054a05e06fb`, but the run error contained UUID `c159f239-5d16-4d13-89ca-f3c60b384ce3`; capture `47468717791` instead recorded `8aacfe4f-b1da-4887-afc8-9e824be3230e`, again an unrelated unclassified 404. Both failed runs had zero daily LLM usage; no quota was changed. **Ruling:** keep authorization fail-closed and do not change SpaceDO dispatch based on either captured 404 — neither event correlates to the run — cost if wrong: one additional staging deployment and tiny retry before identifying the actual route. **Next action:** trace request-ID propagation through `AgentTaskWorkflow` and its internal task dispatch, add focused correlation coverage, then deploy staging and run one tiny UI case with its ID observable end-to-end. Do not spend more live-model calls until correlation is fixed.

**NQA10 checkpoint — route-stage classifier corrected (2026-12-05):** Commit `02a8c074` is pushed. Staging deployment `47461879241` succeeded, including Workers, Pages and health probe; `naelao-spaces-staging` deployed as `8baab89f-367a-47c7-b05a-7aae2a060ed7`, Agents as `c5e35045-d2c2-4688-8f14-e679cb0bb2d3`. CI `47461879248` passed lint and workspace TypeScript; the new Hono forwarding test passed 2/2 and the existing SpaceDO group-thread suite passed 22/22. Existing broad suites remain red: repository tests 376 failed/3,023 passed, contracts 2/178 failed, package/worker tests 29 failed/5,404 passed/7 skipped; conformance 4/4 passed. One post-deploy owner-chat attempt on the existing QA account failed before a planner response (session `5b2f734b-200d-4d93-8669-8703c4a66fc7`, thread `d958b3f5-1b54-4bc1-8b70-5856aa2bac6c`; the browser driver did not retain this attempt's run ID). Capture `47464564107` recorded request `beaeff64-12ca-46de-a5ca-c74b3fc0c3da`, 404 `not_found`, stage `space_do_route_unmatched`. **Correction:** that stage was inferred from an unmarked 404 by `workers/spaces/src/index.ts`; it did not prove the SpaceDO catchall ran. The new code now classifies unmarked 404s as `downstream_error_unclassified`, marks the SpaceDO's explicit catchall as `unmatched`, and separately marks its session-owner pre-dispatch guard. The Hono test now distinguishes explicit and absent markers; the SpaceDO test asserts catchall/owner-guard markers. Authorization remains fail-closed. `git diff --check` is the local gate; the environment has no installed dependency tree and installs remain skipped. **Next action:** validate the documentation/JSONL and diff, commit and push this corrected attribution plus focused tests, then inspect CI and staging deploy. After deploy, make at most one tiny GLM 5.3 Flash owner-chat attempt with capture active and retain the singular `/agent/run` response ID; inspect the explicit stage marker before changing runtime dispatch.

**Superseded NQA10 checkpoint — initial route attribution (2026-12-05):** The prior checkpoint interpreted a bare downstream 404 as `space_do_route_unmatched`. That was an inference from the HTTP status and missing marker, not proof that the SpaceDO catchall handled the request. The live 404 evidence remains valid; the route-stage conclusion has been corrected above. Captures `47459301763` and `47460426427` were timing misses because their prompt messages arrived after their 90-second windows; the first browser attempt also did not complete its `/agent/run` request.

**NQA10 checkpoint — J1.4 hydration evidence (2026-12-04, browser run `47443047286`, diagnostic commit `5869e6fe`):** Staging deploy `47443047298` succeeded; `/health/dependencies` returned `{"ok":true,"checked":11,"failed":0}`. All four browser shards failed J1.4. Desktop and mobile Chromium never received the Builder reset POST and timed out; tablet/WebKit retries show the request can return the generic 200 even though the reset-email fixture has no accepted email. Tablet's first route wait observed the browser still on `/login`, then the retry passed through the request but the mail lookup was 404. The controlled Builder form was filled immediately after `DOMContentLoaded`, without waiting for dashboard hydration. If it submitted before React state was wired, a blank value would still receive the deliberately neutral 200 response and produce no email. This is a credible test-harness cause, not yet proven. J2.1 also failed first attempt on tablet and mobile WebKit: authenticated membership reads repeatedly returned the new Space ID, yet the page remained `/spaces`; route instrumentation did not observe a `/new` navigation. Desktop/mobile Chromium passed J2.1. J1.5 retained a mobile-WebKit navigation interruption to `/new`. **Ruling:** add a client-hydration wait before filling the controlled Builder form, and cap request/route waits at 15 seconds with sanitized diagnostics — prevents silent blank submissions and multi-minute retry cycles without changing account enumeration behavior — cost if wrong: the residual failure may be a dashboard hydration defect rather than test timing. **Next action:** run `git diff --check`, commit/push this focused browser-test change and queue update, rerun the four browser projects, and use the response plus email-fixture status to verify the cause. Keep J2.1 authorization guards unchanged until its create-response/redirect sequence is isolated.

**NQA10 checkpoint — first-attempt J1.4 reset-request failure (2026-12-04, run `47441402905`, commit `c623d5dd`):** Staging deployment `47441402935` completed successfully. All four browser shards fail J1.4 in the Builder reset-request UI: after clicking “Send reset link,” the neutral confirmation never renders. The Product reset journeys and the other matrix cases proceed; J2.2–J2.4 passed in the desktop shard. This is now a reproducible browser-level symptom, but the failure boundary is not yet known: the API call may fail, the UI may not submit it, or the response may not drive state. Added narrowly scoped diagnostics for the reset request's HTTP status/body and browser errors; the response is expected to contain only the generic neutral message. **Ruling:** capture the request/response and browser error evidence before changing the dashboard or auth API — the constant-response flow intentionally hides account existence, and bypassing it would weaken the reset contract — cost if wrong: one extra staging matrix to isolate a simple client-state defect. `git diff --check` is required before pushing the diagnostics. **Next action:** rerun the browser matrix and use the captured request status/body to identify whether a dashboard, API bridge, or service issue is responsible; report the exact browser run and test case.

**NQA10 checkpoint — browser matrix `47439397977` (2026-12-04, commit `5cbc1e6f`):** All four projects eventually passed, but the matrix is not clean on first attempt. Desktop Chromium: 8 passed/1 skipped; mobile Chromium: 9 passed; tablet: 6 passed/2 flaky/1 skipped; mobile WebKit: 6 passed/3 flaky. J1.4's reset-link replay fix clears the former form-state failure; WebKit and tablet still had first-attempt 120-second timeouts because the Builder login remained at `/login` after clicking “Forgot password?”, then passed on retry. J1.5 still had one WebKit navigation interruption: Settings navigation started while the app was redirecting to `/new`. J2.1's membership API returned the created active Space, yet first attempts in tablet and WebKit ended at `/spaces`; tablet captured no page-level membership response, while WebKit captured a 200 response containing the new Space. Both passed on retry. The evidence does not yet identify whether the layout or compatibility route is responsible. Follow-up tests now wait for hydrated Builder navigation and rendered invitation destinations, and J2.1 records each page membership response as status + IDs only, request failures and sanitized route history. Staging deploy `47439398009` succeeds; health is `{"ok":true,"checked":11,"failed":0}`. CI `47439398078` passes lint and workspace typecheck; broad unit/integration tests fail on existing reasoner, stale D1 fixture and other baseline failures. **Ruling:** do not change membership guards until we distinguish the layout roster read from the compatibility-page read — both enforce authorization, and skipping either could route a non-member into another Space — cost if wrong: a real route race remains unresolved. **Next action:** commit/push the diagnostic and readiness-wait adjustments, then inspect the four-project first-attempt matrix and only make a product change if request and route evidence identifies the stale redirect source.

**NQA10 follow-up — reset replay and route diagnostics (2026-12-04, local):** Browser matrix `47436358033` confirms J2.3 passes on all four projects after the navigation-wait changes. J1.4 still fails on all four projects because the Builder test submits a consumed reset URL in the same React page that still has `resetDone=true`; the failure is in test setup before the expected server rejection. J2.1 fails on tablet and mobile WebKit: the separate authenticated membership read includes the new active Space, but the Shell stays at `/spaces`; CI has no browser-origin membership response or console evidence, so the product cause is unconfirmed. J1.5 failed on mobile WebKit after sign-in briefly navigated to `/spaces` and then redirected to the seeded `/new` route while the test navigated to Settings. The browser tests now reopen a consumed Builder link in a fresh page, await the intended settled route in the invitation flow, and capture sanitized browser `my-spaces` status/IDs for J2.1. `git diff --check` passes; local Playwright dependencies are absent, so no installation was attempted. **Ruling:** test replayed one-time reset links in a fresh page, matching an actual email-link replay and avoiding stale React state — cost if wrong: the test may miss a same-page user retry experience. **Ruling:** require the specific final route for each invitation login and capture the page’s own membership response before changing app behavior — prevents route timing from masquerading as a product failure and preserves evidence — cost if wrong: a valid alternative route or non-JSON response could need explicit test handling. **Next action:** push the test-only diagnostic correction, inspect browser run and staging health, then fix any confirmed route or membership defect from the captured evidence.


**NQA10 follow-up — remove the remaining pending-request gate (2026-12-04, commit `d0417c34`):** Browser matrix `47435422375` was canceled before yielding a summary. Reviewing the controlled J2.3 sequence found a second `networkidle` wait after switching to Space B: Space A's projects request intentionally remains pending until after the second bot list is rendered, so this later `/new` wait would also deadlock. Replaced it with a URL assertion that does not await network idleness. Staging deploy `47435422425` is still running; the preceding CI run `47435422476` passes lint and TypeScript while the repository-wide tests are pending. **Ruling:** in J2.3, wait only for the route and rendered state while the stale request is held — network idle cannot occur by design — cost if wrong: a test might move forward before unrelated data settles, so the UI assertions after releasing the controlled response remain required. **Next action:** run `git diff --check`, commit/push the route-wait correction, then rerun all four browser shards and inspect first-attempt results.

**NQA10 follow-up — navigation-wait deadlock (2026-12-04, commit `e884d8d5`):** Staging deployment `47433896744` succeeded and health returned `{"ok":true,"checked":11,"failed":0}`. CI `47433896829` passed lint and TypeScript but failed in the known broad repository unit/integration and quality-inventory checks. Browser run `47433896870` did not produce a test summary: all four shards remained in J2.3 beyond the previous run duration. Inspection found a test-harness deadlock: J2.3 purposely holds the stale Space A projects request, while the new Bots-navigation helper waited for `networkidle` before it could release that request. The browser workflow was canceled after this bounded hang. **Ruling:** wait for the expected Bots URL without requiring network idle when a journey deliberately holds requests open — a network-idle gate deadlocks the stale-response assertion — cost if wrong: the page may still have unrelated requests pending, so the test must assert the rendered state after releasing the controlled response. The test now uses an eventual URL assertion; the in-flight comment corrections make no behavioral change. `git diff --check` is next, followed by a pushed correction and a fresh four-shard run. No model calls or production actions.

**NQA10 browser matrix follow-up (2026-12-04, pushed base `bdc3fd62`, browser run `47431346829`):** Staging deploy `47431346545` completed and its health probe returned `{"ok":true,"checked":11,"failed":0}`. Lint and full TypeScript passed in CI `47431346695`; repository unit/integration suites and generated quality-inventory validation remain red in the established broad baseline categories. All four browser shards completed: desktop Chromium 8 passed/1 intentional skip; mobile Chromium 9 passed; tablet 5 passed/3 flaky/1 intentional skip; mobile WebKit 5 passed/4 flaky. J2.1 showed the newly created membership on a direct read, but a stale membership roster could still route `/spaces` instead of `/new`; J2.3's direct `goto` to `/bots` raced the Shell's delayed compatibility redirect; J1.4 reset and J1.5 invitation email links interrupted prior route transitions on tablet/WebKit. The local follow-up uses no-store for live membership/authorization reads, enters Bots through the visible sidebar, and opens reset/invitation email links in fresh tabs to match the user workflow. **Ruling:** bypass browser caching for the user's Space membership roster — this data controls current access and active-Space routing — cost if wrong: extra read requests on pages that load membership. `git diff --check` passes; this environment has no installed Playwright dependency tree, so local browser execution is unavailable and no install was attempted. No model calls, production actions, or real-user messages. **Next action:** commit/push these focused corrections, then rerun all four browser shards and confirm a clean first-attempt matrix plus the staging health probe; retain the NQA10 task until the actual rerun evidence is reviewed.

**NQA10 browser repair checkpoint (2026-12-04, follow-up to `c224581f`):** The checkpoint's staging deployment (`47422714259`) deployed Workers and Pages but its first health probe returned 503; a later read-only probe returned `{"ok":true,"checked":11,"failed":0}`. Browser matrix `47422760073` completed on all four projects. Desktop passed 7 and failed J2.3; mobile Chromium passed 8 and failed J2.3; tablet passed 4, failed J2.3 and had 3 flaky retries; mobile WebKit passed 4, failed J2.3 and had 4 flaky retries. J1.2/J1.4 now pass across the matrix. J2.3's fixture had intercepted CORS `OPTIONS` preflight requests as JSON instead of only delaying/mocking GET, so it never reached its intended stale-response race. J2.1's active-create branch did not verify its new account before navigating through the membership-checked compatibility route. J2.2/J2.3 route sequencing still issued subsequent navigation while the `/new` redirect was settling. The follow-up changes only browser fixtures: pass OPTIONS through, verify J2.1's test account using the local verification fixture, wait for the active Space's final `/new` route, and use `networkidle` on compatibility redirects before navigating. Local Playwright rerun is blocked because `pnpm exec` tried resolving the incomplete local dependency tree from an unreachable registry; the command was stopped without changing tracked files, and no install was run intentionally. No application behavior, plan limits or staging user data were changed; no live model calls. **Next action:** run `git diff --check`, commit/push this test-only correction, then rerun the four browser shards and confirm staging deploy health; restore the browser workflow to its prior disabled state after the runs complete.

**NQA10 browser follow-up (2026-12-04, run `47425546816`, commit `831fa81b`):** Staging deployment `47425546786` succeeded; `/health/dependencies` returned `{"ok":true,"checked":11,"failed":0}`. TypeScript and lint passed in CI `47425546922`; the broad unit/integration job remains red across unrelated repository baseline suites. The browser matrix still fails: J2.3 failed on all four projects because the fulfilled cross-origin GET mocks lacked `Access-Control-Allow-Origin`; the CORS preflight itself is now passed through. J2.1 timed out on tablet and WebKit after an active create stayed on `/spaces`; the remote matrix did not capture whether `my-spaces` contained the new Space. J2.2's later Dashboard navigation was interrupted by a delayed `/new` route on tablet and WebKit, while desktop and mobile Chromium passed. J1.4's reset navigation remained flaky on tablet/WebKit; J1.5 remained flaky on WebKit; J2.4 passed all projects. Trace artifacts remain inaccessible (GitHub artifact download returns 403). The follow-up fixture now supplies CORS headers for the mocked GETs, records the `my-spaces` membership result before J2.1's redirect assertion, uses a bounded redirect assertion, opens Dashboard through the visible navigation control in J2.2, and waits for the specific settled URL after reset/sign-in transitions. No application source or staging data changed. **Exact next action:** run `git diff --check`, commit/push this browser-fixture correction, then use the four-shard run to distinguish J2.1 membership failure from route failure and verify the CORS/J1.4/J1.5/J2.2 fixes; restore the browser workflow to its prior disabled state after all follow-up runs complete.

**NQA10 J2.3 harness correction (2026-12-04, browser run `47428516253`, test-only commit `749f1f04`):** Staging deploy `47428516350` completed successfully. CI lint and TypeScript pass; the repository-wide unit/integration job remains red in the same broad baseline categories. The browser matrix still failed J2.3 on all four projects. The failure was in the journey: it asserted bot names on `/dashboard`, which does not render the bot list, while the actual list is on `/bots`; additionally the bot list requests `/projects?include_subspaces=1`, which the fixture route patterns did not match. The my-spaces membership assertion in J2.1 passed, but tablet/WebKit route checks and J1.4/J1.5 had intermittent navigation failures; J2.2 and J2.4 passed the matrix. No production, staging data or model calls were used. **Ruling:** assert J2.3 list state on the Bots page and let the fixture match the full projects URL including query parameters — aligns the race with the visible feature and the real request URL — cost if wrong: the follow-up may expose a separate stale-response issue after the fixture reaches the intended list. The local environment has no Playwright dependencies, so validation is `git diff --check` plus CI. **Next action:** commit/push this test-only correction, then verify the four browser shards and staging deploy; if J2.3 passes, proceed to the NQA10 J2.4 follow-up, and revisit any remaining J1 flakiness based on the new matrix.

**NQA10 J2.3 follow-up (local, 2026-12-04):** Review of the `749f1f04` CI failure confirms the page assertion targeted `/dashboard`, which never renders bot cards. The test's `/projects` route also omitted the `include_subspaces=1` query string used by `/bots`. Updated J2.3 to navigate to `/bots`, match the full projects URL including query parameters, and check the persisted selection there after reload and in the second browser context. Only the browser test and queue documentation changed; `git diff --check` passes. Local Playwright is unavailable in this isolated checkout, and no package install was attempted. **Ruling:** use the Bots page as the observable UI for project selection state — dashboard has no bot list — cost if wrong: a different product-level stale state surface may still need its own assertion. **Next action:** commit/push the test fixture correction and validate it through the four-project CI browser matrix and staging deploy.

**NQA10 J2.3 fixture contract correction (local, 2026-12-04):** Source review of `bots/page.tsx` found it filters fetched projects to `status === "active"`. Added `status: "active"` to both mocked project records so the visible bot cards satisfy the actual API/UI contract. `git diff --check` passes. The earlier `7d7bd199` matrix is still in flight and will validate the preceding commit without this correction; the next pushed commit will run the complete matrix against both fixes. **Next action:** commit/push this small fixture correction, then inspect the matching `7d7bd199` workflow results before using the follow-up run as acceptance evidence.

**P7.4 checkpoint:** P7.4.2 is deployed at `4a089ed9` (staging `47393662225`); P7.4.3 code/API/UI is deployed at `c67e2106` (staging `47396143409`), and the button-style follow-up is deployed at `784e00dd` (staging `47398795938`). Focused checks pass: Spaces install/board/migrations 15/15, Router paths 163/163, Shell board 2/2, plus affected typechecks. Both CI runs pass lint/typecheck; aggregate unit/integration, contract, package/worker, native Node and quality-inventory jobs fail in broad repository baseline categories. Browser staging acceptance: owner controls install/remove the leaderboard (first install 201, idempotent install 200, removal 200); the empty state renders. Guest controls show the task board and refresh only, display read-only access, and hide host install/remove; existing board data returns HTTP 200. Evidence: `docs/quality/benchmarks/evidence/groups-extension-host-leaderboard-2026-12-04.png` and `groups-extension-read-only-2026-12-04.png`. No model call or agent run. First host render transiently returned 500s on Space read APIs; an immediate retry recovered, consistent with open NQA-010. **P7.4 is complete.** Cross-owner acceptance remains blocked by email verification for the fake-address account; do not bypass verification. The 2026-12-04 owner-supplied single-owner-bot specification matches the already queued plan and P0 inventory at `docs/research/single-owner-bots-groups-caller-pays-and-rename-plan.md` and `docs/research/bots-and-groups-inventory.md`; it reaffirms the existing product contract and does not create a duplicate plan. P0–P7 implementation checkpoints are recorded there; remaining live acceptance is blocked by the verified-inbox/second-account requirement. NQA09/J1 is complete. NQA10/J2.4 passes locally and its staging deployment is healthy; **the full browser matrix is still open** after the serial job timed out and the sharded run found selector and navigation test failures. NPR4/NPR5 are already implemented and staging-deployed. **Next task:** fix the identified J1.2/J1.4 selectors and J2.1/J2.2/J2.3 navigation/test sequencing below, then rerun the sharded matrix; resume NPR6 only after the existing spend/access gate is satisfied.

**NQA10 J2.4 checkpoint (2026-12-04):** Recreated D-046 in `8a30169c`; focused Spaces blueprint/template suites pass 46/46, the claim-change regression test passes 3/3, and Spaces/Shell typechecks pass. Staging run `47403007885` initially returned 503 from its health probe; a later read-only retry was green at 11 checks/0 failures. Commit `19561e2e` adds the J2.4 template-activation journey and browser workflow inclusion; local desktop Chromium passes J1.3 + J2.4, 2/2. Staging deploy `47408104780` succeeded and post-deploy health was `{"ok":true,"checked":11,"failed":0}`. Browser workflow `47408222047` was manually dispatched after finding it disabled, then canceled after the captured login DOM proved older browser specs used stale placeholder selectors. Commit `50ad7516` updates email/password selectors in five specs; local desktop J1.3 + J2.4 passes 2/2 against the isolated runtime. Staging deploy `47410497221` succeeded and post-deploy health is `{"ok":true,"checked":11,"failed":0}`. CI `47410497207` passes lint and full TypeScript but fails repository unit/integration tests, including legacy D1 test stubs missing `security_generation` and `scheduled_jobs.approved_actions_json`, plus generated quality-inventory drift; these match broad failures already recorded on earlier checkpoints. Four-project browser workflow `47410497183` reached the 30-minute job limit while its test command was running, so the matrix result is blocked with no test summary or artifact. The workflow was restored to its prior disabled state. **Ruling:** run one independent CI job per browser project — bounds each shard's wall time without dropping browser coverage — cost if wrong: four runners increase CI minutes. Sharded retry `47416336886`: all four projects completed (desktop/mobile Chromium 5–6 passed each, tablet 3, WebKit 3) but failed. J1.2 and J1.4 fail in all projects because tests target nonexistent placeholders (`Name (optional)`, `Password (min 8 characters)`, `New password (min 8 characters)`; actual form labels are available and signup/reset placeholders say “Your name” / “At least 8 characters”). J2.3's test switches to `/new` and then expects dashboard project text without reopening the dashboard. Tablet J2.1's active-Space create did not reach its expected `/spaces/:id` URL. Mobile WebKit J1.5 and J2.2 intermittently hit navigation interruption when issuing the next `goto` immediately after the prior redirect; J2.1 was also flaky. J2.4 passes on all four projects. Artifact download was forbidden in this environment; CI logs provide the assertion details. **Ruling:** run each project shard with one Playwright worker — test endpoints include shared provisioning-mode state, so parallel journeys can contaminate one another — cost if wrong: shards take longer. No live model calls or staging test mutations. **Exact next action:** fix selectors and route sequencing, run the affected journeys locally with one worker, then redispatch all four browser shards; restore the workflow's disabled state afterward. NPR4/NPR5 are complete; NPR6 remains blocked until an owner-run staging app session or the separately capped NQA02 key is available.

**Current exact checkpoint (2026-12-04):** P6.9 API aliases deploy at `05c907f0` (staging `47341689903` succeeds); P6.10 client SDK bot/chat methods deploy at `ddfede4d` (staging `47343456414` succeeds). P7.1 authorization mapping is in `docs/research/group-sdk-api-contract.md`. P7.2.1 `c80e9efa` adds group transcript SDK helpers and a server-side authorization boundary; focused suites pass client SDK 4/4, Spaces 28/28, Agents 7/7, and all four typechecks pass. CI `47349435579` passes lint/full TypeScript and changed tests; broad baseline failures are recorded above. Staging `47349435507` succeeds through schema probe, Workers, Pages and health. Group `/agent/run` is reachable only through a 60-second HMAC-bound internal mention dispatch. P7.2.2 `ecc9a671` adds a typed extension invocation context/client and internal-HMAC resolver for active pinned bot installations; it checks each bot owner’s live Space membership and declared capability. Focused SDK tests pass 1/1, SpaceDO tests 24/24, Agent SDK/Spaces typechecks and `git diff --check` pass. CI `47355085626` passes lint/full TypeScript and both new tests; aggregate unit/integration remains red on broad existing worker, native Node and generated inventory failures. Staging `47355085645` succeeds through schema probe, Workers, Pages and health. This contract is not wired into executable workflows because no trusted group extension trigger or bot-authored post path exists yet. **Ruling:** define the adapter contract but do not inject it into extensions until the host can derive the group and revalidate every operation — prevents extensions selecting identity/scope in input — cost if wrong: extension runtime access waits for the next substep. **Ruling:** defer P7.2.3 extension runtime access until a trusted group trigger and host-side effect dispatcher exist; keep the P7.2.2 adapter unexposed. **P7.3.1 checkpoint:** code `ba80aa38` is deployed to staging by run `47359640459` (Workers, Pages and health pass). Router workers.dev request to the new unauthenticated board URL returns expected 401 `unauthorized`, request id `b2ad1c16-d005-4f2a-b914-9ef1cf854bc3`; no data or model call. Focused Spaces board/group suites pass 24/24 with typecheck; Router route allowlist passes 160/160 with typecheck; Client SDK test passes 3/3 with typecheck. CI `47359640801` passes lint/typecheck but fails broad tests (16 package/worker files, 30 tests), one native Node test, and generated quality-inventory drift; it also exposed the migration replay expectation still pinned at 178. Follow-up `b39424d7` updates the expected version to 179 and asserts all three board tables; focused migration plus board tests pass 13/13. **P7.3.1 closeout:** follow-up `b39424d7` passes focused Spaces migration/board tests 13/13; staging run `47361673369` succeeds through D1 schema gate, Workers, Pages and health. CI `47361673238` passes lint and workspace TypeScript; aggregate unit/integration, cross-layer contract, package/worker, native Node and generated quality-inventory checks remain red in repository-wide categories, with no changed focused test failure identified. The unauthenticated Router board probe remains an expected 401 (`b2ad1c16-d005-4f2a-b914-9ef1cf854bc3`), with no data or model call. **Ruling:** expose board operations only through authenticated Spaces routes and keep internal Blackboard private — reuses live membership and accepted-preset checks per action — cost if wrong: extension board use waits for a trusted invocation path. **P7.3.2 live acceptance checkpoint:** commit `01318ed5` is deployed to staging by run `47371189566` (schema gate, Workers, Pages and health probe pass). Exact scoped host and guest bot/chat routes return HTTP 200. Host board create plus a later read confirmed persistence of “QA board persistence check”; guest accepted the read-only invite and saw the task with only Refresh and the read-only explanation. Middleware tests 4/4, all Shell Vitest 72 files/225 tests, Shell typecheck and `git diff --check` pass. Screenshots are `docs/quality/benchmarks/evidence/groups-board-host-2026-12-04.png` and `groups-board-guest-readonly-2026-12-04.png`. No LLM call, agent run or external message. CI `47371189520` passes lint/typecheck but remains red in broad repository test, contract, package/worker, native Node and quality-inventory categories. Intermittent authenticated Space read API 500s blocked repeatable `/bots` loading; this extends existing NQA-010. **P7.2.3 design checkpoint:** the plan now specifies signed-mention-only group derivation, durable identity binding to group/session/bot/installation generation, compiler-scoped `ctx.group`, stable effect keys, bot-authored posts, per-effect authority revalidation, and fail-closed behavior for owner/customer workflows. **Ruling:** derive the binding only from verified mention execution plus the stored session and SpaceDO resolver — blocks caller-selected scope and stale grants — cost if wrong: non-mention extension triggers wait for a separate policy. **Ruling:** require durable step keys and post as the installed bot — prevents duplicate and human-impersonating messages — cost if wrong: extensions must supply deterministic step names. **P7.2.3 implementation checkpoint:** commit `5aa52605` wires the SDK/compiler group API into signed mention runs and per-effect authorization; staging deployment `47381998181` succeeds. CI `47381998242` passes lint, TypeScript and every changed focused test; aggregate failures are the recorded baseline (unit/integration 376 failures/93 of 346 files; cross-layer contract 2/17; package/worker 29 failures/15 of 841 files). Full local Agents suite: 2,638 passed, 1 unrelated Telnyx extension voice billing failure, 7 skipped. Full Spaces suite: 946 passed, 15 failures in existing contacts/gadget/extension-maintenance/notification/coordination/thread-hierarchy areas; changed group tests pass. Independent review found two gaps: host-bot mentions did not receive `ctx.group`, and group member results exposed free-text `accepted_target`. The local follow-up now forwards a server-derived trigger only after HMAC verification, resolves host/guest bot owner from stored membership, redacts that target, and excludes system/tool/tool-call rows from transcript reads. Follow-up focused tests pass Agents workflow/state 29/29 and Spaces group authority 2/2; a durable journal test proves changed group binding is rejected on replay. Package/worker typechecks, SDK build and `git diff --check` pass. The host-trigger/member-target follow-up is deployed as `69eeb22d`: CI `47384089020` passes lint and TypeScript, while aggregate unit/integration, contract, package/worker, native Node and generated-inventory jobs remain red in broad repository categories; staging `47384089193` succeeds through schema, Workers, Pages and health. The local transcript-filter and replay-test slice is the current checkpoint. **Next exact action:** commit/push this slice, then inspect its CI and staging deployment; continue with signed host/guest mention acceptance, revocation and extension effects. Separately correlate NQA-010 through authorized staging logs. Commit `95001f01` adds the transcript filter and replay regression test. CI `47386101376` passes lint/full TypeScript and changed suites `workflow-extension-scope` 15/15, `workflow-state` 14/14, `group-extension-authority` 2/2; broad root/contract/package-worker/native/inventory checks remain red in unrelated suites. Staging `47386101141` succeeds through schema, Workers, Pages and health. Read-only staging setup found two owned QA bots, an accepted read-only group, and 0 current-day Space usage credits/events. A second fake-address account and QA Space were created, but it cannot join the host Space: invitation redemption requires verified email; do not bypass verification or use a real address. No model call or outward message. P7.2.3 cross-owner live acceptance remains blocked pending a verified controlled test inbox or approved staging verification path. P7.4.1 is complete in `docs/research/group-first-party-extensions-inventory.md`: Space-shared install/catalog paths cannot represent group-scoped installs; the existing GroupTaskBoard is the backing implementation; no leaderboard exists. Ruling: keep task board enabled for existing/new groups by default with host removal; keep its existing server-side guest preset checks. Ruling: leaderboard counts one point for each host-accepted task per claiming bot, only from group board review events, with no owner IDs or private metrics. **Next exact action:** implement P7.4.2 additive group-scoped first-party extension install records and host-authorized API, preserving legacy board availability until explicit removal. Fresh-account `948.7K/1M` usage remains queued for read-only attribution; never edit usage or caps.

The owner said “Start now” after this plan was queued, promoting it ahead of the existing staging QA checkpoint below. Follow P0–P7 in order, one task at a time, then return to the QA checkpoint's exact next action; after QA, resume planner roles at NPR4/NPR5. P5.1's additive conversion ledger and P5.2's read-only admin preview (`a3c5181f`) are deployed and verified. P5.3 bounded conversion code is pushed as `21e28577`; staging `47284843749` passes schema preflight, Workers, Pages and health, and conversion was verified in an isolated QA Space. P5.4.1 retirement code (`a2f622f4`) is pushed as `12ce68d7`; staging `47290122450` succeeds, CI `47290122398` passes lint and workspace typecheck but fails broad suites (unit/integration 91/344 files/374 tests, contracts 2/17, package/workers 18/836 files/33 tests, native Node failure, stale generated inventory). P5.4.2 Shell migration controls and the Blackboard retirement guard are pushed as `b3e7f150`; CI `47292051414` fails broad suites after lint/typecheck passed, with the same pre-existing broad failure categories, and staging `47292051410` succeeds. P5.4.3 (`cb5ebdc3`) is pushed; focused Spaces checks pass 39/39 with typecheck; staging `47294188621` succeeds. CI `47294188510` passes lint and workspace typecheck but repeats broad failures from `47292051414`: unit/integration 91 files/374 tests, contracts 2/17, packages/workers 18/33 tests, native Node 1/61 and stale generated quality inventory. The recurring `thread-hierarchy` failure is present in both CI runs and is not introduced by P5.4.3. The first live retirement attempt on the dedicated staging QA Space returned 401 `Malformed JWT` (request `e5a521c0-d15e-470a-8646-9e0594f74cc6`), with no mutation. After the exact-route fix deployed, the retry succeeded (POST 200; retired marker true). A fresh preview GET returned 200: zero project and group candidates, one conversion record, zero open quarantine records, and `legacy_sharing_retired=true`; after reload, the retire button is absent and the retirement status is shown. Owner project settings still open successfully. Screenshot evidence: `/tmp/naelao-retirement-action-result.png`, `/tmp/naelao-retirement-readback.png`, `/tmp/naelao-retirement-owner-settings.png`. No LLM runs. Former-member readback remains unverified because the fixture has no prior former project member and an invitation would queue an email; no invite was sent. Root cause: Router's exact product-session allowlist forwarded preview and convert but omitted the retire endpoint. P5.4.4 (`b7ed8c6c`) is pushed with the exact retire path and positive/negative route tests (155/155); CI `47295543959` passes lint/typecheck and repeats the previous broad suite failures (unit/integration 91/344 files and 374 tests; contracts 2/17; packages/workers 18/836 files and 33 tests; native Node 1/61; stale quality inventory). Staging `47295543896` succeeds. The live admin retry on the dedicated staging QA Space succeeds with POST 200 (`retired=true`, `idempotent=false`); after refresh, preview GET returns 200 with retirement marker=true, zero project/group candidates, one conversion record and zero unresolved quarantine records. The UI no longer shows the retire button, and owner project settings remain accessible. No model call. Shell's error text no longer suggests candidates remain when the server request fails. P5.4.5 (`71c1692b`) is pushed; its staging workflow `47297639876` succeeds. CI `47297639831` passes lint and workspace typecheck but its broad unit/integration run remains red from stale test/schema fixtures and unrelated failures already present across previous checkpoints (including `reasoner-tool-calling`, `scheduled-jobs`, `usage-events-v2-migration`, generated inventory, and missing migration columns); no P5.4.5 focused suite is implicated. P5.4.6 local source audit found `/members` consumers in Agents and Browser that would fail or preserve stale Space-admin bypass after retirement. They now use the canonical `assistant-access` result for project usage/compaction, decision review, inbox assignees, WhatsApp member routes, code/native grants, widget delivery, Browser sessions and durable workflows. Retired project admins no longer inherit owner-only project access; no project role or response fails closed. Workspace-admin roster CRUD remains intentionally on the retired endpoint pending P5.6 removal. Focused local checks: Agents 5 suites/29 tests pass plus goal-credit-ceiling/project-task-stop 21/21 after refreshing their assistant-access fixtures; Spaces 4 suites/13 tests pass; Browser 2 suites/7 tests pass; Agents, Spaces and Browser typechecks pass; `git diff --check` passes. Full Browser suite passes 24/24. Full Agents suite before fixture refresh reported 2 failures and 2,625 passing/7 skipped across 401 files; both failures were old `/members` stubs and their updated focused suites now pass. Full Spaces suite reported 19 failures and 932 passing/10 failed files, including stale fixture/schema failures (`project-extension-agent-maintenance`, `project-extension-lifecycle`, `gadget-mcp-crud`, `thread-hierarchy`, `session-compact-scope`, `space-coordination`, and unrelated route/notification tests). The package build attempt exposed this checkout's pnpm version auto-installing and blocking on ignored lifecycle scripts; lock/workspace manifests were restored, and required package dist artifacts were generated locally with `tsc` only. No live model call. **Ruling:** project-scoped runtime authority must always come from `assistant-access`, including for Space owners/admins, because retired projects are private to their canonical owner; keep only Space-scoped actions on Space membership — prevents a stale admin shortcut from reading or mutating owner bot data — cost if wrong: administrators may need an explicit future group-scoped grant for some project operations. **Latest verified checkpoint:** P5.6.2 commit `eab3fad6` is pushed and deployed. Its SpaceDO authorization exception is limited to the canonical `role=space` system bot and current Space members; `tier_4_scratchpad` rows remain filtered to their creator. Local Space bot and worker-preferences suites pass 22/22; Spaces typecheck and `git diff --check` pass. CI `47308739742` passes lint/full typecheck and the affected suites (Space bot 8/8, worker preferences 14/14). Broad failures remain: unit/integration 93 files/376 tests, contracts 2 failures, package/worker 16 files/31 tests, native Node 1/61, stale generated quality inventory. Staging `47308739688` succeeds. On the existing QA user's `/bots` page, the Space bot ensure POST returns 200; `GET /threads?project_id=53ef2fb3-6541-49b5-a3d1-6ea049cfff20` returns 200 with the caller's empty private-chat list. No chat or message was created and no model called. Screenshot `/tmp/naelao-spacebot-p562.png`; one generic resource-404 console message remains unclassified. **Ruling:** treat the `role=space` assistant as system-owned; current Space membership can create/list only that member's chats under the existing thread-tier filter — makes the shared Space assistant usable without granting access to another member's conversations — cost if wrong: a member-scoped bot grant may be needed if its ownership model changes. P5 migration/retirement code is complete; legacy routes/schema remain for unretired Spaces until each is converted and retired. Destructive schema deletion remains blocked on separate owner approval. **Current task:** P6.2.1 finish user-facing bot/chat copy on the primary `/bots` page. P6.2 `5925e018` is pushed and staging deploy `47311777106` succeeds. Browser `/bots` shows the new heading and subtitle; every observed API request returned 200, with no failed requests or model call. Screenshot `/tmp/naelao-bot-copy-p562.png`. CI `47311777239` passes lint and workspace typecheck and the changed Shell tests; its broad test job remains red on existing package/worker assertions, one native Node test and stale generated inventory. P6.2.1 `c29946fd` is deployed (`47314082412` success): the `/bots` cards and states now use bot/chat wording, all 26 observed requests succeeded, and no chat or model was used. Screenshot `/tmp/naelao-bot-copy-p621.png`. CI `47314082354` passes lint/typecheck; its broad test job still fails on existing package/worker assertions and stale inventory. P6.2.2 `5902712f` is deployed (`47316137713` success): new/existing/legacy Space bot descriptions now say only that chats are private; Spaces typecheck and `space-bot.test.ts` (8/8) pass. Browser showed the first-load list/ensure race (GET `/projects` before POST `/space-bot`), then a second load showed the new value. P6.2.3 (`11c32a8d`) is pushed and deployed (`47318582558` success). Shell typecheck and Vitest (68 files/215 tests) pass. First-load browser `/bots` shows “Space assistant. Chats are private to you.” independent of stored description; all 26 observed API requests return 200, with no chat or model call. Screenshot `/tmp/naelao-bot-copy-p623.png`. CI `47318581925` passes lint and full TypeScript typecheck; broad unit/integration fails on existing repository failures and stale generated quality inventory. P6.3 (`77b33095`) adds exact bot collection/detail route aliases and preserves the legacy `/projects` handlers as the authorization source. Router typecheck and focused tests pass (157/157); staging `47320388365` succeeds. Existing QA browser GETs return 200 for both `/spaces/:spaceId/bots` and `/spaces/:spaceId/bots/:botId`; no write/chat/model action. CI `47320388251` passes lint and full TypeScript typecheck; broad tests remain red (16 package/worker files, 31 failures, one native Node test, stale generated quality inventory). Ruling: do not proxy all bot subresources with a wildcard before reviewing each method/path; old internal and retired project routes must not become newly public. P6.4 (`07f28ce6`) adds GET-only bot workspace file-list and individual-file aliases. Router typecheck and focused tests pass (159/159); staging `47322931782` succeeds. In the existing QA browser session, legacy and bot file lists both return 200 with count 0; a unique missing-file read returns 404 on both routes. No file contents were read, and no writes, chats or model calls were made. CI `47322931762` passes lint/typecheck and the new Router suite (4/4); broad suites remain red (unit/integration 93/344 files; contracts 2/17; packages/workers 16/838 files and 31 test failures; native Node 1 failure; stale generated quality inventory). P6.5 (`d3f9b3b2`) adds `GET /spaces/:spaceId/bots/:botId/chats`. Router typecheck and focused tests pass (161/161); staging `47324887769` succeeds. Existing QA browser reads compare legacy and bot lists: both return 200, count/IDs match (0), and a conflicting query cannot change the path bot. Responses preserve legacy fields and add `chat_id`/`bot_id`. No writes, new chats or model runs. CI `47324887715` passes lint/typecheck and the new Router suite (6/6); broad suites remain red (unit/integration 93/344 files; contracts 2/17; packages/workers 16/838 files; native Node 1 failure; stale generated quality inventory). **Current task:** P6.6 bot-scoped chat detail authorization. P6.5.1.1 (`e87d6bb0`) is pushed and deployed; staging `47329081732` succeeds. CI passes lint/full typecheck and changed suites (Router alias 6/6, Space bot 9/9, group threads 21/21); broad CI failures remain in recorded baseline categories. Browser `/bots` read: legacy chat list returned 200; canonical bot list returned 200 with `{count:0}` despite conflicting `project_id` and `include_system=true`. No chats/messages/models were created. Screenshot `/tmp/naelao-p6511-bot-chat-check.png`; the throwaway QA session was revoked after verification. Exact next action: trace `GET /threads/:threadId` and group membership decoration; add owner/accepted-guest/unrelated-bot/private-chat regression tests; then add the exact read-only bot chat-detail route with a fail-closed path-bot authorization check. P5.6.2 commit `eab3fad6` is pushed and deployed; Space bot listing returns 200 for the existing QA member. Local `space-bot.test.ts` and `worker-preferences.test.ts` pass 22/22; Spaces typecheck passes. CI `47308739742` passes lint/full typecheck and the affected suites (8/8, 14/14); broad failures remain (unit/integration 93 files/376 tests, contracts 2 failures, package/worker 16 files/31 tests, native Node 1/61, generated inventory stale). Staging `47308739688` succeeds. Browser evidence on `/bots`: singleton ensure POST 200; `GET /threads?project_id=53ef2fb3-6541-49b5-a3d1-6ea049cfff20` 200 with the caller's empty private-chat list; screenshot `/tmp/naelao-spacebot-p562.png`; no chat/message or model call. One generic resource-404 console message remains unclassified. P6.1 audit `docs/research/bots-and-groups-rename-audit.md` was committed as `924f581a`; docs-only CI/deploy are skipped by repository path filters. Canonical public route ruling: `/spaces/:spaceId/bots` and `/spaces/:spaceId/bots/:botId/chats`; old project/thread/session paths become deprecated adapters. P6.2 changes only the primary bot list labels/descriptions, preserving internal project paths; it is implemented locally. Shell typecheck and Shell Vitest (68 files/215 tests) pass. **Exact next action:** run `git diff --check`, fetch/inspect, commit/push the UI slice, verify CI/staging and inspect the rendered copy. Then implement the new bot/chat routes and aliases. P3.3.5 caller-pays acceptance and former-member readback remain blocked by second-account/email constraints; legacy schema deletion remains separately approval-gated. CI broad failures remain open and unclassified.

**P5.3.1 checkpoint:** commit `21e28577` is pushed and fetched back from `origin/Mcbt5s-Backup-2`. Local Spaces migration/conversion/preview suites pass 32/32, Spaces typecheck passes, Router product-path tests pass 154/154, and `git diff --check` passes. CI `47284843776` passes lint, full workspace typecheck and focused changed suites; the full test job retains the existing broad failure categories (91/344 repository unit/integration files, 2/17 contracts files, 15/836 package/worker files, 60/61 native tests and stale quality inventory). Staging `47284843749` passes schema preflight, Workers, Pages and health probe. **Ruling:** keep these broad CI failures open and unclassified until separately compared; the affected P5.3 suites are green — prevents unrelated baseline failures from being misattributed to this change — cost if wrong: a correlated regression could remain hidden in a broad failure bucket. Live isolated staging acceptance: create public bot → preview (candidate=1, ready=1) → convert (processed=1, converted=1) → preview (candidate=0, record=1) → repeat (processed=0); owner readback confirms private visibility. Anonymous conversion is denied (401), invalid confirmation is denied (400), and preview remains unchanged; no LLM call. **Next action:** audit remaining legacy sharing writers/readers and tests. Retire a Space's legacy writers only after its scoped preview reports zero unprocessed candidates and every quarantined source has its legacy visibility/ACL bypass revoked; open quarantine metadata may remain for later admin resolution.

**P5.4.1 checkpoint:** code commit `a2f622f4` adds migration 178, authenticated Space-admin retirement confirmation with an atomic zero-candidate check, idempotent marker reporting in preview, and per-Space write/read guards. It also re-quarantines a previously converted source if legacy sharing is reopened, handles a pre-existing accepted host membership without duplication, and switches two internal owner-authority lookups from the project-member roster to canonical `created_by`. Local Spaces `group-threads`, migration-preview and migration-replay suites pass 35/35; Spaces typecheck and `git diff --check` pass. It is pushed as `12ce68d7`; staging `47290122450` passes. CI `47290122398` passes lint/typecheck but reports broad failures: unit/integration 91 failed files/374 tests, contracts 2 failed files, package/worker 18 failed files/33 tests, native Node failure and stale generated inventory. These failures require comparison against prior checkpoints and remain unclassified; focused P5.4.1 suites are green. **Ruling:** keep unresolved legacy quarantine metadata after retirement only when conversion has already cleared its executable ACL/visibility fields; retain the schema until separately approved cleanup — this permits later resolution without restoring access — cost if wrong: quarantined member metadata remains stored longer than necessary. **Next action:** complete the retired/archived read audit and Shell status/control UI, then perform live isolated staging retirement acceptance. The legacy schema remains.

**P5.4.2 checkpoint:** commit `b3e7f150` is pushed and verified on the remote. It adds Shell API wrappers and a Space-admin migration panel for preview, bounded conversion (20 records), explicit retirement confirmation and status; the page suppresses legacy `group_project_ids` entries after retirement. The Blackboard project's paginated card-discovery route now blocks legacy public/member ACLs after retirement while preserving bot-owner rows and explicit Space-manager oversight. Shell API tests pass 2/2; Spaces Blackboard/group/migration suites pass 38/38; Spaces typecheck and `git diff --check` pass. CI `47292051414` passes lint/typecheck but fails broad suites in the existing categories (details above); staging `47292051410` succeeds. **Ruling:** a retired Space's Blackboard project-card discovery must use bot ownership for ordinary members, not legacy public flags or project-member rows; keep explicit Space-admin oversight — prevents a shared-card listing from bypassing retirement — cost if wrong: previously shared cards disappear for former collaborators until a group-scoped publication path is built. **Exact next action:** P5.4.3 is pushed and its CI/staging are being checked.

**P5.4.3 checkpoint:** commit `cb5ebdc3` is pushed. An expanded audit showed stale legacy ACLs could still authorize project details, automation reads, project-role consumers and creating a new user chat against a retired public bot. The patch makes `getProjectMemberRole` owner-only for retired Spaces, applies owner/admin rules to project detail and automation access, and denies former collaborators new user chats; archived owner chats remain owner-only. Seven focused Spaces suites pass 39/39; Spaces typecheck and `git diff --check` pass. CI `47294188510` repeats the previously observed broad test failures while lint/typecheck pass; staging `47294188621` succeeds. **Ruling:** a retired Space's old `project_members` rows have no authority anywhere; a bot owner and Space administrators retain the existing settings/oversight access, and only the bot owner may start an owner chat — makes retirement effective across service callers, not just visible routes — cost if wrong: a legacy collaborator loses residual access immediately and must be invited through a bot group. **Exact next action:** complete archived transcript access audit and the live retirement route fix in P5.4.4.

**P5.4.4 checkpoint:** commit `b7ed8c6c` is pushed; live staging admin retirement previously failed with 401 `Malformed JWT`, request `e5a521c0-d15e-470a-8646-9e0594f74cc6`; preview remained at zero candidates and no retirement mutation occurred. The Shell action was valid, but Router's exact end-user route allowlist omitted `/bot-sharing-migration/retire`, so the product session was not forwarded. Local patch adds only the exact route, with positive and nested-path-negative tests (Router product-route suite 155/155); Shell now gives a generic retry/support message on API failure. `git diff --check` passes; local Router typecheck cannot resolve generated `@naelao/http` and `@naelao/crypto` outputs, so CI must verify workspace typecheck. **Ruling:** forward the exact retirement action route through the product-session allowlist and keep the existing SpaceDO admin authorization and transaction checks as the enforcement boundary — allows the intended admin UI action without broadening routes — cost if wrong: an unintended caller may reach the handler, which must still deny non-admins. **Exact next action:** wait for this commit’s CI/staging, retry the same isolated staging preview → retire flow, then record exact API/UI state.

**P5.4.5 checkpoint (`71c1692b`, pushed):** the archived ACL audit found three direct `project_members` consumers that bypassed retired-space canonical-owner rules: assistant effective role resolution, ownership-transfer preflight (creation and acceptance), and project-to-subspace graduation copying old members into the new Space. The local fix denies assistant grants to stale non-owner rows, preserves the canonical owner role, ignores retired ACL rows when transferring ownership, and does not turn them into child-Space memberships during graduation. Focused Spaces suites pass 12/12 and `npx tsc --noEmit -p .` passes; `git diff --check` passes. Staging `47297639876` succeeds; CI `47297639831` passes lint/typecheck but the full unit/integration job remains red on unrelated stale fixture/schema failures. **Ruling:** after a Space retires legacy sharing, treat `project_members` as retained migration metadata only; never use it to authorize, block transfer, or grant membership in a newly graduated Space — makes retirement effective for indirect consumers — cost if wrong: legitimate old collaborators must be invited as bots or explicitly added through new Space membership. **Next:** migrate Agents and Browser project authorization consumers to current assistant-access (P5.4.6).

**P5.4.6 inventory (local):** closing the legacy `GET /projects/:id/members` route with 410 also affects Agents callers that still use it for session usage/compaction access, extension assignment and review, WhatsApp member routes, memory/native execution grant checks, widget event delivery, customer testing, workflow authorization, browser session authorization, and the workspace-admin prebuilt. Shell also retains a project-member API caller and legacy sharing display controls. Several treat any non-2xx as an unavailable authority and fail closed, so the endpoint closure can disable owner workflows even though P5.4.3 corrected `getProjectMemberRole`. **Ruling:** migrate those callers to canonical owner/Space-role checks or accepted bot-group authority before removing member-roster reads; do not re-open the roster API — closes legacy sharing without turning a retired ACL into an outage or reintroducing access — cost if wrong: some workflows remain unavailable until the new owner/group checks ship. **P5.4.6 implementation (`129cd4b8`, pushed and deployed):** runtime callers use canonical `assistant-access` for project usage/compaction, decision review, inbox assignees, WhatsApp member routes, code/native grants, widget delivery, Browser sessions and durable workflows. Retired project administrators no longer inherit owner-only access. Workspace-admin roster CRUD and Shell `listProjectMembers` callers remain for P5.6 removal or replacement. Focused checks pass: Agents 5 suites/29 tests plus 2/21, Spaces 4/13, Browser 2/7; all three typechecks pass; full Browser passes 24/24; `git diff --check` passes. CI `47300567835` passes lint/full typecheck and all directly changed worker suites, while broad unit/contract/package/native/inventory jobs remain red. Staging `47300567803` succeeds. The live isolated Space retirement is confirmed with no LLM call; former-member readback remains unverified because there is no existing former member and an invite would send email. **Ruling:** retired project settings and usage remain visible to Space admins, while owner chats/private data remain owner-only — preserves the approved oversight/privacy boundary — cost if wrong: administrators need a future group-scoped grant to manage additional bot operations. **Exact next action:** P5.6.1, remove/replace visible project-member roster UI and tools; keep conversion, preview and retirement routes available only for Spaces that have not retired legacy sharing. Retain schema.

Ruling: prioritize the single-owner bots and groups plan immediately after the owner's “Start now” instruction, ahead of the queued staging QA checkpoint — the direct start instruction overrides the earlier “after current task” placement — cost if wrong: QA verification and fixes are delayed until this plan is complete.

Ruling: legacy sharing conversion is an explicit Space-admin action, requires the literal confirmation `convert_legacy_sharing`, and processes at most 20 sources per request with group chats first — provides a bounded, retryable transition with a human-controlled authorization point — cost if wrong: Spaces with many legacy records require more admin batch requests.

Ruling: when conversion quarantines a source and revokes its legacy ACL, preserve the former user/bot IDs and candidate bot IDs only in a private internal metadata ledger, while preview and conversion responses expose aggregate counts and issue codes only — prevents ACL cleanup from destroying the information needed to resolve the case without exposing identities in product responses — cost if wrong: internal identity metadata is retained until the quarantine is resolved under a later retention rule.

Ruling: preserve the original legacy group-membership JSON in that same internal quarantine ledger when it is malformed or contains entries that cannot be represented as bot IDs — ensures clearing the executable legacy ACL does not erase corrupt membership evidence — cost if wrong: malformed legacy payloads are retained as private metadata until resolution.

Ruling: expose guest owner identity only through a Spaces internal-HMAC authority lookup consumed by Agents; revalidate the active group, accepted membership, project ownership, and both owners’ live Space membership at run dispatch — the stored invitation is not a bearer grant and only the owner approval path needs the owner id — cost if wrong: an internal service compromise could expose owner identity, so the endpoint must remain unavailable to product routes and responses must be no-store.

Ruling: until shared-file, named-target and owner-approval capabilities have dedicated enforcement, clamp every group guest run to read-only and disable all Memory OS access, workspace-file access, attachments and client-declared app tools; the present memory and file stores are not group-scoped — this prevents an accepted broader preset from widening access before its enforcement exists — cost if wrong: legitimate accepted presets remain temporarily less capable.

Ruling: route guest bot approvals to the guest bot's owner and recheck current group and Space membership at read, decision, and resumed execution; deliver alerts only in the recipient's in-app notification inbox and exclude them from automatic email/WhatsApp escalation — the caller and Space administrators must not approve a guest bot's out-of-preset action — cost if wrong: a revoked grant can strand a pending action until a fresh run is started.

Ruling: a different accepted group owner may invoke a member bot only in the isolated group transcript/R2 workspace, with Memory OS, app tools and side effects disabled; allow only group-file reads and public web search, and revalidate caller, target owner, default agent and Space membership during the run — this makes cross-owner mentions usable without exposing private context — cost if wrong: bots cannot use private business data or take group actions until a scoped owner-approved contract exists.

Ruling: implement the `shared_files` preset as create-only files in the isolated group R2 workspace, requiring the current request and bot-owner acceptance to equal `shared_files` and the owner's existing project assistant role to allow editing; disallow overwrite, deletion, private-workspace writes, viewer/unknown owner roles, and all writes for `read_only`, `edit_named_target`, or `full` until their specific boundaries are implemented — owner acceptance authorizes only the in-preset capability and owner permissions remain an independent ceiling — cost if wrong: guests cannot update or remove shared files, and accepted shared_files guests with viewer mode remain read-only.

Ruling: group file operations must resolve to a dedicated `spaces/<space>/groups/<thread>/workspace/` R2 prefix, never either bot's private project workspace; keep guest file operations read-only and deny container/Agent37/machine access until the host publication and per-preset writer boundaries exist — private file isolation takes precedence over enabling writes — cost if wrong: shared group files remain unavailable for guests until a host publication path is added.

Ruling: the host publishes private files only through an explicit owner-initiated, per-file copy into the group namespace; validate the relative path and source digest, use compare-and-swap for the destination, and do not let group runs address the private source prefix — the user must knowingly select each shared artifact while group chats remain unable to read private bot files — cost if wrong: bulk or automated publication needs a later reviewed contract.

Ruling: the first effect outside an accepted group preset that a guest may request for owner approval is a configured business-scope `mcp.call`; bind approval to one canonical connector operation and its parameters, consume it once before dispatch, and keep every other unsupported effect denied until its resource boundary is separately reviewed — this enables a concrete external side effect without exposing private workspace or shell tools — cost if wrong: some useful group actions remain unavailable while the allowlist is narrow.

Ruling: keep `edit_named_target` and `full` fail-closed until the accepted target is represented by a canonical resource identifier with a per-operation enforcement boundary; the current target is free text and no guest-safe host-resource resolver exists. `full` still cannot grant another bot’s private chats, memory or files. This avoids turning labels or free text into authority — cost if wrong: guests wait for editing and broader group tools until those resource contracts ship.

Ruling: persist caller, target bot owner and group identifiers on existing LLM reservations and usage events, while the current tenant plan quota remains the only admission/settlement meter — this gives caller-pays audit attribution without introducing a second wallet — cost if wrong: the org-scoped plan may not match the individual payer's entitlement, and correcting that requires an explicit billing-model migration.

Ruling: evaluate guest-model affordability through the invoking caller's existing tenant plan quota and the bot's project spend cap; record the caller as payer on existing reservations, and do not claim or create a per-person wallet — this reuses the current admission and settlement path — cost if wrong: owners who expect individual credits will need a separate billing-model decision and migration.

Ruling: persist a bot's guest model and optional fallback in an additive SpaceDO policy table; only the current bot creator who remains a Space member may read or change it, and runtime must still validate the selected model against the caller's active plan and live model evidence — this keeps model selection with the bot owner without treating a stored id as authorization — cost if wrong: a future ownership-transfer flow must update the policy's recorded owner atomically.

Ruling: transfer only an active non-Space bot when no unrelated users remain in `project_members`; block legacy-shared bots until P5 migrates sharing into groups — avoids silently stripping collaborator access — cost if wrong: owners of legacy-shared bots wait for migration before handoff.

Ruling: on accepted transfer, retain prior tier-4 chats for their creator only and deny them current bot execution; reassign host groups, remove the transferred bot from guest groups until reinvited, and clear host-pool opt-in — preserves chat privacy and requires new-owner consent for renewed guest grants and pooled spend — cost if wrong: handoff requires group reinvites and pool re-enable.

**P3.1.1 verified:** `be61ed71` registers migration 0315, checksum/schema version, release-runner expectations and deploy-time probes. Python SQLite smoke, release-manifest validation and 30 focused Python tests pass; staging `47236452111` passed. CI `47236452096` lint/typecheck passed; broad tests failed. P2.8.1 `3efeb2af` CI lint/typecheck and focused suites passed (`phase4-security` 6/6, session scope 5/5, mention run 1/1, lifecycle 8/8); staging `47238688876` and duplicate deploy `47239123361` passed. P3.2 `1f20fdc8` staging `47241149090` passed; CI `47243422918` lint/typecheck and focused suites passed (mention 1/1, lifecycle 8/8, session scope 5/5, phase4 security 6/6). **P3.3.1 staging:** `e716461a` adds additive owner-controlled guest-model/fallback storage and routes; staging `47245681606` passed and CI lint/typecheck passed. Broad tests `47245681684` failed without per-test details. **P3.3.2 staging:** `f1c9ddd7` returns owner policy through internal authority and applies owner model before normal caller plan/Space-policy/live-catalog validation; staging `47247373405` succeeded. CI `47247373504` lint passed; typecheck and broad tests failed. Preinstalled TypeScript reproduced an exact-optional assignment at `workers/agents/src/index.ts:2314`; `ffc4d072` fixes it by assigning only a defined selection. Staging `47249134361` passed, and CI `47249134464` lint/typecheck passed. The broad job failed on 91/344 files and 374/3,397 tests, with model/reasoner, scheduled-job, migration-fixture and other failures; native `prepare-dynamic-containers` also failed (expected 1, actual 0). Focused model helper passes 3/3; local group lifecycle test is blocked by missing `@naelao/db` dist, and dedicated group CI output is unavailable. Keep broad CI failures open/unclassified. **P3.3.3 complete:** commits `308ce1c7` and `8e82a5d5` add the group-only, evidence-validated cheaper fallback on project spend-cap denial. It preserves payer/plan/context compatibility and reuses the caller's existing plan quota reservation; plan quota denials and provider errors do not trigger fallback. Focused tests pass (catalog/group policy 15/15 locally; CI catalog 10/10, reasoner fallback 2/2, guest model 3/3). CI `47253848847` lint and all-workspace TypeScript typecheck pass. Broader CI remains red and unclassified: repository unit/integration 91/344 files and 374/3,397 tests failed; package/worker suite 15/831 files and 23/5,349 tests failed (5,319 pass, 7 skipped); contract suite 2/17 files and 2/178 tests failed; generated quality-inventory check also fails. Staging `47253849007` passed schema, Workers, Pages and health. No live inference or quota changes. **Next:** P3.3.4 affordability/refusal details, preserving the tenant plan meter and adding no personal wallet.
**P3.3.4 implementation:** `ce73fc83` + `43a27590` format confirmed budget denials as assistant answers with estimated maximum hold in credits/model and request token estimate when pricing evidence permits, distinguish caller plan allowance from bot-owner project cap, state that no inference was sent, and give next steps. Exact remaining plan usage and owner cap balance are not disclosed in group transcript (see Ruling). Isolated formatter tests pass 3/3; `ce73fc83` CI lint/typecheck and formatter test 3/3 passed; staging `47255819488` succeeded. Broad CI is still red/unclassified: unit/integration 91/344 files, 374/3,397 tests; package/worker 15/832 files, 23/5,352 tests (5,322 pass, 7 skipped); contract 2/17 files, 2/178 tests; quality inventory fails. Follow-up `43a27590` adds normal chat-answer behavior; CI `47257158029` lint/typecheck and formatter tests (3/3) pass; staging `47257158028` passes. Broad failures remain red/unclassified (unit/integration 91/344 files and 374/3,397 tests; package/worker 15/832 files and 23/5,352 tests, 5,322 pass and 7 skipped; contract 2/17 files and 2/178 tests; generated inventory fails). No live inference or quota changes. **P3.3.5 checkpoint:** ruling recorded below. Substep `57f80aa5` adds additive migration 173, host positive-cap validation, stored host-membership opt-in and guest-authority exposure; its group-thread test passes 10/10 and staging `47259416969` succeeds. CI `47259417006` lint passes but typecheck found missing optional pool fields in pending/resumed authority shapes, fixed and pushed as `58295ff7`. CI `47260524035` and staging `47260524034` are pending. Broad failures in `47259417006` match the open unclassified failures: unit/integration 91/344 files, contract 2/17 files, package/worker 16/832 files (816 pass), and generated quality inventory. Local focused test/typecheck remain blocked by missing built `@naelao/tracing` and `@cloudflare/workers-types`. **Next:** wait for `58295ff7` CI/staging, then implement existing-ledger pool reservation/release/settlement and caller fallback; test admission, exhaustion and plan quota denial. No live inference or quota changes.
Ruling: a guest bot may switch to its owner-configured fallback only after a confirmed project-spend-cap denial, and only when fresh evidence shows the fallback has the same payer/plan, at least the primary's context window, text/tool capability, and no higher input/output rate (with at least one strictly lower rate); plan-token quota denials and provider errors remain hard stops because a cheaper model does not reduce the existing token-based plan reservation — cost if wrong: callers may be refused instead of receiving a lower-cost fallback if plan admission later becomes dollar-based.
Ruling: group-visible budget refusals may show the estimated maximum hold and model, but must direct the payer to check exact plan usage privately and must not reveal the payer's remaining tenant quota or the bot owner's project-cap balance in the shared transcript — group chats include other owners and bots, so exact account balances are private billing data — cost if wrong: callers may need to open their private usage panel to understand their precise remaining allowance. Return a budget denial as a normal assistant answer with an explicit no-inference-sent statement, not a failed run — the user must see the refusal in chat — cost if wrong: the normal answer state could conceal a genuine platform failure if only confirmed budget denial codes use this path.
Ruling: implement the optional host-funded group pool through the host bot project's existing daily spend cap and `project_spend` reservation/settlement ledger; each inference first attempts the host bot project reservation, settles successful reservations against that host project, and treats a cap-exhausted (402) response as caller-plan fallback. A non-cap service error fails closed. Keep the existing tenant token-plan reservation mandatory and caller-attributed for every platform-paid inference; it remains the only plan meter. For a pool-enabled group run, do not also reserve the guest bot's project cap: the host project cap is the group spend gate, and after it is exhausted the caller's existing plan quota is checked without holding the guest cap. Do not create a wallet, top-up balance, second usage-settlement ledger, or group-only cap. The pool shares the host bot's daily project budget with its other runs — this reuses existing meters and permits the requested caller fallback — cost if wrong: the pool is an admission/spend-cap allocation while tenant plan tokens remain caller-attributed, and guest bot daily caps do not constrain pool-enabled group invocations; owners expecting an independent per-user financial transfer, per-group balance, or simultaneous guest-bot cap need a separate reviewed billing contract.

**P2 history:** P2.2 `fbb186f4`, P2.3 `95f3ad53`, P2.4.1 `fef8c9a5`, P2.4.2 `24717b42`, and P2.4.3 `eec118d7` are deployed. P2.4.2 staging workflow `47192730623` and P2.4.3 workflow `47197210385` passed on retry after Cloudflare queue-consumer API error `10013`. P2.4.4 owner-only preview/picker code (`a51474a3`) initially deployed Workers but failed Shell typecheck; `0cdbb5b0` fixed exact-optional property types and staging workflow `47203543391` passed D1/schema, Workers, Pages and health. Added regressions cover safe preview filtering, source/destination digests, route allowlisting, and owner-only UI visibility. Local focused Vitest/typecheck are still unavailable without installing dependencies. **P2.4.4 exact next action (completed below):** implement capability-specific `shared_files` access and keep `read_only`, `edit_named_target` and `full` clamped until their dedicated authorization is enforced. Owner approvals, current membership and add-only/no-overwrite semantics were incorporated into P2.5; authenticated browser acceptance remains quota-gated.

**P2.5 implementation checkpoint:** code commit `27a21ab9` is pushed. It exposes the guest `Write` operation only after the server revalidates the exact `shared_files` request and owner acceptance; the central R2 CAS permits only a new path under that group namespace, with overwrite, delete, private paths and unsupported presets denied. Capability-resolution, tool-surface and CAS regressions are added. `git diff --check` and the 16-case preset matrix pass. Local Vitest/typecheck were not run: the user's no-install instruction remains in force; an accidental `pnpm exec` attempt invoked pnpm's workspace install preflight and was interrupted before dependencies were added. Staging run `47208080800` is not the latest code. The CI branch trigger was added in follow-up `fb3bf173`. **P2.5.1 owner-role follow-up:** commit `55f99a24` requires owner/editor effective role in addition to exact `shared_files` request and acceptance; viewer and missing roles stay read-only. `git diff --check` and a 64-case runtime matrix pass. CI `47209262450` found callback scope/type errors plus quota/model-catalog test failures. `dbdf41dc` corrected the callbacks and optional-memory handling. CI `47210497667` exposed earlier group publish/authority route type errors; `3a59cadc` fixes these with per-route middleware, typed fail-closed JSON fallbacks and guarded rank variables. On `3a59cadc`, lint and full monorepo TypeScript typecheck pass; CI `47211445186` still fails at the root unit suite in `tests/unit/packages/entitlements.test.ts:35`, `tests/unit/packages/model-benchmarks-and-effort.test.ts`, and `tests/unit/packages/openrouter-plan-catalog.test.ts:38`, before the dedicated group worker suites execute. Staging `47211445156` passed D1/schema, Workers, Pages and health for `3a59cadc`. To preserve fail visibility while still testing independently, `0f80baf2` changes the downstream CI steps (contracts, package/worker suites, native tests, conformance and inventory) to run with `always()`; the root unit failure still keeps the workflow red. CI `47214674982` and staging `47214674869` are queued. CI `47214674982` completed: lint and full monorepo typecheck passed; unit/integration, cross-layer contracts, package/worker tests, native Node tests and quality-inventory validation failed. The independent Spaces suite exposed a `group-threads` lifecycle test failure because its direct-SQL fixture seeded `created_by` and Space membership but omitted the `project_members` owner row that the production project-creation path inserts. The production privacy check correctly hid that private bot; this is a fixture fidelity issue, not evidence of a product defect. Staging deploy `47214674869` passed D1/schema, Workers, Pages and health. **P2.5.5 verified:** commit `cde2c53a` seeds each test bot owner in `project_members`, matching production project creation. CI `47217282628` confirms `group-threads.test.ts` passes all 8 tests; lint and monorepo typecheck pass. The overall workflow remains red for unrelated root/cross-layer/package tests and three additional group-related test paths: `agent-approval-routes.test.ts` (member-owner inbox blocked), `agent-run-session-scope.test.ts` and `group-mention-run.test.ts` (ownership metadata missing from mocks). Staging deploy `47217282500` passed D1/schema, Workers, Pages and health. **P2.5.6 pushed:** code commit `bfa04c21` allows active Space members to reach only approval routes; handlers still verify assigned owner and current group authority, and the inbox hides unassigned Space approvals from regular members. CI `47220222909` passed lint and full monorepo typecheck but remained red for broad existing failures plus two group test fixture issues. Staging deploy `47220222666` passed D1/schema, Workers, Pages and health. **P2.5.7 verified:** commit `d58aee23` fixes the HITL mock to preserve `PUT` RequestInit and changes the mention test to the exact `@m2` bot ID. CI `47222288545` passed lint and full monorepo typecheck and all affected group suites: approval 3/3, scope 5/5, mention 1/1, lifecycle 8/8; the overall suite remains red on 16 unrelated test files (24/5,334 tests) and one unrelated native Node test. Staging `47222288417` passed migrations/schema, Workers, Pages and health. **P2.5.8 verified:** commit `c940e760` revalidates guest authority at the run-loop and tool-dispatch boundaries and immediately before group R2 create. Missing/unavailable authority fails closed; regressions cover mid-run revocation and mutation rejection. CI `47225200766`: lint and full TypeScript typecheck passed; focused group suites passed: `reasoner-depth.test.ts` 14/14, `r2-cas.test.ts` 13/13, approvals 3/3, run scope 5/5, mention 1/1, lifecycle 8/8, and group workspace publish 4/4. Broader suites remain red: root tests 372/3,397, contracts 2/178, worker tests 23/5,337, native 1/61, and stale quality inventory. Some root workspace tests call the project-scoped R2 writer without its required mutation barrier; the focused group CAS suite passed. Staging `47225200871` passed. **P2.6 connector approval verified:** `mcp.call` is an explicit guest exception only for configured business-scope connectors; every call is owner-gated, and approval is a one-use exact-operation/parameter capability consumed before dispatch. `c86ccfa7` fixes the test fixture to inspect the same mutable environment object passed to the loop. CI `47231418813`: lint and full monorepo typecheck pass; focused tests pass (`reasoner-depth` 15/15, phase4 security 5/5, approval routes 3/3, session scope 5/5, group mention 1/1, lifecycle 8/8, group publish 4/4). Broad CI remains red: root 90/344 files, cross-layer contracts 2/17, package/worker 15/829 files and 23/5,339 tests, plus native and stale inventory failures. Staging `47229507059` and `47231418726` passed. No live inference or new account. **Next:** audit remaining group presets and side-effect classes; implement only operations with a verifiable group/external resource boundary and exact approval binding. Keep Bash/private-workspace access and unsupported operations denied. P2 remains open; `edit_named_target` and `full` stay clamped until a canonical target schema/resolver exists, and required two-owner live acceptance is quota-gated. P2.7 audit found no additional safe generic effect beyond `mcp.call`; P3 caller-pays billing is the next independent task.

Ruling: include `Mcbt5s-Backup-2` in the normal CI push branches because the existing CI ran only on `main` and `claude/**`, leaving implementation checkpoints on this staging branch with no automated Vitest/typecheck run; ignore documentation-only pushes to avoid rerunning code checks for checkpoint text — required checks should run on the branch receiving the requested commits — cost if wrong: code pushes consume additional CI time and can be changed back after the plan.

Ruling: revalidate accepted guest membership at every reasoning/tool boundary and immediately before the group R2 create, failing closed when membership changes or the authority service is unavailable — group grants are revocable and a dispatch-time snapshot can outlive removal — cost if wrong: per-action SpaceDO checks add latency and can stop group work during a transient authority-service outage.

Ruling: retain `workflow_dispatch` on branch CI as an explicit fallback for SHA-specific verification when push-run listings lag; a later push run may coexist with the manual run — this keeps verification possible during event/API delays — cost if wrong: duplicate CI consumes runner time and the fallback trigger could be removed if it proves unnecessary.

P2.3 verification update: commit `95f3ad53` is pushed; staging workflow `47186281232` passed D1/schema, Workers, Pages and health probe. Deployment compiles the changed code; focused Vitest/typecheck are still not run locally. **Next action:** publish this docs checkpoint, then implement and test one access preset at a time, retaining the read-only fallback for unsupported capabilities.

**P2.4.1 verification:** `fef8c9a5` is pushed and staging workflow `47189238215` passed D1/schema, Workers, Pages and health probe. Guest workspace reads use the server-verified thread-specific R2 prefix, isolated from private bot files. Memory OS remains disabled and container/Agent37/machine/environment/sidecar artifact paths fail closed. Viewer role still blocks writes; no host publication or shared-file writer exists yet. Added regression cases cover group prefix separation and deny environment/Agent37 paths. Node syntax and diff checks pass; focused Vitest/typecheck remain unavailable without installation. **Exact next action:** bind host group runs to the same namespace and add an explicit publication path before enabling the `shared_files` write preset.

**P0 checkpoint:** `docs/research/bots-and-groups-inventory.md` is pushed in `da2877d6`; it maps ownership/ACL, visibility, chat tiers, Shell/API/SDK, SpaceDO/Agents/billing/Blackboard and tests. `git diff --check`, repository token sweep, source/path checks and internal links passed. **P1.1 complete:** commit `c9c7e568` maps tier 4→owner, tier 1/2→group, visible tier 3→customer, and keeps internal consultations hidden. Node runtime smoke and `git diff --check` passed. Local Vitest/typecheck were not run because dependencies are absent and the user previously said to skip `pnpm install`; dependencies were installed only in the isolated CI runner. Staging workflow `47162012697` passed: ordered D1 migrations/schema probe, Workers deploy, Shell/dashboard Pages and health probe. **Ruling:** keep tier 3 internal by default and require `system_internal=false` for a customer chat; sub-agent chats remain internal — preserves historical privacy while enabling channel chats — cost if wrong: an adapter omitting the flag leaves its customer chats hidden. **P1.2.1 implementation:** additive `bot_group_memberships` migration v171 records host/guest membership, pending/accepted/declined/removed/left state, invitation and acceptance timestamps, and requested/accepted access ceilings; legacy rows are untouched. SQLite smoke passes for schema, valid host/pending/accepted rows, duplicate active membership, missing named target and incomplete acceptance; `git diff --check` passes. Focused Vitest/typecheck are pending CI because local dependencies are intentionally absent. **Staging:** workflow `47164619253` passed ordered D1/schema probe, Workers deploy, Pages and health probe. **Test limitation:** local Vitest/typecheck remain unverified because the owner previously instructed us to skip dependency installation; dispatching the existing `naelao-full-test.yml` was rejected (HTTP 422: workflow disabled). **P1.2.2 implementation pushed:** `db264225` adds owner-verified group creation/invites, acceptance/decline, removal/leave, five-bot cap, membership-projected chat listing and read checks. Node TypeScript syntax checks and `git diff --check` passed; local Vitest/typecheck unavailable as above. Staging deployment `47168510139` passed ordered schema probe, Worker and Pages deploy, and health probe. **Follow-up found:** the product-session router exact-path allowlist omitted the new routes, so signed-in end-user requests would be denied before reaching Spaces. **P1.2.2.1 route fix pushed:** `80b2e0b5` adds exact product-session allowlist paths for group lifecycle routes, with positive and negative path tests; `git diff --check` and Node syntax checks pass. Staging workflow `47170605434` passed ordered schema probe, Worker and Pages deploy, and health probe. **Ruling:** Space members may discover active, individually owned bot names/IDs only to invite a bot; the directory returns no owner IDs, chats, settings, files, or workspace data — enables cross-owner group invites while retaining private bot state — cost if wrong: bot existence/name visibility within the Space may be broader than desired. **P1.2.2.2 pushed/deployed:** `e78a60cf` added a same-Space identity-only bot directory and Shell UI for host/guest selection, access request, owner-reduced acceptance, decline, host removal and guest leave. Staging workflow `47172493687` passed ordered schema probe, Workers, Pages and health probe. Source audit found the mention dispatcher only understood legacy `group_project_ids`, while new groups use accepted membership rows; that would prevent guest bots from being called and attempt project reads across private-owner boundaries. **P1.2.3 pushed:** `161b66ea` updates the Shell Canvas and Agents mention dispatcher to resolve accepted new-group bot memberships, uses verified actor identity to read the group, returns only the membership’s bot name/agent ID, and retains legacy `group_project_ids` behavior. It also marks group sessions shared so they use business-scoped connectors. Added tests cover modern dispatch and thread membership projection; Node TS syntax checks and `git diff --check` passed, but Vitest/typecheck were not run because install is disallowed and the full-test workflow is disabled. Staging workflow `47175066203` failed at the ordered D1 migration/schema step before Workers or Pages deployed: `release migration failed closed: {'text': 'terminated'}`. No manual migration or database change was attempted. Follow-up source trace found the generic thread page and sidebar still route through the host’s private project. **P1.2.3.1 pushed:** `8d78b02b` now returns the viewer’s accepted bot IDs on group thread reads and routes the generic thread page/sidebar through that owner-visible bot. `git diff --check` and Node TS syntax checks passed; Shell build and tests await staging CI. **P1.2.3.2 staging recovery:** the normal workflow for `03766871`, run `47176428133`, passed the ordered D1 migration/schema gate, Workers, Pages, and health probe. No manual database changes were made. **P2.1 pushed:** commit `1f378fb5` adds a Spaces internal-HMAC guest-authority endpoint and tests its live membership, owner consistency, accepted preset ceiling and non-disclosure to public thread reads. `git diff --check`, Node syntax checks and the source SQL smoke passed; local Vitest/typecheck remain unrun without dependencies. Staging workflow `47178701368` passed. **P2.2 implementation:** mention/run admission now requires current authority, the Agent DO revalidates group/session/bot/owner/preset before execution, guest project ACL uses the guest owner while caller quota attribution remains with the caller, and guest runs disable attachments, private Memory OS, workspace files, and client app tools while clamping to viewer. A regression also closes the empty-file-scope scratch bypass. Node syntax checks and `git diff --check` pass; focused tests are added but unrun because dependencies are absent and installation is disallowed. **Exact next action:** fetch and inspect remote, push P2.2, then wait for staging deployment before further code changes; next implement owner-routed approvals and preset-specific capabilities.

## Paused checkpoint — staging browser benchmark loop (owner request, 2026-12-02)

**Owner override — QA finding repair (2026-12-03):** owner authorized fixing, testing and checkpointing QA findings. Fixes NQA-008, NQA-014–017 and NQA-020 are committed; focused tests/typechecks pass, and NQA-016/017 plus NQA-019/021 display changes are staging-verified. NQA-007 `/data-ops` still returns HTTP 500. Sanitized capture `47070591907` found zero matching events while reproducing three 500s; backend root cause remains unknown. The archive panel false-empty state is fixed and staging-verified in deployment `47071324615`; a follow-up Settings visit reproduced four 500s, displayed an error alert, and did not claim the archive list was empty. `ArchiveKeyRotationPanel.test.tsx` passes 3/3 and Shell typecheck passes. **NQA-004 verified:** source/docs pushed in `326243a2`; Shell typecheck and full suite (65 files / 210 tests) pass. Staging deployment `47073517942` passed; the existing T02 thread reload showed `Last run: completed` with the saved answer intact and no new inference. **NQA-001/NQA-002 clarification:** the plan meter copy now explains organization-wide sharing and settled-versus-reserved usage; the Shell suite passes 65 files / 210 tests and the Shell typecheck passes. Source/docs were pushed as `98407ebe`; staging deployment `47075566103` passed its health probe. Browser verification of the Stats-panel copy is pending because the selected Cloud workspace is offline and no authenticated browser session is available. The tenant-sharing contract and historical T04 reservation amount remain unresolved. **Exact next action:** restore the selected workspace/browser connection, then inspect the existing T02 Stats panel without inference. Keep GLM checks blocked unless natural quota headroom exists within the approved spend cap. Keep live GLM checks for NQA-008/014/015 blocked unless natural quota headroom exists within the approved spend cap. No production deploy, quota changes, extra accounts, or outward messages.

Owner asked for browser-driven runs on staging, used like a real user, with hard tasks, fixing failures until clean.
**QA fix checkpoint (2026-12-03, owner authorized implementation/commits):** T01–T04 pass; T05's CSV contents were independently read back correctly, but its run-status/trace interaction is partial because staging then returned 61 API 500s in six seconds and health probes timed out (NQA-010). Fix `7fb05c96` and queue checkpoint `d22b361b` are pushed; staging workflow `47006989623` completed successfully, including health probe. A read-only messages GET returned 200. The first NQA-009 exact product-session allowlist fix cleared the original four project-detail 401s. The post-deploy browser retest then exposed seven additional exact routes returning 401; source review verified their handlers enforce owner/admin or Project-admin access. A second narrow allowlist expansion is now in the local/temp worktree with positive/negative regression cases. NQA-011 polling recovery remains deployed: transient status errors retain the durable run ID and partial output. The second expansion passes `git diff --check` and a Node source smoke for 7 exact allowed paths + 10 excluded paths; official Router/Shell Vitest and type checks remain blocked because dependency shims point to missing packages; no install attempted. **Second route fix verified:** commit `93b446dc` is pushed; staging workflow `47009503622` succeeded. Same Project page returned 200 and all 11 intended scoped detail endpoints returned 200; the T05 session messages GET returned 200. Read-only follow-up isolated remaining raw `Malformed JWT` to global JWT-only `/computers`, `/providers`, and `/connections` calls in ProjectComputersPanel. NQA-012 records the exact trust-boundary issue; a client guard clears key form state and displays an unavailable message without allowing global product-session access. **NQA-012 verified:** `fcddd67d` is pushed; staging workflow `47011828612` succeeded. Playwright verified the explicit unavailable message, no raw JWT parser text, and no provider-key fields or panel controls; the global JWT-only APIs remain closed. Screenshot is tracked at `docs/quality/benchmarks/evidence/product-computer-unavailable.png`. The T05 messages GET remains 200. **NQA-013 diagnosis:** three Knowledge reads return 404; the owning worker checks `project_access`, and repo search found no synchronizing writer (existing TBR07 concern). Exact missing-row vs database-error cause is unverified; do not modify ACL records. **Next action:** read the existing T05 file/run and quota evidence, then continue T05 and T06–T26 using only the existing QA account, GLM 5.3 Flash, and remaining natural quota within $10. No second account to evade limits, production access, or customer-data mutation.

**QA discovery checkpoint (2026-12-03, current instruction: no fixes):** User clarified that every checkpoint should be committed and pushed. Read-only aggregate run `47026276220` confirms plan quota is shared by owning `org_id`: one other Space had 925,502 settled tokens in the prior week/month, explaining the new end-user's initial near-limit meter; the QA Space later accumulated 935,520 tokens today. No active reservations were present during the query, which wrote zero rows. No user identity or message data was accessed. The diagnostic workflow/schema and evidence are in `docs/quality/benchmarks/usage-aggregate-2026-12-03.json`. NQA-001's remaining item is the product decision on tenant-wide versus per-end-customer quota; NQA-002 historical reservation cause remains unknown. A docs-only checkpoint is prepared; commit and push it after `git diff --check`, fetch and ancestor validation. **Exact next action:** continue model-free staging routes, UI, accessibility and interaction checks while the same account's natural daily limit is near; resume T10 only after the natural quota resets. Do not fix code, create accounts, alter quota data, or access production.
Driver: Playwright against naelao-shell-staging with a throwaway signup (owner-approved); GLM 5.3 Flash via OpenRouter.
Fixes pushed and staging-deployed: `8d93ea09` planner Read of spilled output, brace/root globs; `fdc23ee4` parallel
streamed tool calls parsed by index (a two-file Read arrived with no arguments); `07c74816` planner `Show` tool → `ui.render`;
`87520550` a finished planner run closes its workers' pending questions/approvals; `1def8379` shell `python3` imports
sibling workspace modules (gather + virtual import finder + router treats local modules as isolate-safe); `8d2020cf`
Show description fix (`0c62beed` had a syntax error; its deploy failed before any Worker deploy).
Live results (staging, mock-free): data CSV+Python+JSON ~100 s pass; roman.py + tests ~100 s pass (was 6 min fail);
research + chart ~80 s pass with rendered table/chart; web fetch + script + CSV ~65 s pass. Agents tests 2576 pass.
Billing (owner, 2026-12-02): runs bill OpenRouter's returned `usage.cost` (rate card `openrouter-usage-cost`), falling back to list price ×1.1 (`openrouter-list-x1.1:2026-11-30`); builder and product-end-user runs, project runs and their workers included, reserve and settle against the plan meter (`llm_tokens`/`plan_quota`); plan token limits raised 50× (owner choice). Live: Plan usage showed 303.2K / 1.0M after a run. Not yet live-verified: a row carrying the `openrouter-usage-cost` rate card. Workers AI llama-3.3-70b spend (1.56M neurons, $13.64) came from the pre-teardown deployment, Nov 29 – Dec 1 11:00 UTC;
zero Workers AI model calls since. Later slices: `f948d26d` planner file tools strip a leaked `spaces/<id>/projects/<id>/workspace/` prefix (every planner turn opened with a failed Read) and the chat hides a half-arrived naelao-ui block (raw table JSON flashed before the saved message loaded); `329aa10d` worker briefs carry tips (CSV via the csv module; a data worker spent 100k tokens splitting quoted names on commas). Three-turn chat (create CSV → add column with Python → top-2 bar chart) passes end to end. Unreproduced: one first message sent milliseconds after the composer opened produced no request (3/3 retries sent normally); treat as a driver timing race unless it recurs. Observation: chats in one Space share the Space-bot project workspace, so same-named files from other chats are reused. Owner run t32 (Paris tour goal plan) needed two retries: the plan said `depends_on`, which parsed as no dependencies, so the writer ran beside the researcher with no input and wrote nothing; roster-role goal tasks got no brief; the researcher answered from memory; planner follow-ups to workers showed approval cards. Fixed in `f9f74a29` (dependency aliases, roster brief on goal tasks, researcher/writer tips) and `d32bdb83` (agent.spawn/agent.send trusted like Delegate; planner Edit stays under always_ask). Agents tests 2584 pass. t33 (same prompt, after `d32bdb83`) completed with tour.md and a table, but only through a self-heal continuation: plan-quota holds ran ~5x real use (planner 466k held / 92k used; three parallel runs held ~1.3M for ~260k real), so the free 1M daily window refused the planner mid-run; the shell's continuation then ran without the caller role (billed to the project, outside the approval clamp); five approval cards appeared (goal plan with apostrophes in its JSON, `ext:web-search search`, three writer Edits). Provider cost is live-verified: rows carry `openrouter-usage-cost`. Fixed in `214a0628` (billing `/reservations/trim` + reasoner `inferenceCompleted` shrinks each call's hold to actual; continuation forwards `x-naelao-role`) and `e3459c1e` (direct goal-plan JSON path, ext:web-search → read-only search, Edit/Write default-trusted like Bash). Agents 2587 / billing 189 tests pass. t34 (after `e3459c1e`): zero approval cards; trimmed holds ~12k per call (was ~66k); every row `llm_tokens`/`plan_quota` with `openrouter-usage-cost`; the run then stopped on a genuine cap: the QA org had used 925.5k of the free 1M daily tokens across the day's benchmarks. `5be04607` names that refusal (`plan_token_quota_reached` → resetting allowance; `project_spend_cap_reached` → owner cap) instead of "cause isn't recognised". Observation: one tour goal plan costs ~350k tokens (planner ~113k, researcher ~120k, writer ~119k; ~10–15k context resent per call), so a free plan fits ~3 such tasks a day — a token-efficiency target. **Next action:** after the UTC day reset (or with a fresh owner-approved throwaway signup), rerun t34 to confirm one clean run; then reduce per-call context for workers; then resume NPR4/NPR5.

**P4.1 deployed checkpoint (`fbd4acb8`):** accepted ownership transfer is deployed on staging `47271813647` (success). CI `47271813556` typecheck and lint pass; focused `bot-ownership-transfers.test.ts` passes 2/2. Broad unit/integration, contract and package/worker jobs fail, including an obsolete SpaceDO migration-version assertion (expected 172, actual 174) and generated quality-inventory drift; other failures remain unclassified. Transfer preserves creator-only historical chats, revokes guest memberships, reassigns host groups, clears host-pool opt-in, and blocks bots with unresolved legacy project members. The local Vitest limitation remains missing built `@naelao/tracing` and Hono. **Next:** implement additive reversible pause state, owner/admin API and UI, enforce it at all shared run-admission and external-message dispatch boundaries, and correct the migration version assertion. Then add metadata-only Space-admin group removal.

Ruling: a bot pause blocks new admissions at the shared run gate and holds channel replies before dispatch; leave inbound events retryable for the next normal drain after resume, while work already admitted may finish — pause is a reversible stop control and must not claim cancellation of external work already running — cost if wrong: an in-flight action may finish after an administrator pauses the bot.

Ruling: only the bot owner or current Space owner/admin may pause or resume, and this control does not grant access to owner chats — aligns Space oversight with the private-chat boundary — cost if wrong: ordinary Space members cannot help pause a bot during an incident.

**P4.2 deployed checkpoint (`1a11c65b`):** staging run `47274725768` succeeds through additive migration 175, Workers, Pages and health. CI `47274725934` passes lint and full workspace typecheck. Focused CI tests pass: bot-pause 2/2, migration replay 11/11, Agents admission 3/3 and Router product paths 151/151. Package/worker suite is red at 15/835 files (820 pass) and 23/5,366 tests (5,336 pass, 7 skipped); generated quality inventory is stale. These broad failures are not classified by this substep. The local partial checkout also cannot complete package typechecks because workspace exports are unbuilt; `git diff --check` passes. **Next:** P4.3 metadata-only Space-admin group removal.

**P4.3 deployed checkpoint (`49c856ca`):** admin group membership oversight is metadata-only. An active Space owner/admin can list pending/accepted guest memberships and remove a guest bot; the host cannot be removed. No transcript, owner-chat, file or owner-ID fields are returned, and removal only updates membership status/timestamps. Local Spaces `group-threads.test.ts` passes 11/11; Router product paths pass 152/152; Spaces typecheck passes. CI `47276916147`: lint and full workspace typecheck pass; focused group-thread test passes 11/11. Broad CI remains red: unit/integration 91/344 files and 374/3,397 tests fail; contracts 2/17 files and 2/178 tests fail; package/worker 15/835 files and 23/5,368 tests fail (5,338 pass, 7 skipped); quality inventory reports generated drift. These repository-wide failures are not attributed to P4.3. Staging `47276916000` succeeds through schema preflight, Workers, Pages and health probe. `git diff --check` passes. **Next:** P5 data inventory and additive migration design; preserve legacy ACL tables/columns and quarantine ambiguous owners.

**P5.1 schema checkpoint (`0198453c`):** additive migration 176 adds the per-source conversion ledger and metadata-only issue/quarantine ledger; no legacy project, ACL, thread, message or file rows are mutated. Focused migration replay tests pass 11/11 and Spaces typecheck passes. CI `47279120333` passes lint, workspace typecheck and migration replay; broad unit/integration (91/344 files, 374 failing tests), contracts (2/17 files, 2 failing tests), package/worker (15/835 files, 23 failing tests), and generated quality inventory remain red at the recurring baseline. Staging `47279120183` passes schema preflight, Workers, Pages and health probe. **Next:** P5.2 aggregate-only dry-run preview.

**P5.2 preview checkpoint (`a3c5181f`):** added a read-only classifier for legacy shared/public projects and explicit `group_project_ids`, plus an admin-gated Spaces endpoint that returns counts and issue codes only. The SpaceDO repeats owner/admin authorization; product routing uses an exact allowlist and the response is no-store. Locally, Spaces group/migration-preview/migration-replay suites pass 26/26, Router product-path tests pass 153/153, Spaces `tsc --noEmit -p .` passes, and `git diff --check` passes. One Vite warning reports a missing source map for the existing `template-stt.js`; tests pass. Staging deploy `47280601261` succeeds through ordered schema preflight, Workers, Pages and health. CI `47280601236`: lint, full workspace typecheck and conformance (2/2) pass; focused Router and Spaces tests pass (153/153, 12/12, 3/3); unit/integration fails 91/344 files and 374 tests; contracts fail 2/17 files and 2 tests; package/worker fails 16/836 files and 24/5,373 tests (820 pass, 7 skipped); native Node fails 1/61 (`publish-registry` expectation); quality inventory is stale. The prior package/worker baseline was 15/835 files and 23 tests, so one additional failure is not attributed without comparison. These broad failures remain open and unclassified; none is in the new focused suites. **Exact next action:** commit this documentation checkpoint, then implement P5.3 bounded conversion with deterministic SQLite fixtures. Do not start live data conversion before a separate preview and conversion invocation workflow is reviewed.

## Current plan reference — Single-owner bots, group chats, caller-pays billing and project-to-bot rename (owner request, 2026-12-03)

Full owner-approved plan and P0–P7 acceptance criteria: [Single-owner bots, groups, caller-pays and rename](../research/single-owner-bots-groups-caller-pays-and-rename-plan.md). The latest owner-provided spec refreshes this existing plan; keep it queued after active NQA11 J3 as the spec directs. P0–P7 are recorded complete, with live acceptance blockers tracked below. The product decisions in this plan supersede conflicting historical collaboration rulings in `collab-like-team-bots.md`.

**Rulings:**

- Ruling: limit a group to five bots total including its host — preserves the current validated 2–5 group bound and limits fanout — cost if wrong: larger teams need nested groups or a later cap increase.
- Ruling: cap nested execution at depth three from the initiating human mention — bounds latency, recursion and caller spend — cost if wrong: deeper legitimate delegation stops early.
- Ruling: cap a human message at four bot replies across nested calls and fanout — bounds noise and spend — cost if wrong: not every eligible group bot can answer.
- Ruling: record the initiating human as payer, but reserve/settle through their existing organization/tenant entitlement and the current reserve/trim meter — avoids a second wallet and follows present billing scope — cost if wrong: org-scoped entitlement may be too broad or restrictive for caller-pays.
- Ruling: keep worker consultations as internal execution records, while mapping tier-3 consult/call to customer chat — preserves traces and isolates external conversations — cost if wrong: consultation UX needs another visible kind.
- Ruling: new group management uses `projects.created_by` as the single bot owner and fails closed when it is missing or mismatched; P1 group bots and owners remain within the host Space — matches the current SpaceDO boundary and avoids guessing from legacy ACL rows — cost if wrong: ambiguous legacy bots and cross-Space group use wait for an explicit resolution protocol.
- Ruling: compute effective access as a resource-scoped capability intersection; “edit named target” applies only to that target — prevents a role label from widening access to unrelated bot data — cost if wrong: a richer resource policy may be needed.
- Ruling: migrate using the authoritative current owner field and quarantine missing or contradictory ownership — protects private data from inferred reassignment — cost if wrong: manual resolution delays some migrations.
- Ruling: do not auto-create starter bots unless P0 shows one is needed to preserve existing member state or relationships — avoids unexpected agents and billing — cost if wrong: former members may need an explicit setup step.
- Ruling: ownership transfers only after recipient acceptance, with an atomic owner switch — avoids an unowned or double-controlled interval — cost if wrong: transfer waits for recipient action.
- Ruling: “nobody” means owner-only direct use, “group members” means accepted bot owners, and “anyone” means eligible group posters, all subject to access and payer checks — separates mention preference from authorization — cost if wrong: the audience may differ from an owner's expectation.
- Ruling: caller-pays and three chat kinds in this plan replace historical Space-plan-pays and four-tier UX rulings — follows the owner's current product decision — cost if wrong: earlier tenant-billing assumptions change.
- Ruling: Space owners/admins may list active and pending group guest membership metadata and remove a guest bot only while they hold current Space admin authority; the response excludes transcripts, owner chats, files, and owner IDs, and the host bot cannot be removed — provides incident oversight without widening private-chat access — cost if wrong: admins may see limited bot and group names within their Space.
- Ruling: the `role=space` singleton remains the Space system assistant and is excluded from personal-bot sharing conversion because it has no individual owner and its Space-wide job is distinct — preserves the required Space assistant while personal bots move to one owner — cost if wrong: a system-managed assistant remains an explicit exception to the one-human-owner rule.
- Ruling: a former collaborator is mapped only when exactly one active, same-Space, individually owned bot with a default agent matches that user; zero or multiple matches are quarantined and no starter bot is created — prevents guessing or creating billable agents — cost if wrong: some former collaborators need manual resolution before they can rejoin.
- Ruling: if a legacy public/shared project or group exceeds the five-bot limit, preserve its data, privatize legacy project access and quarantine the unresolved membership set instead of splitting one collaboration into disconnected groups — preserves a clear access boundary and the approved cap — cost if wrong: former collaborators temporarily lose access while the group is resolved.
- Ruling: the migration preview is admin-gated, read-only, no-store, and returns only aggregate counts and issue codes; keep bot/user/thread IDs and content out of the product response — lets administrators evaluate scope before conversion without exposing private identities or transcripts — cost if wrong: administrators need a later protected detail view to resolve individual cases.

| Substep | Commit | Checks/evidence | Status / exact next action |
|---|---|---|---|
| Plan queued | `98030ed8` | `git diff --check`; P0–P7 heading check; mapped source paths exist; `AGENTS.md` = `CLAUDE.md` | P0–P7 implementation complete; live acceptance blockers remain. New owner spec (2026-12-05) confirms this plan stays after active NQA11 J3. |
| P1.1 — chat-kind mapping | `c9c7e568` | Node runtime smoke; `git diff --check`; staging workflow `47162012697` passed D1/schema probe, Workers, Pages and health probe | Done. |
| P1.2.1 — additive membership schema | `57f757d3` | Python SQLite smoke against migration v171; `git diff --check`; staging workflow `47164619253` passed schema probe, Workers, Pages and health probe; Vitest/typecheck unverified (manual test workflow disabled; local install disallowed) | Deployed; test gap recorded. Next: implement P1.2.2 authenticated invite lifecycle. |
| P1.2.2 — authenticated invite lifecycle | Pending | Node TypeScript syntax checks; `git diff --check`; focused Vitest/typecheck unavailable (local dependency installation disallowed; manual test workflow disabled) | Local implementation adds create/invite/accept/decline/remove/leave routes, verified actor injection, five-bot cap, membership chat-list projection and read checks. Commit/push, inspect staging deployment. |

## Active task — Planner roles, worker roster and just-bash shell (2026-11-30)

- **Latest checkpoint:** NPR1–NPR3 landed via outside commit `d7d41714` / merge `1f9249eb`; NPR1 hardening is `1f427e47`. NPR5 role split is pushed in `2351376b`, with staging run `46528822392` successful. NPR4 capability enforcement is pushed in `887e8186`; its 30 focused tests, Agents typecheck and diff check passed, and staging run `46529077147` succeeded through D1, all Workers, Pages and health probe. Outside commits `2235bbb3`, `73a4a0be`, and merge `a7523891` record baseline production run `46527338438` successful with health dependencies 11/11 and app 200. That production run predates NPR4/NPR5, and production `JUST_BASH_ENABLED` remains false. The newest merge confirms NPR4/NPR5 are not yet on production. Read-only audits: `agents_hmac_contract`, `axe_source_review`, and `contracts_adoption_review`; patches from `npr5_impl` and `npr4_impl` were integrated by the lead.
- **Blocked:** NPR6 needs one staging live execution of python3/node/sqlite3. The workspace has no owner app session, and the NQA02 spend gate still requires a separately capped OpenRouter key. NPR7 production flag enablement/deploy waits for that proof. Resume when the owner completes the run in the staging app or provides/configures the approved capped key.
- **Next action:** resume NPR6 when the owner runs the one python3/node/sqlite3 proof in the staging app or configures the NQA02 capped spend key. Then flip the production flag and deploy the tested branch through NPR7.

## Paused task — Quality, reliability and competitive parity (2026-11-30)

- [x] **NQA01 — Scaffold.** Seeded 25 defects, 11 journey groups / 45 cases, and 22 capability rows from spec v2. Added register schemas and `node infra/scripts/quality-validate.mjs`. Validator passes locally. Checkpoint `f75c0309` plus validation-completion checkpoint in current history.
- [ ] **NQA02 — Spend gate.** Model-free part complete (substeps 1–3: `d75d66d2`, `dbdedd7c`, this checkpoint). Substep 3: audit-mode routing lock (`provider` rewritten to sort price + require_parameters + allow_fallbacks:false + max_price from `AUDIT_SPEND_CONFIG.priceBounds`; model override / fallback list / TTS / unlisted STT / missing bounds → denied, zero dispatch), pre-step `auditBudgetCheck` on script run start/redelivery/resume, sub-agent spawn and both queue consumers (terminal `failed` + `error_code: budget_stopped`), redelivery idempotency `runId:stepId:attempt` with replay, stream usage settlement via pass-through observer, 50/80/stop `audit_budget_threshold` logs. Checks: billing-core 124/124 + tsc; agents tsc clean, src/shared 115/115, full 363 files pass / 3 known-base fail; agent-sdk 288/289 (foundry-space base). Sonnet ~205k tokens. Ruling: terminal outcome reuses `failed` with error_code `budget_stopped` — no new status for consumers — UI must map the code. Ruling: priceBounds/max_price in USD per million tokens (OpenRouter's documented unit) — verify before live smoke. Ruling: stopped queue messages are acked and logged, not retried — avoids max_retries loops — tick waits for next sweep. Ruling: channel sessions keep `channel:<agentId>` scope without idempotency — no stable run id — a channel redelivery can re-dispatch. **Blocked: live smoke — owner creates a separate OpenRouter key with $5 lifetime limit and short expiry; lead sets `AUDIT_SPEND_CONFIG` (caps, priceBounds, allowedModels incl. GLM 5.3 Flash + STT models, SYSTEM_ONE_MODEL=GLM) on staging only; confirm final-SSE `usage.cost` and decisions endpoint accepts `provider`.**
- [x] **NQA03 — Inventory generators.** `infra/scripts/quality-inventory.mjs` (write / `--check` / `--live <env>`) generates `docs/quality/inventory/{pages,routes,workers,bindings,queues,crons,config,state-machines,externals}.json` (857 Hono routes + 435 manual pathname dispatches, 29 wrangler files, 616 binding rows, 60 queues, 40 crons, 191 state tables, 17 externals). CI `test` job runs `--check`. Unit test `tests/unit/quality-inventory.test.ts`. `--live` written but not yet run (lead-only, read-only). Findings for NQA04/05: `workers_dev` only top-level in most TOMLs (router/ws-gateway unset); 195 `/internal/` routes need public-reachability analysis; secrets only heuristically declared; loop-built routes missed. Ruling: own minimal TOML parser — `smol-toml` not resolvable from root — unusual TOML syntax fails loudly. Ruling: skip gitignored build dirs (`.vercel`, `build`, …) — lead found `--check` differed between dev and clean trees — new build dirs must be added to `SKIP_DIRS`. Sonnet subagent ~121k tokens.

- [x] **NQA04 — Deploy preflight.** `infra/environment/required-config.json` (21 deployed workers: vars, secrets required/any_of/feature-gated, bindings, frontends, email binding, domains, house org, agents↔artifact placeholder), `infra/scripts/deploy-preflight.mjs` (`--env`, `--worker`, `--offline`, `--deploy`), `infra/scripts/deploy-worker.sh`; `deploy-agents.sh` runs preflight first (bypass only `NAELAO_SKIP_PREFLIGHT=1`, logged) and now forwards extra `--var` args. Lead fixed the real D-008 drift: `deploy-staging.yml` and `deploy-prod.yml` deploy agents only via `deploy-agents.sh` and run an offline preflight gate. Tests 13/13 (one failing fixture per D-002/008/010/012/015/018/019/020). Offline: staging and production 89/89. Live read-only (lead): staging 128 checks pass with warns only after dropping the guessed `staging-app.naelao.com`; production 133/134 pass, 1 warn after correcting apex to Pages `naelao-launch`. Warns: D-002 tenant value write-only unless exported; zone routes unreadable (token lacks zone Workers Routes read) so the agentport-staging route is unverified. Sonnet subagent ~165k tokens. Rulings recorded in the subagent report: intentionally empty feature-gated vars allow-listed; PLATFORM_SECRET required on 15 workers; agents needs one of AIG/Anthropic/OpenRouter keys; house org plan ∈ growth/business/enterprise.
- [x] **NQA16 — Competitive inventory.** Substeps 1–2 done: 55 rows (C-01..C-55) with Grok Bot 1.0, Hermes v0.23.5, OpenClaw v2026.11.12 cells (documented evidence + sources; versions and ambiguities in `docs/quality/comparators.json`), Naelao status for C-23..C-55 from source reading (10 present-unverified, 18 partial, 5 missing; 7 marked ambiguous). Haiku subagents ~332k tokens total. Substep 3: 7 rows added (C-56..C-62 → 62 total) and the 7 ambiguous rows resolved from source (C-24/30/31/44 partial, C-40/50 present-unverified, C-49 missing). Exit met: every row has evidence level and Naelao status; all comparator evidence is documented-only, so no parity claimed. Many C-56..C-62 comparator cells are `unknown` (docs subpages not fetched). Haiku ~0.4M tokens total.
- [x] **NQA05 — Contract tests.** Slice 1 (`tests/contract/`, 58 pass + 2 expected-fail) and slice 2 (149 tests; shared zod contracts for StreamTicketValue, NotifyRequest, ProvisionMessage, EventsQueueMessage) are recorded above. Shared ProvisionMessage is adopted by Spaces and Provisioner (`1e49e492`); EventsQueueMessage is adopted by the workflows consumer and lifecycle producers (`4c8ee476`). All nine queue consumer families now have contract coverage, including admin DLQ (`b8e83d8d`) and notifications DLQ (`23453ce5`). D-028 confirmed Product-session routes fixed and unknown wrappers reviewed (`37d3d2fc`, `22dfdb6a`). D-029 stream-ticket roles are fail-closed (`8afc235e`); D-030 route inventory covers all Wrangler workers (`7c19dec8`); Agents internal HMAC producer coverage added (`3ea4ef33`). Exit: 170/170 contract tests pass across 15 files; D-028 exact route triage has no confirmed missing Product flow, and unknown dynamic or owner/admin routes are documented in the review checkpoint.
- [x] **D-027 / D-026 fixed** (`645cafbf`): end-user voice routes allowlisted in router; `space.provisioned` and `org.erased` acked as informational (unknown types still retry→DLQ). Ruling: end users may call dictation — shell already sends `nps_` sessions there; STT is capped per plan and 4 MiB per clip — note agents uses `requireVerifiedTenant` without a per-end-user role check (verify in NQA17). Sonnet ~81k tokens. Not deployed.
- [x] **NQA06 — State machines.** Code done (`dd160e85`): `workers/spaces/src/state-machines/` (Space status, product_auth_email_outbox) and `workers/notifications/src/state-machines/` (delivery attempts) with seeded property tests (redelivery, out-of-order, terminal stays terminal); reconcilers + HMAC-guarded operator routes, dry-run by default: spaces `POST /internal/reconcile/spaces` (D-022: requeue saved intent for error/provisioning > 30 min), `POST /internal/reconcile/auth-email-outbox` (D-021), notifications `POST /internal/reconcile/delivery-attempts`; cron logs read-only `stuck_*_detected` signals. D-021 root cause: notify replays a stored outcome for a stable notification_id, so 409 forever — 409 now terminal. Real machine differs from spec: no `recovering` state (recovery is error→provisioning); PATCH could overwrite error/provisioning/deleted — now limited to active|draft|paused sources. Checks: spaces tsc clean, vitest 842/846 (4 known-base: executive-contacts, gadget-mcp-crud ×2, project-extension-lifecycle); notifications 69/69; contract 60/60. Sonnet ~178k tokens. Rulings: 409 terminal, 403 retryable; abandoned notify claims stay attempt_ambiguous; Space reconciler relies on age threshold (no retry cap column); owner-on-active-Space invariant checked in model only (owner in SpaceDO). Complete: staging deployment is verified in GitHub Actions run `46418012660`; both owner-authorized production reconciliations and their results were recorded in `a0523109` / D-021 and D-022.
- [ ] **NQA07 — Failure visibility.** Slice 1 (`63639677`): router `withRequestId` forwards `x-request-id` on every service binding; `@naelao/http` `errorResponse` logs structured `{event, request_id, code, status}` on 5xx; spaces onError/413 carry request_id; shell `ApiError.requestId` + "(Ref: id)" in Chat banner; dashboard `withErrorRef` (ByokKeysPanel); team-only `GET /v1/builder/operator/health` (via spaces `/builder/operator/whoami`), `/health/dependencies?detail=1` delegates when credentialed; `[observability] enabled` for router/spaces/notifications all envs (resource map regenerated; deploy needs owner OK). Checks: http 34/34, router 193/194 (base), spaces 844/848 (base), notifications 70/70, shell lib 94/94, contract+parity 202/202, preflight offline 89/89 both envs. Sonnet ~153k tokens. Rulings: no blanket request_id middleware (would break ~16 exact-body tests) — bare `c.json` errors lack it; ref appended to message text not ApiError.message. Remaining slice 2: agents + other workers, queue/DO propagation, dashboard ~25 err.message sites, shell pages beyond Chat, observability on remaining workers. D-031 filed (worker-deployment-coverage base failure).
  - NQA07 slice 2 (`0a8c39d2`): `@naelao/http` requestId middleware logs every 5xx (`http_5xx`) and adds request_id to 5xx JSON bodies; agents mints/forwards ids, `withStubRequestId` on DO fetch, channel-session queue messages carry request_id; agentport gains requestId + onError; request-id tests in billing/auth/knowledge/credentials/agentport; `[observability]` on 18 more workers (resource map regenerated); dashboard 26 sites use `withErrorRef`, shell 13 components use `userFacingErrorMessage`; D-031 fixed (coverage test credits agents only via deploy-agents.sh <env>). Checks: tsc clean (http, dashboard, shell, agents, touched workers); http 35, shell 141, auth 41, credentials 23, agentport 38, billing 184, tests/ 204; agents/spaces/router only known-base failures; knowledge 10–11 pre-existing failures filed D-032. Sonnet ~144k tokens. Ruling: request_id injected into 5xx bodies only, 4xx via header — 4xx injection broke ~18 exact-body tests — clients read the header. **Remaining for exit:** staging failure correlation (needs safe failure trigger + request-id-filtered Workers Logs). Billing unmatched-route JSON 404, top-level SpaceDO/NaelaoAgentDO catch logs, and AgentTick queue request IDs are implemented. TransactionCoordinator saga and TaskDO alarm records have no originating request ID available without persisting a new field; keep that extension gated on a durable correlation contract.**
  - NQA05 slice 2 (`bdda1820`): tests/contract 13 files / 149 tests; shared zod contracts in `packages/types/src/contracts.ts` (`@naelao/types/contracts`: StreamTicketValue, NotifyRequest, ProvisionMessage, EventsQueueMessage) validated against real producers/consumers; queue coverage 7/9; agent internal headers covered; D-028 triage fixture (7 likely bugs). New defects D-033..D-035. zod added to packages/types (lockfile frozen-install verified). Sonnet ~283k tokens. Remaining: adopt shared schemas at call sites; fix the D-028 scanner query-suffix artifact; triage D-028's 7 likely bugs against shell UI.
- **Deploy 2026-11-30 (owner authorized staging + production).** All 21 workers deployed to staging and production via `infra/scripts/deploy-worker.sh` (preflight per worker; agents via deploy-agents.sh with build pin); shell + dashboard rebuilt and deployed to both. agentport switched from zone routes to custom domains (`dd8ee1f4`; token lacks zone route edit). Live: staging and production `/health/dependencies` 11/11; app/dash/agentport/naelao.com 200; `x-request-id` header + `request_id` in error bodies verified on both. Initial production dry-run found **5 Spaces in `error`** and **10 `product_auth_email_outbox` rows pending after `notification_http_409`**. The owner-authorized cleanup later set those email rows to `failed` and the five test Spaces to `deleted`; final counts and authorization are recorded in `a0523109` and D-021/D-022. Remaining NQA07 exit: inject one failure per layer and match UI Ref to Workers Logs.
- **Deploy path = GitHub Actions** (owner choice 2026-11-30). `.github/workflows/deploy.yml` runs the proven launch procedure: `infra/scripts/deploy-all-workers.sh` (21 workers via deploy-worker.sh live preflight; agents via deploy-agents.sh) + `infra/scripts/deploy-frontends.sh` (shell + dashboard Pages) + `/health/dependencies` probe. Staging: automatic on push to `Mcbt5s-Backup-2` (docs/md-only pushes skipped) or manual run. Production: manual run only with confirm `deploy-production` (owner action). Needs repo/environment secret `CF_API_TOKEN` (optional `CF_ACCOUNT_ID`). Does not apply D1 migrations. Old `deploy-staging.yml` / `deploy-prod.yml` (main/tag triggers) left untouched; they still run the full test suite, D1 baseline migrations and 8 never-deployed workers, so they are not the launch path. Agents with no Cloudflare credentials in their shell deploy by pushing and reading the Actions run. NQA08 config checkpoint `562c23a7` triggered run 46393826185; all 21 Workers, shell and dashboard deployed successfully, and the health probe returned `{"ok":true,"checked":11,"failed":0}`. The checkout changed from three Chromium-only projects to four required projects; `playwright --list` passes. NQA07 failure-correlation remains blocked on a safe staging injection mechanism and request-id Workers Logs query; NQA08 is the active execution path, with its checkpoint below.
**Latest checkpoint:** NQA06 rollout is complete: staging deployment/health passed in GitHub Actions run `46418012660`; state-machine tests pass Spaces 11/11 and Notifications 2/2; owner-authorized production cleanup is recorded in `a0523109` and D-021/D-022. NQA07 slices add a Billing JSON 404 (`3ad4a055`), request-id-correlated top-level SpaceDO/NaelaoAgentDO failures (`8ac1a6ee`), and stable IDs on all five AgentTick roster messages plus extension-job queue sends (current checkpoint). AgentTick IDs reach Agents DO and internal worker calls; retry logs include the same message ID. Checks: AgentTick selected unit checks 11 pass (broad scheduled-jobs run still contains stale SQLite migration fixtures and a stale Project Steward response fixture); Agents request-id/extension-job suites 11/11; queue contract 24/24; full contract suite 170/170; Agents typecheck passes. Prior focused Billing 2/2 and Spaces DO/route 3/3 + Agents request-ID 4/4 also pass. Read-only subagents reviewed Billing 404, DO boundaries, and AgentTick producer/consumer paths; no subagent edited files. Ruling: generate one UUID per queue send and keep it in the message body so redelivery preserves it; job idempotency remains separate. The DO context adapters stay narrow because global threading would touch 149 SpaceDO helper call sites; asynchronous saga/alarm logs stay without invented IDs pending a durable contract. **Remaining:** NQA07 live failure correlation needs a safe staging failure trigger and request-id-filtered Workers Logs. NQA08 staging browser acceptance needs its QA fixture API. **Next ready local task:** NQA09 J1 onboarding/identity cases, since the NQA08 local browser matrix is complete; recheck the two live prerequisites when their dependencies change.

## Quality plan resume checkpoint — NQA09 (2026-11-30)

**NQA09 is active; J1.1 is complete.** Commit `2492f6fd` adds the local browser J1.1 flow, encrypted outbox token retrieval restricted to the run-scoped `qa-space-*` fixture, a fake local notification provider receipt, and the verification API proxy route. It fixes D-039: token consumption now uses `UPDATE ... RETURNING` so the migration trigger's second update cannot make D1's affected-row count look empty. Product auth hydration now rechecks the saved Product session after an in-flight Desk Drop lookup, preserving signup sessions. A read-only subagent (`nqa09_j1_coverage`) confirmed the acceptance criteria, route bridge gap, and safe local-only fixture approach; it changed no files.

Checks: `workers/spaces` product-end-user-routes 19/19; Spaces typecheck; Shell typecheck; J1.1 desktop and mobile Chromium 2/2. Mobile WebKit and tablet could not launch because this host lacks GTK/WebKit libraries. The first J1.1 run exposed D-039 at the first failing boundary; its post-fix Chromium runs pass. GitHub Actions staging deploy for `2492f6fd` is run `46426820325` and is still in progress at this checkpoint. `quality-validate.mjs` passes with 39 defects, 11 journey groups / 45 cases, and 62 capabilities.

**Ruling:** retrieve verification tokens only from the encrypted outbox through the loopback-only test worker, scoped by the fixture space and newly signed-up end-user ID — tests verify the real link and accepted ledger state without a live email provider; cost if wrong: local test worker exposes a verification token to another local process, but only for a disposable QA account. **Next action:** complete J1.2 resend/rate-limit and already-verified no-send cases, then J1.3–J1.6 in §5. Do not close NQA09 until all six cases are implemented and each failure is filed/fixed or has a blocker.

**Latest NQA09 checkpoint (2026-11-30):** J1.2 is fixed in `147dd508`: resend creates accepted email, verified-user resend is neutral/no-send, burst limit is covered; D-040 fixed, route tests 19/19 and Spaces typecheck pass. J1.3 is implemented in `12614f0b` + `f544a121`: wrong password, login/reload, expired token then fresh login, logout/reload, and 429 message; local desktop Chromium and Actions run `46431732938` pass. Sign-out uses the Product logout API because an account without a Space is gated by Create-Space on settings; J1.2 covers the real limiter while J1.3 injects 429 to keep its UI assertion deterministic.

J1.4 implementation is in `270cb5c0`; typography follow-up is `cc95094a`. Product end-user forgot/reset pages now consume emailed fragment links, hide the token from history, submit single-use reset, and show generic invalid/expired errors. Builder Dashboard now has end-to-end browser coverage through the real Auth Worker, D1 outbox, accepted local notification receipt and actual reset link; separate account covers true expired-token rejection. D-041 is fixed by using `UPDATE ... RETURNING id` instead of trigger-sensitive `meta.changes`. Checks: Spaces product auth/outbox tests 19/19; Auth Worker tests 40/40 including genuine expired token; Spaces, Shell, Dashboard typechecks; quality validator 41 defects / 11 groups / 45 cases / 62 capabilities; `git diff --check`; J1.4 passed in all four Actions browser projects in run `46444862448` (desktop Chromium, mobile Chromium, mobile WebKit, tablet). The same matrix had two J1.2 signup-response timeouts (desktop Chromium and mobile WebKit) and one retry/flaky timeout (mobile Chromium). A read-only subagent traced the nested Router/RateLimitDO bridge but could not establish a root cause because GitHub denied the trace artifact; no J1.4 test failed. **Ruling:** keep J1.4 closed on its four passing project results and track the independent J1.2 browser timeout for reproduction/fix before NQA09 exit — the timeout is real and unresolved, but available logs do not identify a product defect; cost if wrong: J1.2 may remain intermittently red in CI.

Outside changes since `c9dd0628`: `c9758eab` revised the all-model picker and `ece5e259` regenerated route/external inventories; both were integrated before this work. `245b74b4` changed Shell typography to DM Sans and was merged; reset pages were aligned. A read-only J1.4 review (`nqa09_recovery_invite_review`) found no token-scope issue and prompted real Builder UI/Auth Worker coverage plus an expired-token backend regression; it edited no files. The browser test Auth path bypasses Router pre-auth rate limiting through the local bridge so it can exercise real Auth reset/outbox behavior without adding another local Router harness; Router limit coverage remains separate.

**Latest NQA09 checkpoint (2026-11-30):** GitHub Actions run `46444862448` passed J1.4 in all four browser projects. It failed only J1.2’s browser signup wait in desktop Chromium and mobile WebKit, with mobile Chromium passing after retry; the read-only `j12_ci_timeout_investigation` confirmed no trace artifact was accessible and did not establish a code defect. The `j15_invitation_review` read-only review found that J1.5 is not implemented as specified: member invitations are copy-only and no invitation email/outbox exists. J1.5 substep 1 adds encrypted invitation email outbox storage and bounded lease/retry dispatch in `infra/migrations/0311_space_member_invitation_email_outbox.sql` and `workers/spaces/src/space-member-invitation-email-outbox.ts`; focused outbox tests pass 2/2, Spaces typecheck passes, and `git diff --check` passes. **Next action:** integrate the outbox into authenticated invitation creation and scheduled delivery, then add the local provider/UI/mobile acceptance journey; reproduce and resolve J1.2’s CI timeout before NQA09 exit.

**Latest NQA09 checkpoint (2026-11-30):** J1.5 integration now sends a verified recipient a one-time fragment link through the encrypted invitation outbox, revalidates current Space/Product and inviter authority before dispatch, retries transient provider failures, and shows delivery state in Settings without exposing the bearer token. The local browser fixture captures a fake accepted Notification receipt and the mobile journey accepts the link as the recipient and confirms the assigned viewer role with no additional grants. The staging deploy workflow applies the reviewed ordered migration set and probes schema 0311 before Workers deploy. Checks: Spaces invitation/outbox tests 8/8, Spaces and Shell typechecks, Shell invitation component/link tests 5/5, release migration tests 22/22, release manifest validator, `git diff --check`, and local mobile Chromium J1.5 1/1. The local Playwright journey exposed two fixture/test-model issues and fixed them: membership fixture insertion now uses `RETURNING` because D1 trigger side effects make `meta.changes` report 2, and role verification uses the acceptance response because a viewer cannot read the full member roster. A read-only `j15_email_review` identified and prompted fixes for the missing Space egress scope and missing current Product-user state check before delivery; `j12_ci_timeout_investigation` reconfirmed that the J1.2 timeout cause remains unproven (its shared signup IP can exhaust limits, but an HTTP 429 would still satisfy the response waiter). `test_validate_deployment_manifest.py` remains at its existing base failure: 1 of 14 tests reports staging worker-order and Router dependency-probe mismatches against the legacy deploy workflows. Commit `0dc94bb9` contains the J1.5 slice. Outside changes since `6a270182`: `a1ffc3c6` adds a usage/billing model proposal, `d338cf10` merges branch history, and `3c5d6534` regenerates three quality inventory files; none touched the J1.5 files, and they were merged before this checkpoint. **Ruling:** include the invitation Space ID in the notification so the Notifications worker can enforce that Space’s egress policy; cost if wrong: invitations may be blocked for opted-out Spaces, which is preferable to bypassing policy. **Next action:** implement J1.6 by hiding the WhatsApp sign-in tab when its provider is unavailable, then reproduce J1.2 locally and keep it open until the CI timeout is resolved or its blocker is evidenced.

**Latest NQA09 checkpoint (2026-11-30):** J1.6 is implemented: the public Product lookup reports only a boolean availability computed from native auth, valid Twilio/Meta sender configuration, and the Space egress policy; the login page hides the WhatsApp tab when unavailable. Checks: Product auth route tests 20/20, Spaces and Shell typechecks, `git diff --check`, and local mobile Chromium J1.6 1/1. Outside changes since `1903762c`: `2ebd364c` improves owner Product-user Settings routes and user-facing auth errors, `e2c2ff5a` fixes analytics/workflow/push-notification behavior, `7fb926ce` and `5bc34991` regenerate inventories, and `2b98c851` merges branch history. The changes in `apps/shell/src/lib/api.ts` and `workers/spaces/src/index.ts` were merged cleanly with this slice; I reran the affected typechecks. The J1.5 staging deploy run `46457865044` and browser plan run `46457864985` remain in progress; the next push is queued behind the staging deployment run `46458190092`. **Next action:** reproduce J1.2 locally on mobile Chromium, inspect the Actions logs for its earlier timeout pattern, and keep NQA09 open until J1.2 is resolved or has a concrete blocker.

**Latest NQA09 checkpoint (2026-11-30):** J1.2 CI trace review found the signup button was clicked before the client submit handler hydrated: the failed desktop trace shows a native GET navigation to the signup page, no signup POST, no JavaScript page error, and an incomplete Playwright click. The unrelated Desk Drop 401s were not causal. The signup submit button now stays disabled until Product auth hydration completes, and the browser case waits for it before filling the form. Local desktop Chromium J1.2 passes 1/1; Shell typecheck and `git diff --check` pass. Outside commits since `0a6293a0`: `95c8a077` adds the per-Space Usage page, `c2cb4a65` adds billing rate cards and token split/price-missing accounting, and `b4508372` regenerates quality inventories. They were fast-forwarded, do not overlap this slice, and add independent NQA02 local work to the queue; keep the active NQA09 task in focus until its acceptance is met. **Next action:** confirm the pushed J1.2 case across the four GitHub Actions browser projects; after a pass, close J1.2 and continue the NQA09 readiness review.

Staging deploy run `46461699022` then failed before Workers or Pages deployment because outside migration `0312_usage_events_token_split.sql` was absent from the release manifest. The migration is additive and preserves existing `quantity` sums; I registered its SHA, advanced the required schema version, and added a live D1 column probe for `input_tokens`/`output_tokens`. `validate_release_manifest.py` confirms 312 migrations, its unit suite passes 5/5, and `git diff --check` passes. `validate_deployment_manifest.py` still has the known base mismatches: legacy staging worker order and missing Router dependency probes. **Next action:** push the release-manifest repair, then verify the automatic staging run applies the migration and completes deployment; also check browser run `46462254585` for J1.2 across all four projects.

Staging run `46462688813` picked up the migration registration but the release runner reported only `Wrangler exited 1` with no stderr, before Workers/Pages deployment. Cause is unproven; no direct Cloudflare access was used. The runner now extracts only explicit Wrangler JSON `error`/`message` fields on this failure path and never logs result rows. Regression coverage proves a partial D1 result containing an email is not exposed; release migration tests pass 23/23 and the 312-file manifest validator passes. Outside commits `0f510ae7` (expanded usage/billing model spec) and `740b4b80` (history merge) arrived after the prior checkpoint; neither overlaps this diagnostics slice. **Next action:** push the diagnostic fix and inspect the staging run's concrete migration error before considering any migration repair; check browser run `46462254585` independently for J1.2 acceptance.

Browser run `46462254585` passed 18/24 but failed J1.2 in four projects: expected-success resend calls received 429. Trace review confirmed the local bridge assigned all projects the same `127.0.0.1` rate-limit identity, so parallel journeys exhausted one shared token bucket. The loopback-only bridge now maps a validated per-test UUID to a deterministic RFC 2544 synthetic IP; it drops the test header before forwarding, and direct `page.request` calls use the same key. Both CORS allowlists include the local header. Read-only `qa_ip_isolation_review` confirmed the header stays confined to the local bridge and advised the page plus explicit API-request header usage; it edited no files. The helper unit tests pass 2/2, and local desktop/mobile Chromium J1.2 passes 2/2. **Next action:** push this isolation fix and verify J1.2 across all four GitHub Actions browser projects; inspect the new staging run for the specific D1 migration error.

The isolation regression now routes the test UUID only to local API requests, avoiding propagation to fonts or other origins. Rechecked after this change: helper unit tests 2/2; local desktop/mobile Chromium J1.2 2/2; bridge syntax and `git diff --check` pass. The staging run after diagnostic commit `8a8f8195` reports `D1 migration lock is owned by Deploy (launch stack)-46462688813`; it confirms the failed execution retains its lock. **Ruling:** inspect the durable staging ledger and lock through GitHub Actions before resuming; do not clear the lock or retry the D1 write without that evidence, because the failed migration's applied state is not yet confirmed. **Next action:** push the J1.2 isolation fix; then add a read-only GitHub Actions lock/ledger inspection before deciding whether the stale lock can be safely reconciled.

Read-only staging inspection in run `46466656412` confirmed the lock belongs to terminal failed run `46462688813`, acquired at `2026-11-30 16:31:31`, with `last_migration=0312_usage_events_token_split.sql`, `last_error=Wrangler exited 1`, and no 0312 ledger receipt. **Ruling:** the release runner applies migration SQL and its ledger receipt in one atomic D1 file; absent receipt means the failed attempt rolled back, so deleting only this exact stale schema lock is safe — cost if wrong: a lost receipt could hide an applied schema change, which the atomic D1 execution prevents. The workflow now reconciles only a staging lock matching that exact owner, timestamp, migration and error, and only while the ledger receipt remains absent; it then reruns the read-only lock check before applying the migration. There is no production reconciliation path. Release migration tests pass 25/25, the 312-file manifest validator passes, Python compile and `git diff --check` pass. The guarded change is pushed; staging run `46468433240` is applying it. The J1 acceptance work does not depend on this unrelated billing migration, so NQA09 is complete and the deployment continues independently.

Browser run `46466123888` passed 22 runnable J1.2–J1.6/J2.1 cases across all four projects; two desktop/tablet skips are intentional because J1.5 invitation acceptance is mobile-only. J1.1 passed in run `46426820246`; J1.3 passed in `46431732938`; J1.4's four-project pass is recorded in `46444862448`. D-042 and D-043 are fixed with local and CI evidence. NQA09 J1 onboarding/identity is complete. Outside commits after `85c61e9a`: `7a059dd0` adds billing plan classes, `9bc786c7` merges branch history, and `bea4e417` records billing design decisions. They do not overlap the current change and add NQA02 work to the queue; merge commit `0acd5c32` integrates them with the guarded lock reconciliation. **Next ready task:** NQA10 J2 Space/Project lifecycle; start with J2.2 provision-failure injection, saved-intent retry, and missing-intent error coverage.

## Quality plan resume checkpoint — NQA10 (2026-11-30)

**NQA10 is complete for J2.1–J2.7; D-049 tracks missing self-leave as a separately queued product defect and does not block this journey group. NQA11 J3 is active for model-free coverage; provider-dependent cases are paused by NQA-022.**

- [x] **J2.1** First Space creation, visible provisioning state, and accessible active view.
- [x] **J2.2** Injected provisioning failure, saved-intent retry, and missing-intent recovery message.
- [x] **J2.3** In-flight Space switch plus active-Space persistence across reload and fresh browser context.
- [x] **J2.4** Template activation applies runtime/STT/model defaults and reports plan-denied fallback decisions. Four-project browser result `47416336886`; staging health `47410497221`.
- [x] **J2.5** Project create/archive/cleanup, Tier 6 branch allocation reuse, and cleanup status.
- [x] **J2.6 deletion/access/outbox** Delete a disposable Space, prove product-user Project reads are denied and capture/cancel the local outbox dispatch; four-profile browser matrix `47534656406` passed.
- [ ] **D-049 self-leave** Product-user Space self-leave UI/route is absent; tracked separately and not inferred from account deletion or bot-group leave.
- [x] **J2.7 probes** Double-submit/two-tab creation, provisioning queue redelivery, and Space name collisions; four-profile browser matrix `47538283255`, focused CI `47538283214`, staging health `47538283207`.

**J2.4 resume checkpoint (2026-12-04, after `b4452d79`):** The prior queue entry described local-only J2.4 source edits, but those edits were not present in the clean fetched checkout. Recreated the documented D-046 correction in `SpaceDO`, using SQLite `changes()` inside the same synchronous transaction instead of Workerd's unreliable `rowsWritten`; committed and pushed as `8a30169c`. Spaces typecheck and focused reference-install tests pass (3/3). The same Vitest command without the Spaces config failed to load `cloudflare:workers`; rerunning through the package's configured command passed. The J2.4 four-project browser scenario and workflow grep are still outstanding; exact next action is to seed a signed QA template in the isolated local browser fixture and exercise the normal Shell create/review/approve flow, then validate `runtimeProfiles.decisions` and `stt.decisions` for denied plan fallbacks. No live model call or staging mutation has occurred.

J2.2 creates a run-scoped Space through the Shell, injects a fake local provisioner failure, retries through the real Router/Spaces retry API, verifies that both queue sends exactly match the durable outbox intent, and confirms a clear UI message plus no second send when the intent is removed. The fake queue and its controls exist only in the loopback browser runtime and accept only `qa-*` Spaces named for J2.2. No live provisioning or remote D1 write occurred.

J2.2 exposed D-044: the shell redirected owners away from the Dashboard when all their Spaces were in error, hiding the recovery control. The active-Space selector now falls back to an error Space, and retry maps `provisioning_intent_unavailable` to a support instruction. Local checks pass: retry route tests 4/4; Spaces and Shell typechecks; desktop Chromium J2.2 1/1; `git diff --check`. The first local run found both the unreachable failed-only route and a test navigation race; the UI fallback fixed the product issue, and the journey now waits for the compatibility route to finish selection before opening Dashboard. D-044 is closed with local and four-project CI evidence.

**Verified checkpoint:** `c27356fb` adds the fake provisioner seam, Shell retry/message coverage, queue route bridge and failed-only Space recovery selection. Merge `00061de1` integrated outside billing work. Focused retry tests pass 4/4, Spaces and Shell typechecks pass after rebuilding `@naelao/billing-core`, the quality validator passes (44 defects / 11 groups / 45 cases / 62 capabilities), and desktop Chromium J2.2 passes 1/1 on the merged tree. GitHub Actions browser run `46474478057` passes J2.2 on desktop Chromium, mobile Chromium, mobile WebKit and tablet (25 passed, 2 intentional skips). Staging run `46474477605` succeeded: D1 migration/schema checks, Workers, Pages and health probe all passed. The same browser run recorded a J2.1 mobile-Chromium failure on the initial attempt that passed on retry; read-only review/reproduction is in progress and this is tracked separately from J2.2. **Next action:** implement J2.3 in-flight Space switching and active-Space persistence across reloads and devices.

Read-only `j21_flake_review` found no retrievable trace artifact; the GitHub log confirms the create click left the page at `/spaces` until the 15-second URL assertion failed, then the retry passed. The current create handler awaits Space/template refresh before navigating for an active Space, so a slow refresh is a plausible cause. The plan-class merge did not change that handler. **Ruling:** keep J2.1 accepted based on its earlier four-project pass and this retry pass; if the failure recurs, first test delayed list/template refresh and route from the create response without waiting for nonessential refresh — this avoids adding an unproven change now; cost if wrong: a rare create-navigation stall can remain.

**Subagent assignments:** `j21_flake_review` read-only analysis of run `46474478057`; returned likely delayed refresh as a cause, with no edits/tests. Prior `j23_space_switch_review` read-only source analysis found same-tab `sessionStorage` persistence but no cross-device persistence and identified unguarded asynchronous manifest/project state updates after a switch; no edits.

**J2.3 local implementation checkpoint:** the Shell now reads and writes the last active Product Space through the verified Product user's `ProductUserDO` preference. The new narrow route derives the product user and root from verified claims, stores only `active_space_id`, validates the current same-product membership on writes and reads, and clears a stale preference after removal/deletion. It does not reuse `/me/preferences` (platform-user-only) or the Space-scoped presentation preference route. The context hydrates from that account preference, keeps session storage as a best-effort fallback, and serializes writes so rapid selections cannot persist out of order. Shell manifest, project and conversation-list effects discard late responses after the selected Space changes and clear the old Space's sidebar state before loading the new one. D-045 records the stale-response defect and remains open until the CI matrix verifies the fix.

Local checks: Spaces active-space route tests 16/16; Router product-session path tests 121/121; Spaces and Shell typechecks; J2.3 desktop Chromium passes 1/1, including a delayed A response, B switch, reload and fresh browser context; quality inventory is current (9 files), quality registers validate (45 defects), and `git diff --check` passes. Read-only subagents `j23_preference_api_audit` and `j23_race_test_audit` confirmed ProductUserDO as the correct account-scoped storage, documented current membership checks, and recommended the delayed-response regression; neither edited files. **Next action:** verify the pushed J2.3 implementation in the four-project GitHub Actions browser matrix, inspect its staging run, then close D-045 and J2.3 if all projects pass.

**J2.3 browser harness follow-up:** Actions run `46479543236` passed desktop Chromium but failed mobile Chromium, mobile WebKit and tablet because the test clicked the Space switcher while the responsive drawer was closed. Trace review led to the route-specific menu/open-state handling and sidebar scrolling in the test. Pushed commit `aac91189` still failed J2.3 on those three projects in run `46490177200`: the trace showed the Space name updates before navigation finishes, so the route effect closes the drawer before the next Space click, leaving the second item outside the viewport. The helper now waits for navigation to `/p/<productSlug>` after each selection. Local J2.3 mobile Chromium and desktop Chromium both pass 1/1 with this timing correction. **Next action:** checkpoint and push the route-wait correction, then verify a new four-project browser matrix before closing D-045/J2.3.

**Staging retries for `aac91189`:** run `46490177277` attempt 1 deployed Workers but Pages failed with Cloudflare `Unknown internal error occurred`. Attempt 2 then failed the `browser` Worker preflight because Wrangler could not list its secrets (transient API error); attempt 3 deployed other Workers but the `workflows` Worker failed at the Cloudflare API with `workflows.api.error.authentication.upstream` / code `10100`. **Ruling:** continue retrying the authorized GitHub Actions staging job with backoff — each failure is a Cloudflare API/upstream error, and the fixed staging workflow performs the same idempotent deploy/preflight sequence — cost if wrong: another staged deployment attempt may re-upload already deployed Workers. **Next action:** after the one-minute backoff, rerun the failed staging Actions job; then wait for completion before pushing another change that triggers staging.

**J2.3 checkpoint update:** the one-minute-backoff staging retry, attempt 4 of run `46490177277` (job `142117443042`), completed successfully: token check, frozen install, package build, offline preflight, Cloudflare auth, ordered D1 migrations/schema verification, all Workers, Pages, and health probe passed. The route-wait harness correction is committed as `66b8b984`; local desktop and mobile Chromium each pass 1/1. **Outside changes seen:** `f30e58b3` (`fix(shell): project page is a clean overview — threads first, canvases via a link, subspaces under Settings`) was integrated in merge `d6101c68`; its project page/CSS changes are independent of J2.3. During checkpointing, remote advanced with `af92f9f3` (`fix(chat): first stream byte immediately, faster polling while the answer is written, Thinking… label and live cursor`) and `9105d383` (`chore(quality): regenerate inventory`); both are integrated in merge `649712dd`. The chat change adds stream-render and Agents stream tests; the inventory refresh updates generated routes/externals only. **Next action:** run the quality validator and focused checks for the integrated chat stream changes, then fetch/inspect the remote tip and push the checkpoint to `refs/heads/Mcbt5s-Backup-2`; verify the resulting four-project browser matrix and staging run before closing D-045/J2.3.

Read-only subagent `j23_route_wait_review` reviewed the route wait in `66b8b984`: it covers the app's redirect from Dashboard to the selected Space before the next mobile drawer interaction; no clear flake was found. It did not edit files or run tests. The full four-project matrix remains the acceptance check.

**J2.3 CI follow-up:** staging run `46497221365` for `54ef0f4a` succeeded through D1/schema verification, all Workers, Pages and health probe. Browser run `46497221248` failed J2.3 in all four projects. The desktop trace shows the selection did switch to Space B, but the root route redirected to `/new`, which the test's exact-root URL expectation rejected. Mobile Chromium/WebKit/tablet traces show the next option was outside the viewport while the off-canvas drawer was closing; the test had scrolled `.sidebar-nav`, although the Space switcher is in the footer and has its own scroll container. Read-only `j23_route_wait_review` independently confirmed the click never dispatched on mobile and found no product persistence failure evidence in that run. **Ruling:** fix the journey to click and scroll the actual `.space-item`, accept the observed `/new` root redirect, and allow the route's post-navigation frames to settle before the next drawer interaction — this follows the trace and exercises the intended switches; cost if wrong: a real navigation regression or a browser-specific drawer race could still be missed until the next matrix. The updated helper passes local mobile Chromium and desktop Chromium 1/1 each. **Next action:** push this harness correction with the recorded failures, then verify the four-project CI matrix and staging run before closing D-045/J2.3.

**Outside changes seen:** remote advanced during the push check with `cb17f198` (chat latency/session-cache and parallel-read optimizations across Agents, Router, Spaces, Billing and Shell), merge `288eb9e9`, `e60879a9` (just-bash interpreter with its feature flag off), `5b10f9bb` (flag enabled for staging only; production remains off), and inventory refreshes `65d85440`, `f4752306` and `4478bc6b`; integrated in merge `97a318b9`. The regenerated inventory and new worker tests are included. These changes do not amend the NQA10/J2.3 acceptance criteria; no production deploy or production flag enablement was performed. Merged-tree checks pass: quality validator (45 defects / 11 groups / 45 cases / 62 capabilities), inventory `--check` (9 files), Agents focused tests 19/19 and typecheck, Router focused tests 16/16 and typecheck, Spaces focused tests 9/9 and typecheck, Shell typecheck, and `git diff --check`. The first Agents test attempt preceded the frozen install and could not resolve just-bash; after `pnpm install --frozen-lockfile`, all 19 tests pass. **Next action:** see the J2.3 follow-up checkpoint immediately below.

**J2.3 follow-up (2026-11-30):** remote advanced to `c9dbd214` after the last confirmed checkpoint `fd781ac7`. Outside commits `8f0a1fee`, `2b909484`, `e0d9d5d3`, `b50c3ad4`, `969d6a27`, and `c9dbd214` were integrated; they extend just-bash shell functionality and refresh generated inventories without changing J2.3 requirements. Frozen install completed. Focused Agents shell tests pass 133/133, Agents typecheck passes, quality validation reports 45 defects / 11 groups / 45 cases / 62 capabilities, inventory check passes (9 files), and `git diff --check` passes. GitHub Actions staging run `46504911538` completed successfully for `c9dbd214` (D1/schema, all Workers, Pages and health probe). Browser run `46504276640` failed only J2.3 mobile Chromium after two 120-second retries; trace logs showed the click on `.shell-mobile-topbar button` was intercepted by the unverified-email ownership banner, so the drawer never opened. **Ruling:** verify the disposable J2.3 account through the existing encrypted local QA outbox before browser navigation; the banner is unrelated to Space switching and must not obstruct that journey. With this fixture verification, the final `/new` route wait, actual `.space-item` click/scroll, and closed-drawer assertion, local mobile Chromium and desktop Chromium each pass 1/1. The result confirms the URL and drawer race handling on both local projects; the four-project matrix remains required. Prior browser run `46502786979` also exposed an independent J2.1 flaky assertion: creation may validly return `status=provisioning` and stay on `/spaces`, while its Axe retry caught the home heading during fade-in. Read-only `j23_route_wait_review` traced both cases. The subagent owned only `tests/plan/browser/01-shell.spec.ts`, added a response-aware active/provisioning assertion and waited for the heading opacity to reach 1 before Axe; its patch review and `git diff --check` pass. Local J2.1 mobile Chromium passes 1/1. **Checkpoint:** commits `9560c438`, `c07a02fe`, and `4240b074` are pushed to `origin/Mcbt5s-Backup-2`. Browser matrix run `46508607853` succeeded with 28 passed and two flaky J2.1 retries; J2.3 passed on all four projects. Staging run `46508608121` for `c07a02fe` succeeded. The current staging run `46510551212` for `4240b074` is in progress. J2.1’s remaining Axe failures were serious `color-contrast` findings on `.dock-avatar` in desktop Chromium and tablet, not the home heading; the earlier fade-in theory was incorrect. The white initials use dynamic HSL backgrounds at 45% lightness, which can be too bright. The avatar palette is now set to 30% lightness, with computed minimum contrast 5.14:1 across all hues; local desktop Chromium J2.1 passes 1/1. **Next action:** after staging run `46510551212` completes, fetch/inspect origin and push the avatar contrast fix, then verify a new four-project matrix and staging run before closing J2.1/J2.3.


**J2.3 mobile Chromium CI diagnosis:** the `b50c3ad4` browser run `46504276640` failed after two 120-second retries because the unverified-email banner intercepted the mobile menu click. The existing QA outbox token is used to verify this disposable test account before navigation; local mobile and desktop Chromium both now pass. This root cause and correction are recorded above.

**Additional test-fixture follow-up:** while checking merged Agents shell changes, the full Agents test run exposed the Telnyx public-extension webhook test failing before the answer command. The recent settings pin (`2742c355`) requires the host `AGENTS_WORKER` dispatch, but this test did not provide one; call behavior correctly failed closed by hanging up. The test-only fixture now supplies the host response `{ settings_revision: null }`, and the isolated Telnyx webhook suite passes 4/4. No production code changed. **Checkpoint:** commit `4240b074` pushed the narrow Telnyx fixture correction; its isolated suite passes 4/4. The active staging run `46510551212` includes this change. The full Agents suite now passes 2,506 tests with 7 skipped. In the same run, two stale tests exposed outside changes: scheduled dispatch release now permits `outcome_unknown` and its test expectation was updated; product Space authorization also checks `spaces.product_id` and `product_end_users`, so the video-frame settings fixture now models those tables. Their focused suites pass 6/6 and 5/5. These two test-only corrections are committed locally as `fa2d752b`; the avatar contrast fix is committed as `f9b1ae93`. The current staging run `46510551212` for `4240b074` is still active. **Next action:** after it completes, fetch/inspect origin and push current HEAD so the J2.1 fix and Agents fixture corrections enter the same next browser/staging run; verify its full matrix and staging result.

**Outside changes integrated:** owner commit `badd7c4f` (`fix(agents): approval resume and failed-run continue keep the plan's platform-payer evidence`) and merge `c4e490fd` are integrated at `e8615b00`; owner commit `4cd6af16` (`chore(agents): log why just-bash hands a script back to the legacy shell path`) and merge `9a5bcf6c` are also integrated. The latter adds fallback-reason logging in Agents and does not change J2 acceptance. The source line offsets from `badd7c4f` required regenerated route/external inventories; quality registers validate (45 defects / 11 journey groups / 45 cases / 62 capabilities), inventory `--check` passes (9 files), and `git diff --check` passes. Agents typecheck passes; the full Agents suite passes 2,506 tests with 7 skipped; the focused just-bash suite after `4cd6af16` passes 18/18. Staging runs `46510551212`, `46511371717`, `46512598813`, and `46514586106` all succeeded (D1/schema, all Workers, Pages, health). Browser run `46512598735` passed 30 tests with 2 intentional skips across J1.2–J1.6 and J2.1–J2.3; J2.1, J2.2 and J2.3 passed on all four browser projects, with no retries. **Parallel read-only subagent reviews:** `j24_template_audit` inspected the J2.4 activation sources/tests and found STT/runtime plan decisions covered by worker tests but no browser journey; managed-model defaults are not a template field, and activation fallback decisions are not surfaced in the Shell. `j25_project_audit` inspected Project cleanup and Tier 6 sources/tests and found implementation coverage but no browser journey. `j26_space_delete_audit` found Space deletion is owner/admin soft-delete with no erasure; whole-organization erasure has a separate cooling-off outbox flow and no browser acceptance. None edited files or ran tests. **Ruling:** J2.4 “model default” means the active plan’s resolved managed-model default; `expectedUsage.managed_model_id` remains an estimate only and never overrides runtime selection — treating estimate data as an executable model choice could bypass plan admission; cost if wrong: a template-authored managed-model default remains unmodeled and would need a separate reviewed contract. J2.4 will assert the resolved plan default and API `runtimeProfiles.decisions` / `stt.decisions` for denied fallbacks. **Transition:** J2.1/J2.2/J2.3 are closed by four-project browser acceptance `46512598735` and staging runs `46512598813` and `46514586106`; AGENTS.md and CLAUDE.md now point at J2.4. **Checkpoints:** `c61713f3`, `9ee570e0`, `3b37e980`, and `6e14b7bb` are pushed. **Next action:** implement J2.4 template activation browser coverage for applied plan defaults and denied runtime/STT fallback decisions.

**Outside changes since `3c2acde1`:** `6af51b8d` makes billing plan classes operator-editable; `ec87cafd` merges branch history; `fb09d7b9` adds server-side Space plan gating; `ba7b97ce` regenerates inventories; `96fc5983` adds Shell and dashboard plan-class UI; `1e0eccf2` adds stored plan classes, operator editing API and SDK/Foundry template billing; and `826cbe3b` refreshes inventories. Integrated at `00061de1`. These add independent NQA02 billing work and do not alter J2.2's saved-intent contract. The plan-class migration and shell layout overlap warranted the post-merge typecheck and browser rerun above.

The separate staging deploy run `46468433240` completed successfully: ordered D1 migrations and required schema probe, all Workers, shell/dashboard Pages, and health probe passed.

## Active task — Space error and settings recovery (2026-11-30)

- [x] **Fix missing proposal identity routing.** Exact Space and Project coordination-proposal
  paths now pass product-session identity resolution; the Spaces worker retains owner/admin and
  project-member authorization. Router tests pass 114/114 and typecheck passes. Checkpoint:
  `79bf0b10` on `origin/Mcbt5s-Backup-2`.
- [x] **Add safe failed-Space recovery and owner UI.** Retry is owner/admin-only, accepts only an
  errored Space with its valid saved `space_provision` outbox payload, resets that exact intent,
  and uses the existing queue retry and provisioner lease. The dashboard offers retry, explains
  why Settings are unavailable, polls status, and reloads once active. The focused retry tests pass
  4/4, router tests pass 116/116, and Spaces/router/Shell typechecks pass. No data was deleted and
  no live retry ran.
- [ ] **Deploy and verify live recovery separately.** Requires a deployment authorized for this
  UI/recovery change and a staging Space/session to exercise queued retry, activation, voice settings
  and coordination settings. Keep the existing STT staging transcription/usage gate separate.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
dashboard action are locally verified and pushed at `d451c59c`. The retry suite passes 4/4; router
tests pass 116/116; Spaces, router and Shell typechecks pass. `wrangler whoami` reports that this
workspace is not authenticated. No retry or deployment ran live. Next action: after Wrangler
authentication, separate deployment authorization for this recovery change, and an available
staging Space/session, deploy the required Workers and Shell, then verify errored Space → retry →
active and check voice/coordination Settings. Keep the STT acceptance separate: it also needs
Wrangler authentication and an existing staging session/Space ID before transcription and
`stt_seconds` verification.

This is the live checklist for one session working through one plan at a time. The latest confirmed
commit on `origin/Mcbt5s-Backup-2` is the recovery checkpoint; fetch the branch tip before resuming.
The Tier 6 plan was activated first and its local acceptance work is verified; its separate live
acceptance remains open. An AGENTS.md pointer, when present, identifies the single active task; when
no local task is ready, the pointer is absent. The previous
claims checkpoint at `2b80e458` had parked the remaining functional claims workflow. Use the
checklist and linked ledgers to determine readiness and record a reason if the order changes.

## How to resume and advance

1. A new session can start with **start**. Follow the [startup instructions](../../AGENTS.md#start-or-resume)
   to recover the current checkout from `origin/Mcbt5s-Backup-2`, then use the queue entry and
   its latest checkpoint to choose exactly where to resume. Bring the AGENTS.md pointer into
   sync if it is stale.
2. When activating a plan, turn its remaining ready requirements into ordered checkboxes under that
   plan. Preserve the requirement IDs and use the linked ledger's verified status. Historical
   checkpoints can supply evidence. Use one task and one evidence entry for overlapping requirements.
3. After each finished task, check off its row and record a code commit or PR, relevant checks, and
   the level of acceptance in its linked ledger. A short queue entry can link to the ledger evidence.
   If code is ready and only live acceptance remains, track that acceptance as a distinct unchecked
   item. Keep every unfinished or blocked task unchecked.
4. Promote the next ready task from the same plan, update the single current pointer in AGENTS.md,
   and save the implementation and its handoff in the verified checkpoint history. Push authorized
   checkpoints to `Mcbt5s-Backup-2`, then continue with the task already selected. An interruption
   can resume from the same pointer without rereading the other plans.
5. Finish a plan when its tracked tasks are verified. If all remaining work in it is blocked,
   record the exact dependency and how to resume it, leave the plan unchecked, and proceed to the
   next ready plan. Clear the old active pointer when switching. Remove the Current task section
   from AGENTS.md only after the readiness review below. Recheck parked items when their recorded
   dependency changes.

## Before stopping for blockers

- Review all unchecked plan entries, including paused, parked and reconciled plans. Check the
  outstanding requirements against current source, the latest ledger evidence and the specific
  dependency. A plan label, a finished demo, or the end of the numbered list does not establish
  that its requirements are complete.
- Separate work that needs live access, external approval or an unresolved product decision
  from any independent local implementation, integration or verification. When local verification
  is authorized, a previous note that tests were not requested is historical context. Add relevant
  local checks to the queue and carry them out. Keep deployment and live acceptance open separately.
- Activate and continue the first ready item in queue order. If nothing can proceed, record the
  exact remaining dependency and resume condition for each parked plan. Report the status as
  blocked with work remaining. Mark the full queue complete only when every requirement is verified.

## Checkpoint format

Each checkpoint inside an open task should save a small, verified change and a handoff in the
same commit. Update the **Latest checkpoint** under the active plan with the task and slice,
what landed, what verification ran and its result, and the exact next action. Name a file,
function or verification command when that helps the next session pick up the work. Link
longer evidence in the task ledger, and keep older checkpoints in Git history or that ledger.
The containing commit identifies the checkpoint. Link earlier evidence commits where useful.

Keep the task unchecked between slices. Record a blocker only with the missing prerequisite,
the work already saved, and a condition for retrying. Preserve unpushed work when the checkout
survives. After local data loss, fetch the recovery branch and pick up from its latest saved
handoff. Anything that had yet to reach that branch may need to be redone.

## Active plan — Quality, reliability, and competitive parity

See the [spec v2](../research/naelao-quality-and-competitive-parity-spec.md): defect register,
full surface inventory, journey groups, contract/state-machine/config audits, security, billing,
email, voice, mobile/a11y, performance and chaos checks, competitor matrix, and tasks NQA01–NQA20.
The owner-authorized QA repair work remains active. NQA-004 terminal status hydration is fixed and
staging-verified in `b0a53c2a` (CI `47503071183`, browser plan `47503071159`, staging deploy
`47503071121`). D-023 is closed as a false positive after source audit. D-024's source audit is
complete and blocked on verifiable provider timeout/receipt semantics. D-025's catalog audit is
complete and blocked on full catalog refresh/policy. D-033/D-034 source corrections are pushed and
staging-verified for configuration/health; no synthetic queue message was sent. D-035 source audit
found no in-repo producers for `space_trigger` or `space.provision`; those consumer variants stay as
compatibility handling. The `threads` worker's `SESSIONS_QUEUE` producer binding was removed from
all three Wrangler environments in `05dfb604`; CI `47508021580` passes lint, full TypeScript,
`queues-remaining.contract.test.ts` 24/24 and inventory check. Broad suite failures match known
baseline categories. Staging deploy `47508021618` succeeds with health 11/11. No queue message was
sent, so consumption is not live-tested. Current task: D-032 — repair and verify the Knowledge test fixtures identified in CI `47508021580`. Latest D-032 checkpoint: CI `47510193167` passes Knowledge document lifecycle 52/52, semantic cache 9/9, and external-publications SQL 7/7; two external-publications cases still fail because the mock's final publication-revision matcher misses a multiline SQL query and returns a false 409. A whitespace-normalized test matcher is now prepared; run focused Knowledge tests in CI, then close D-032 only if all four files pass. Production rollout of the DLQ corrections remains off limits and needs a backlog check.
D-045 has an existing source fix and local J2.3 regression evidence; staging two-Space
acceptance is blocked by the one-account/one-Space constraint. NQA-022's read-only `SPACE_DO` binding/namespace audit is
complete: workflow `47502537355` confirms the staging service and class bindings, and source confirms
the `(tenant_id, space_id)` namespace path. This does not identify the exact DO instance/handler
behind the unmarked 404. Keep authority fail-closed and NQA-022 parked until request-correlated
runtime-boundary evidence is available. Staging only; existing live-spend and account-quota limits;
no new accounts or quota changes.

**Ruling:** resume the QA plan after the bots/groups plan has no ready implementation work — the
remaining group tasks require authorized cross-owner identity or request-correlated staging logs —
cost if wrong: those acceptance checks wait until their access prerequisites are supplied.

**NQA-022 ruling:** park the authority-boundary investigation after confirming configured bindings
and source namespace/path, because repeated correlated captures still show an unmarked 404 and no
supported evidence identifies the DO instance/handler. Resume only when a request-correlated runtime
diagnostic can distinguish the namespace lookup from DO dispatch; cost if wrong: the owner-chat
failure remains unresolved until the diagnostic surface or Cloudflare evidence is available.

**NQA-004 checkpoint (2026-12-05):** `b0a53c2a` makes `/agent/active-run` return the latest terminal
task ID for the same session/tenant when available and hydrates it in Shell, covering failed runs
without an assistant message. Completed and failed TaskDO endpoint cases are added. CI `47503071183`
passes lint/typecheck and the focused test 15/15; broad test suites remain red at the recorded
repository level (root 93/253, contracts 2/15, package/worker 30/5,418; conformance 4/4). Browser
plan `47503071159` passes all four projects. Staging `47503071121` passes health 11/11. Read-only
reload of the existing QA thread/session shows `Last run: failed`; the run status endpoint returned
200/failed and no model call was sent. Evidence: `docs/quality/benchmarks/evidence/nqa004-failed-reload-2026-12-05.json`.
**Next action:** select the next ready QA repair and checkpoint it in small commits.

**QA register checkpoint (2026-12-05):** D-023 is closed as a false positive: no `/api/voice/transcribe`
route is registered; the actual `/v1/spaces/:spaceId/voice/transcribe` is behind Router JWT/Product
session verification and the Product-session route allowlist. D-045 remains open for live staging
acceptance: source has cancellation guards (`f46653d0`) and J2.3's held-response race passes in all
four browser-plan projects (`47503071159`), but the QA account has only one Space. **Next action:**
audit D-025's catalog-snapshot fallback pricing and identify a safe monitor/refresh contract; do not
change price authority based on an unverified snapshot.

**D-024 checkpoint (2026-12-05):** Source audit confirms one STT reservation covers primary Whisper and
fallback Qwen. A timeout returns no provider generation ID, yet a successful fallback settles the
single reservation using fallback usage. The primary request may or may not incur a provider charge;
no receipt/lookup contract is verified. `dictation-stt.test.ts` passes 17/17 in CI but mocks provider
billing. **Ruling:** keep D-024 open and do not fabricate a primary-attempt cost or release the
unknown reservation until provider receipt/lookup semantics exist; cost if wrong: conservative
unresolved reservations persist and fallback may still undercount actual provider spend. Resume when
post-timeout OpenRouter reconciliation/idempotency semantics are evidenced. **Next action:** inspect
D-025's static catalog and rate-card fallback path without changing prices.

**D-025 checkpoint (2026-12-05):** The catalog snapshot is dated 2026-11-30; static list × 1.1 is
used for platform preflight/fallback estimates. Final settlement prefers verified OpenRouter
generation cost, so the snapshot does not establish an ordinary settled-charge defect. The official
public catalog read on 2026-12-05 showed the default model's headline rate at $0.15/$0.50 per 1M
tokens versus the committed $0.105/$0.34; this is not a routed provider receipt. Full model catalog
fetch failed from shell networking, so no prices or access changed. **Ruling:** preserve verified
provider cost as settlement authority; treat catalog as estimation evidence — prevents false billing
claims — cost if wrong: reservation estimates remain low when provider receipts are missing. Resume
with full public catalog in a connected build environment and an approved price-drift policy.
**Next action:** run focused CI and staging health after the D-033/D-034 source checkpoint is pushed.

**D-033/D-034 ruling:** route non-notification DLQs to the existing environment-matched admin DLQ
consumers, while keeping Notifications' own consumed DLQs; remove payload values from admin error
logs — restores persistence of exhausted messages and reduces sensitive-data exposure in logs —
cost if wrong: shared admin ingestion may increase queue contention, and queued payloads remain stored
in the existing operator-review table.

**D-033/D-034 source checkpoint (2026-12-05):** `f72ecee0` routes producer DLQs to the scoped admin
consumers and corrects production channel sessions. Staging deploy `47506104717` succeeds; health is
11/11. CI `47506104685` passes lint, full TypeScript, queue topology contract 24/24 and existing admin
DLQ contract 2/2. Broad repository test stages fail in unrelated existing cases. Independent review
found no production redirection and flagged that old per-service queue backlog is unknown; check
queue depth before any production release. No test message was published, so live message consumption
remains unverified. The payload-redaction regression is being moved into the CI-executed contract
suite after discovering the admin package's `queue.test.ts` is not run by CI.
**Next action:** push the payload-redaction regression in `tests/contract/admin-dlq.contract.test.ts`
and inspect its focused CI result; then continue the next ready QA defect without a production rollout.

**D-033/D-034 verification checkpoint (2026-12-05):** follow-up `71313296` places the payload-log
redaction assertion in the CI-executed admin DLQ contract. CI `47506964030` passes lint, full
TypeScript, `admin-dlq.contract.test.ts` 3/3, `queues-remaining.contract.test.ts` 24/24, and the
generated inventory check. The broad suite remains red: repository unit/integration 375 failed /
3,026 passed; cross-layer contracts 2 failed / 177 passed; package/worker 29 failed / 5,419 passed / 7
skipped; native Node tests also have baseline failures; conformance 4/4. Staging deployment
`47506964008` completed with health 11/11. No test message was sent to a queue. **Ruling:**
keep D-033/D-034 open until the authorized production release path is approved and old DLQ backlog
depth is checked — staging code does not alter production and old queues may contain messages — cost
if wrong: affected production DLQs remain without their intended consumer until a future release.
**Next action:** finish source-only D-035 caller tracing; before any production DLQ rollout inspect
the old per-service queue depths and preserve/drain any backlog safely.

**D-035 ruling:** retain the `space_trigger` and `space.provision` consumer branches as defensive
compatibility handlers despite no producer in this repository; remove only the `threads` worker's
unused producer binding — preserves legacy message tolerance while shrinking an unnecessary worker
capability — cost if wrong: an untracked external producer that depended on the unused binding would
need a supported binding restored before it could send. No code path in the repository calls it.

**D-035 audit checkpoint (2026-12-05):** source search and history review confirm all current channel
queue producers use `inbound_channel` or `provider_event_reference`; Space trigger wakes dispatch
directly through the Agent DO and do not enqueue `space_trigger`. Space provisioning is handled by
the Spaces outbox → Provisioner queue; no producer emits the Workflows `space.provision` variant.
`threads` has no `SESSIONS_QUEUE` source reference and no external service depends on its producer
binding in the repository. Removed its top-level, staging and production bindings and updated the
contract to prevent reintroduction. Commit `05dfb604` is pushed. CI `47508021580` passes lint, full
TypeScript, queue topology contract 24/24 and inventory check; broad tests remain red on the recorded
baseline. Staging deploy `47508021618` succeeds with health 11/11. No queue messages were sent, so
message handling is not live-tested. **Next action:** identify the next source-ready QA defect and
continue; retain the D-033/D-034 production/backlog gate.

## Paused plan — Single-owner bots, groups, caller-pays billing, and bot/chat terminology

See the [implementation plan](../research/single-owner-bots-groups-caller-pays-and-rename-plan.md).
P0–P7 implementation is complete and deployed. P3.3.5 cross-owner billing/host-pool acceptance and
P7.2.3 cross-owner extension acceptance need an already authorized second staging owner plus natural
quota. P7.3.2 historical `/projects` 500 correlation needs an authenticated builder session or
request-correlated staging logs. No further code-only task is ready in this plan. Resume the blocked
acceptance when these prerequisites exist; do not bypass verification or create another account.

**Ruling:** cap groups at 10 bots including the host, bot-to-bot depth at 2 hops, and replies at 3
per human message — this bounds fan-out and spend — cost if wrong: large teams or deeper workflows
must split across groups.

**Ruling:** Cap groups at 10 bots including the host, bot-to-bot depth at 2 hops, and replies at 3
per human message — this bounds fan-out and spend — cost if wrong: large teams or deeper workflows
must split across groups. These initial limits are specified in the plan and must be enforced in P1
and P3.

## Paused plan — Single Project Tier 6 runtime

See the [plan](../research/single-project-tier-6-runtime-plan.md). It governs S4 and related S3/U10
execution and erasure work. Reuse the managed-services ledger for overlapping evidence.

- [x] **SPR01 — Inventory and contract.** Trace all runtime starts, including attachment
  tools, extension tools, prewarm and restore, across Project and branch scopes. Map each caller
  to the main runtime, a container-free service, an explicit external tool, or historical cleanup.
  Record the first locally verifiable admission or routing gap and the existing erasure coverage;
  the source map and existing erasure routes are documented in the
  [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR01 — Revalidate the runtime-start inventory on the active branch.** Current source routes
  Project main execution, video audio/frame extraction, scanned-PDF rendering and Project-native
  extension execution through `sandbox:<space>:<project>`. Project `MEDIA_SANDBOX` and
  `DOCUMENT_SANDBOX` references remain for historical erasure/discovery, not new Project starts;
  explicit AgentPort/tunnel execution remains separately authorized. Four focused routing,
  attachment and specialist-workspace suites pass 56/56; Agents typecheck and `git diff --check`
  pass. No additional local SPR01 code gap was found. Keep Cloudflare lifecycle and erasure acceptance
  blocked separately as recorded below.
- [x] **SPR02 — One allocation and image profiles.** Enforce Project-wide admission across
  branches, select approved capabilities before starting, and fence image replacement and recovery.
  - [x] **SPR02.1 — Stable Project runtime identity and branch admission.** Project branch IDs
    resolve to `sandbox:<space>:<project>` while retaining the exact branch in invocation scope.
    Race branches now participate in Project-main generation, active-branch fencing, writer
    admission and snapshot retention. In unified-workspace mode, the Workspace Coordinator
    hydrates and stages its run branch; the shared Durable Object serializes Container/workspace
    routes. `ToolSandboxDO` tests pass 37/37; DynamicSandbox, routing and execution tests pass 68/68;
    Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
  - [x] **SPR02.2 — Host-owned capability admission for Project images.** Approved dynamic
    `TOOL_SANDBOX` pins can declare a unique Project profile ID and immutable capability list.
    Authenticated operation requirements are checked against the current Project base image before
    execution registration, writer reservation, billing/capacity admission or Container start. A
    missing capability returns a structured error with only fully matching profile IDs present in
    the deployed image map.
    Current Project base image has no FFmpeg or PDF-render capabilities and no Project profile pin
    is configured. DynamicSandbox and container-policy tests pass 55/55; `ToolSandboxDO` tests
    pass 38/38; Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
  - [x] **SPR02.3 — Owner-selected Project image profile.** The owner/admin settings API now stores
    a requested image profile separately from its size tier under the existing optimistic version
    fence. Reads and writes expose only profiles meeting the tenant plan and whose exact image pin
    is present in the deployed DynamicSandbox image map. The selected size must meet the image
    minimum. Profile settings, audit rows and version 1 archives include the image profile; older
    archives default to `base`. Profile route, settings/archive and container-policy tests pass
    23/23; DynamicSandbox tests pass 44/44; Agents typecheck and `git diff --check` pass. The saved
    request is not applied to a running Container yet; SPR02.4 owns the checked replacement.
  - [x] **SPR02.4 — Checked image replacement and recovery.** DynamicSandbox resolves the saved
    Project image from trusted D1, verifies its exact deployed digest, capability declaration,
    minimum size and current plan before execution/resource admission. A durable replacement intent
    fences the prior generation as `recovery_required`; the old Container and billing hold must be
    confirmed stopped/settled before the new selection and next generation can start. Uncertain
    stop/start outcomes remain fenced until inspection reconciliation. Image-specific snapshots are
    marked `reference_dropped` and never restored to the replacement; the new image hydrates from
    checked Project workspace content. Stop/start uncertainty, stale pins, capabilities and checked
    workspace recovery pass in the local fixtures. The focused regression set passes 139 tests
    across eight suites; Agents typecheck and `git diff --check` pass. No Cloudflare image was built,
    deployed or started live.
- [x] **SPR03 — Migrate native tool callers.** Route video audio, video frame, PDF and
  extension native processing through the Project runtime while preserving isolation and operation
  limits.
  - [x] **SPR03.1 — Video audio extraction.** The prebuilt caller carries the active Project into
    the authenticated attachment route. Project video extraction now targets
    `sandbox:<space>:<project>` through DynamicSandbox when enabled, with host-created
    `media.audio_extract` admission. The route preserves input, 60-second extraction, base64 and
    output bounds, and forwards capability/profile errors. Projectless video fails before R2 read;
    ordinary audio remains on the container-free transcription service. Attachment route and
    prebuilt caller tests pass 22/22; Agents typecheck and `git diff --check` pass. No live image or
    provider operation was run.
  - [x] **SPR03.2 — Video frame sampling.** The authenticated frame-analysis route now requires
    Project context before reading R2, and calls `sandbox:<space>:<project>` through DynamicSandbox
    or the legacy main runtime with host-created `media.frame_extract` admission. It preserves the
    owner toggle, task ownership, Space egress and attachment revalidation, 0/10/20-second sampling,
    frame/JPEG/output bounds, image validation, quota accounting, timestamps and provenance.
    Projectless requests cannot create a specialist allocation. Attachment route and prebuilt tests
    pass 24/24; ToolSandbox and DynamicSandbox tests pass 89/89; Agents typecheck and
    `git diff --check` pass. No provider operation or live image was run.
  - [x] **SPR03.3 — Scanned PDF rendering.** Project-scoped `attachment.ocr` PDF requests target
    `sandbox:<space>:<project>` through DynamicSandbox or the main runtime with host-created
    `document.pdf_render` admission. The route preserves task/Space owner and egress checks, daily
    OCR quota accounting, the 1 MiB PDF input limit, five-page window, 8 MiB renderer response cap,
    page image checks and untrusted OCR provenance. Projectless scanned PDFs return
    `scanned_pdf_project_required` before body reads, quota reservation or runtime calls; they cannot
    start a Space Assistant DocumentSandbox. Attachment route/prebuilt tests pass 28/28; ToolSandbox
    and DynamicSandbox tests pass 90/90; Agents typecheck and `git diff --check` pass. The checked-in
    base has no PDF capability or selected deployed profile, so Project rendering remains fail-closed
    until an approved image profile is available. No provider operation or live image was run.
  - [x] **SPR03.4 — Extension native tools.** Project Bash, managed environment execution,
    prewarm and image-tagged stored scripts recheck the live native grant, active Project install,
    approved image and `extension.native_execute`, then execute on the exact owner-selected image in
    `sandbox:<space>:<project>`. Project artifact import/export uses checked workspace copies with
    idempotent digest recovery. Explicit AgentPort/tunnel execution stays independent; old sidecar
    status/reset/receipt routes remain for cleanup and historical allocations. Seven focused suites
    pass 136/136; Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR04 — Retire direct specialist execution.** Stop new first-party Project
  allocations in Document/Media sandboxes after the replacement routes pass. Preserve cleanup,
  reconciliation and erasure of historical runtimes.
  - [x] **SPR04.1 — Gate Project-scoped specialist execution.** Project-scoped `/exec` and
    `/prewarm` on DocumentSandboxDO and MediaSandboxDO return `project_runtime_specialist_retired`
    in the shared allocation admission hook before execution receipts, reservation, billing or
    Container start. Main-runtime attachment routes and historical cleanup remain available.
    ToolSandboxDO, DynamicSandboxDO, specialist-workspace and attachment caller tests pass 146/146;
    Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
  - [x] **SPR04.2 — Reconcile specialist discovery and deployment metadata.** Project `runtime.list`
    and `runtime.find`, managed environment availability and command/planned-runtime resolution expose
    only the exact deployed dynamic TOOL_SANDBOX images carrying `extension.native_execute`. Project
    image-tagged calls fail before resolving a sidecar; the Project runtime catalog and installation
    route admit only these same native-capable images, and blueprint runtime requirements fail closed
    without one. Projectless catalogue and sidecar behavior remains. Agents discovery, environment and
    CodeRunner suites pass 35/35; Spaces blueprint tests pass 28/28. Agents/Spaces typechecks, Shell
    build/type validation and `git diff --check` pass. Fixed specialist pins/bindings remain for
    Space Assistant execution and historical cleanup. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
  - [x] **SPR04.3 — Verify historical cleanup and recovery paths.** Cleanup seeds the stable legacy
    Document (`sandbox:<space>:<project>`) and Media (`attachment-media:<space>:<project>`) names,
    dispatches exact registered historical objects, and retains failed receipts for retry before
    workspace erasure advances. Five cleanup/runtime suites pass 132/132; Agents typecheck and
    `git diff --check` pass. Arbitrary unregistered historical DO IDs cannot be enumerated and the
    provider snapshot purge API is unsupported; see the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [ ] **Paused · SPR05 — Local acceptance complete; live acceptance blocked.** All seven local
  criteria are verified and mapped below; the separate Cloudflare acceptance remains open.
- [x] **SPR05.1 — Shared Project allocation and isolation.** Concurrent Shell, FFmpeg and PDF
  requests across branches share one runtime generation, provider admission and billing reservation;
  a second Project receives a separate runtime identity and allocation under the same tenant quota.
  DynamicSandbox and routing tests pass 57/57. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR05.2 — Admission and authority failures.** Missing capabilities, attachment ownership,
  air-gap egress, revoked Project extension grants, Project deletion and unavailable writer/compute
  admission are mapped to local fixtures. New regressions prove a revoked extension grant stops
  before runtime lookup and an unavailable compute-admission binding stops before billing or start.
  Six Agents suites pass 138/138; Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR05.3 — Replacement and recovery safety.** Profile replacement, lost-claim recovery,
  interrupted starts, unknown stop outcomes, checked Project workspace hydration, and runtime
  scratch isolation are mapped to local fixtures. Four Agents suites pass 118/118; Agents typecheck,
  container server syntax checks and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR05.4 — Container-free and Project attachment paths.** Ordinary audio transcription and
  image analysis explicitly assert no Media or Project runtime calls. Authenticated Project video
  audio, bounded frame sampling and scanned-PDF tests assert main-runtime identity, capability
  admission, owner/egress gates, limits and no specialist fallback. Three Agents suites pass 43/43;
  Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR05.5 — Explicit external tools.** Agent37 and tunnel fixtures enforce explicit
  owner/user routes, project or machine grants, scoped filesystem access and selected artifact
  transfers. A managed Project shell or extension capability denial does not fall back to a local
  computer. Five Agents suites pass 56/56; Agents typecheck and `git diff --check` pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR05.6 — Erasure and tombstone.** Historical Document/Media and registered sidecar
  cleanup, retry receipts, Project tombstone barriers, and truthful provider outcomes are mapped
  to local fixtures. Three Agents suites pass 114/114; Agents typecheck and `git diff --check`
  pass. See the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
- [x] **SPR05.7 — Evidence and live boundary review.** All seven criteria are mapped to local
  fixtures in the SPR ledger, with mock/local evidence separated from deployed behavior. Readiness
  review found no local SPR work remaining; the live acceptance is blocked as recorded below.
- [ ] **Blocked · Separate live acceptance.** Requires approved jurisdiction-specific Sandboxes/D1/R2
  configuration and access policy, a deployed Project image with the required capabilities, and an
  authorized Cloudflare journey for cold/warm allocation, capacity/billing, stop/reconciliation,
  recovery, snapshot retention and erasure. Physical snapshot purge is unsupported, and historical
  unregistered Durable Object IDs are not enumerable through the available namespace API. No live
  operation or deployment ran; keep rollout gated.

**Owner decision 2026-11-29 (sandbox consolidation):** `DynamicSandboxDO` is the only container. The Tool,
Document and Media sandbox classes, bindings, container entries and Dockerfiles were deleted, the base
image preinstalls ffmpeg and poppler, `DYNAMIC_CONTAINERS_ENABLED` was removed, and wrangler migration
`v18-retire-tool-document-media-sandboxes` deletes the three classes. No legacy erasure inventory is kept for
them (owner confirmed no live runtimes). Local evidence only; see
[sandbox-consolidation](../research/sandbox-consolidation.md). Deployment and live acceptance stay separate.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
local evidence from live evidence in the [SPR ledger](../research/single-project-tier-6-runtime-progress.md).
SPR05.1–SPR05.6 test counts and results remain on their checked task rows. Agents typecheck and
`git diff --check` pass; no live provider operation or deployment ran. Readiness review found no
independent ready work in the earlier APW, PW, S/U, SC, U, K, EP, TBR or P entries; their exact
policy, authority, jurisdiction, price and deployment dependencies remain recorded. The reconciled
AgentPort and AgentPhone reviews also found no source-only work without verified provider/API or
commercial evidence. The first ready task was the requested WhatsApp member-phone regression suite;
it is now complete at 20/20, with Agents typecheck and `git diff --check` passing. The post-test
review initially found no independent local task. A final APW07 audit selected a barrier-driven
local race regression for cancellation after publication authorization while the Artifact Worker
request is pending; it now passes 16/16. This verifies the integration helper's host contract only,
not real Agent DO permit storage or deployed Coordinator behavior. A follow-up source review found
that validation receipts omit the already-checked worker source-base pin, so that local lineage task
is now complete: 39/39 across four focused suites, Agents typecheck and `git diff --check` pass.
The delegation-admission test fixture was also corrected to use its declared local worker model.
APW08 budget-resume coverage now passes 17/17, with Agents typecheck and `git diff --check` passing.
Saved actor/Project scope revalidation also passes in the 19/19 delegation suite. Current
runtime-route revalidation on resume passes in the 20/20 suite. The stale workspace-checkpoint pin
regression now passes in the 22/22 delegation suite, Agents typecheck and `git diff --check` pass.
The current Project assistant-access gate also passes revoked/unavailable regression cases (2/2),
with Agents typecheck and `git diff --check` clean. Approval-resume contract and parent start-fence
coverage now passes 30/30 across four focused suites. Next is the APW08/PW/EP caller and contract
readiness review. Live and other policy/contract/provider/practitioner acceptance remains separate.
The SPR01 inventory was refreshed on the active branch: current Project main, attachment and native
extension execution use the stable Project main object, while specialist namespaces remain for
historical cleanup/discovery. Four focused routing/attachment/specialist suites pass 56/56, Agents
typecheck and `git diff --check` pass. No further local SPR01 implementation gap was found; the
separate live lifecycle/erasure blocker remains. **Exact next action:** continue the queued APW08
recovery and topology readiness review.

## Paused plan — Managed services and sidecar runtime

**Managed services and sidecar runtime.** See the [plan](../research/managed-services-and-sidecar-runtime-plan.md)
and [progress ledger](../research/managed-services-and-sidecar-implementation-progress.md).

- [x] **S/U · S1 — Reconcile current source and activate the first ready implementation gap.**
  Complete milestone S1 from the managed-services plan using this branch's current source; refresh
  coverage for plan sections 1–20 and inherited U01–U12, reusing later implementation evidence and
  marking policy/provider/deployment dependencies precisely. Keep gates disabled and preserve data.

- [x] **S/U · S3/U10 — Require registered host identity before Project runtime work.**
  `ToolSandboxDO.registerWorkspaceRuntime` now rejects a missing or mismatched host-derived name
  and fails closed if the Project runtime registry is unavailable. Agents typecheck and
  `git diff --check` pass; no tests, migration or deployment ran.

- [x] **S/U · S3/U10 — Finish the Project runtime erasure caller audit.**
  Project execution/workspace and sidecar artifact transfer/list/outcome routes register their exact
  host-derived Durable Object names. Direct Project video and scanned-PDF attachment routes now do
  the same for Media and Document sandboxes; Media identity validation matches its
  `attachment-media:…` name. D1 first-touch registration is conditional on no erasure tombstone.
  Feature-off private-state backup/restore, runtime snapshot references, cleanup namespaces,
  provider deletion queues and residual provider/historical namespace limits were reconciled in the
  progress ledger. Agents typecheck and `git diff --check` pass; no tests, migration or deployment ran.

- [ ] **Blocked · S/U · S3/U10 — Regional and deployed erasure acceptance.** The local caller audit
  is complete. Resume after jurisdiction-specific Sandboxes/D1/R2 configuration and access policy
  are approved and an authorized deployed erasure journey verifies each runtime receipt. Cloudflare
  exposes no supported physical snapshot purge in this code; provider snapshot deletion/expiry
  evidence remains separate. Historic sidecar Durable Objects created before registry registration
  cannot be enumerated through a namespace API, so inventory completeness for those objects also
  needs an accepted migration or provider-supported discovery path.

**S1 checkpoint:** the progress ledger now maps sections 1–20 to their owning implementation and
evidence records, and the U01–U12 matrix was reconciled against the current branch. U06–U08 remain
blocked on the absent supported runtime adapter/flush contract; U09's local private-state and
restart metadata remain feature-off; U11's supported cost alerts remain informational; U12's
dependency staging is wired. The source audit found one actionable U10 gap: current Project
execution/workspace callers send a host-derived object name, but `ToolSandboxDO.registerWorkspaceRuntime`
silently skips erasure registration if it is missing. Source review only; no tests, migrations,
deployment or live acceptance ran. This historical gap is fixed by the checked U10 checkpoints below.

**Latest S3/U10 checkpoint:** caller search also found direct Project video and scanned-PDF requests
to MediaSandboxDO and DocumentSandboxDO. Those routes now send the exact runtime identity, and
MediaSandboxDO validates its actual `attachment-media:…` Durable Object name. Runtime identity and
tombstone-conditional D1 registration now cover the reachable execution, workspace, artifact and
attachment paths. The source audit found no further local fix. Regional/deployed acceptance, physical
provider snapshot deletion evidence and discovery of historical unregistered sidecars remain
blocked as detailed above. **Next action:** no S/U source-only task is ready; resume this plan when
one of its recorded runtime, provider, policy or deployment dependencies changes, and recheck the
parked plans for newly ready work.

**S/U remaining-work review:** supported S2 account, grant and entitlement lanes are implemented
locally. U05/U06 still require a supported runtime transport contract; U09 backup use requires
approved key and jurisdiction bindings; U10 has only the regional/deployed/provider limits above;
U11 lacks authoritative invoice/billed-idle feeds and deployed cost measures; U12 awaits CI event
and image-parity evidence. Modal has a separately hosted, gated Node service and local journal, but
no Agents binding/caller or authoritative per-sandbox cost receipt. Its create path remains blocked
until pricing, metering and provider acceptance are defined. Other open S/U rows retain their exact
product, provider and live gates in the plan and progress ledger.

**Queue readiness:** PW worker-branch retention is blocked on owner policy. APW open work is blocked
on cost/quality, retention, task-control or staging acceptance contracts; APW07–APW09 point to
owning plans. S/U has no source-only task: regional/deployed erasure acceptance and historical
namespace discovery need jurisdiction/provider support. SC03 still lacks explicit durable native
invocation consent, alarm-safe current-authority revalidation and pre-dispatch Billing admission;
SC04 lacks owner-approved Space/Project caps. The Unified plan's current executable code work is
tracked by S/U, SC, PW, K, EP, TBR and P; its remaining workspace/runtime acceptance needs authorized
deployed/provider evidence. Preserve `infra/scripts/__pycache__/` and keep rollout defaults disabled.

## Paused plan — Mature Knowledge platform

**Mature Knowledge platform.** See the [plan](../research/mature-knowledge-platform-plan.md) and
[progress ledger](../research/mature-knowledge-platform-implementation-progress.md).

- [x] **K15 — Reconcile managed-index follow-up against scoped retrieval/deletion.** Current
  extension publication filtering and host rehydration are recorded in the K ledger and
  [follow-up](../extension-search.md#follow-up-for-managed-private-indexes). AI Search remains a
  disabled candidate; its metadata map, identifier/list limits, freshness and cleanup contract are
  not proven.
- [x] **K26 — Report actual bounded retrieval result counts.** RAG now emits hit counts on cached
  and uncached search events; Knowledge passes the count through the bounded privacy-safe telemetry
  and records it in Analytics Engine. RAG/Knowledge typechecks and `git diff --check` pass; no tests,
  deployment or live acceptance ran.
- [x] **K19 — Reconcile and fence the signed extension Knowledge search API.** The SDK result includes
  source content hash/revision and bounded citation coordinates. The Knowledge service now fails
  closed if document deletion or publication revision changes during retrieval. Knowledge typecheck
  and `git diff --check` pass; no tests, deployment or live acceptance ran.
- [x] **K18 — Add an owner-only collection-scoped search preview.** Project owners/admins can preview
  up to three passages against one exact published collection revision. The owner route and signed
  extension route share the same pre-ranked document fence, current source/chunk rehydration,
  deletion check and final publication revision fence; the Project Shell displays plain-text source
  passages and line/heading provenance. Knowledge typecheck and targeted Shell typecheck pass;
  `git diff --check` passes. Full Shell typecheck remains blocked by stale `.next/types` references
  to four missing routes. No tests, deployment or live acceptance ran.
- [x] **K20 — Fence Space-shared channel Knowledge grants at result handoff.** Channel dispatch now
  re-reads each used collection revision and the Space-shared installation grant immediately before
  passing passages to the extension runner. A changed or unavailable authority clears all retrieved
  context, records a failed dispatch, and requires human review. Agents typecheck and
  `git diff --check` pass; no tests, deployment or live acceptance ran.
- [x] **K26 — Instrument publication-scoped retrieval outcomes.** The shared extension/owner preview
  helper records fixed surface/outcome labels plus bounded latency and returned-hit count. It emits
  no query or tenant/Space/Project/publication/document/installation identifiers, and Analytics
  errors cannot alter retrieval. Knowledge typecheck and `git diff --check` pass; no tests,
  deployment or live acceptance ran.
- [x] **K21 — Add D1-backed result-cache freshness fencing.** Migration 0284 seeds and advances a
  per-tenant/Space source generation for canonical content, Space/member access, Project ACL,
  publication and website connection changes. Grounded KV and semantic-vector caches bind to the
  exact generation while preserving the separate deletion generation. Knowledge/RAG typechecks and
  `git diff --check` pass. No tests, migration apply, deployment or live acceptance ran; cache gates
  remain false.
- [ ] **Blocked · K21 — Deployed freshness acceptance.** Resume after separately authorized migration
  apply and deployed update/revocation/delete race evidence. Keep cache flags false until accepted.
- [ ] **Blocked · K20 — Agent semantic response-cache identity/effect contract.** Its caller currently
  provides only tenant/Space and query; session memory, Project/user/role and effect/extension-grant
  scope are absent. Resume when a host-owned contract can identify reusable read-only responses and
  their exact authority revisions. Keep both Agents and Knowledge cache flags false meanwhile.
  MS-11 landed the key-only `responseCacheIdentity` (agents `shared/`); still missing before any serving: caller `memoryRevision`, `grantRevision` and read-only effect classification.
- [ ] **Blocked · K15 — Implement and validate isolated managed-index adapter.** Resume after exact
  pre-retrieval scope fields and limits, current publication/source revision mapping, asynchronous
  deletion/retention and isolated cost evidence are established. Keep general user search on its
  current exact D1/Vectorize ACL paths and leave all provider gates off.

**Latest K21 checkpoint:** the D1 source-generation fence is implemented locally across current
content and D1 access/publication mutation paths. The shared Agents response cache remains disabled
because freshness does not establish safe caller/effect identity. No migration or deployment ran.
**Next action:** K21/K20 rollout acceptance remains parked. EP06's exact-install monthly credit and
unpriced resource-unit views are now complete locally; its remaining resource pricing/cap and
provider/live acceptance dependencies are recorded below.

## Paused plan — Extensible platform and managed resources

**Extensible platform and managed resources.** See the [plan](../research/extensible-platform-and-managed-resources-plan.md)
and [platform progress ledger](../research/platform-completion-and-guided-templates-progress.md).

- [x] **EP06 — Show exact-install current-month credit usage against its approved cap.** The owner
  usage route now returns the exact current installation budget revision, month-to-date settled
  `infra_credits`, unexpired held reservations and remaining cap under Billing's UTC month window.
  It uses tenant/Space/Project/install filters. Spaces typecheck and `git diff --check` pass; targeted
  Shell typecheck passes. Full Shell typecheck remains blocked by four stale `.next/types` route refs.
  No tests, deployment or live acceptance ran; resource gates remain off.
- [x] **EP06 — Show exact-install unpriced resource-unit totals.** The owner view now reports this
  UTC month's `extension_resource_requests` as invocations, `extension_resource_jobs` as job units,
  and `extension_resource_bytes` as request/response payload bytes, all scoped to the exact
  tenant/Space/Project/install. No provider cost is inferred.
- [ ] **Blocked · EP06 — Cross-resource quotes and reservations.** Workflow credits are admitted and
  settled through Billing, while resource invocations, job units and payload bytes are recorded
  separately as unpriced usage after the effect. There is no approved resource-unit price or unit-cap
  contract from which to calculate a safe cross-resource quote. Resume after the owner-approved
  resource pricing/cap contract exists; do not convert units into credits locally.
  Update: the owner-approved versioned unit price table (D8, MS-14) has landed locally as `priceExtensionResourceUnits` (mock/local only); quotes and reservations still wait on MS-15 to MS-17.
- [ ] **Blocked · EP06 — Provider cost and deployed lifecycle acceptance.** Owner inventory exposes
  declared/current provider connections, cleanup receipts and bounded job receipts. Provider invoices,
  shared-overhead reconciliation and deployed cleanup/export/uninstall outcomes need authorized
  provider and live acceptance evidence.

**Latest EP06 checkpoint:** the owner view reports exact-install UTC-month settled and held internal
credits, approved cap/revision, invocation totals, job units and request/response payload bytes. The
Spaces worker and targeted Shell typechecks plus `git diff --check` pass. The full Shell typecheck is
still blocked by stale generated `.next/types` references. No tests, migration, deployment, provider
call or live acceptance ran; resource gates remain off.
**Next action:** park EP06's remaining cross-resource pricing/cap and provider/live evidence gates;
resume the active plan shown below.

## Previous plan checkpoint — Template business roles and member onboarding

**Template business roles and member onboarding.** See the [plan](../research/template-business-roles-and-member-onboarding-plan.md)
and [progress ledger](../research/template-business-roles-and-member-onboarding-progress.md).

- [x] **TBR11 — Reconcile direct scheduled-script run-budget admission.** Source inspection found
  the script can invoke nested operations; its Project daily-cap hold is fixed at one credit and is
  created only when that cap is enabled. `settle_run` does not enforce the hold amount, while direct
  jobs cannot receive `max_run_credits` through the owner API. A run-only hold cannot bound nested
  effects, so the scheduled identity/revision alone is insufficient for a consumed per-run ceiling.
- [ ] **Blocked · TBR11 — Atomic per-effect scheduled-script ceiling.** Resume after a host contract
  can bind an owner-approved direct-job ceiling to exact current job identity/revision and consume it
  across nested effects before each effect. Reconciliation must preserve unknown outcomes and actual
  usage; do not borrow creator/owner grants or treat the current post-run usage tally as admission.
- [x] **TBR12 — Prevent duplicate member-onboarding actions.** `SpaceMemberOnboardingPanel` now
  locks concurrent invitation/proposal mutations, disables repeated submit/revoke actions, labels
  the active action, and sets `aria-busy` on the active form/button. The targeted Shell typecheck and
  `git diff --check` pass; no tests, browser, deployment or live acceptance ran.
- [x] **TBR08 — Audit acting-member assistant clamps at extension-resource dispatch.** The current
  Project effective role now gates typed workflow resource operations and direct Gadget operations
  at Agents dispatch: viewers can use only exact read operations; writes and unknown mappings deny.
  Space-only answer caches were removed from `/agent/run` and Knowledge search because they could
  return answers across Project/role scopes. The remaining grounded-result cache includes Project,
  role and user. Agents/Knowledge typechecks and `git diff --check` pass; no tests, deployment,
  provider call or live acceptance ran.

**Latest TBR08 checkpoint:** `WorkflowRunDO` revalidates its actor, membership and installation on
each effect. The Agent host then resolves the current Project role through `enforceRunGates` before
dispatch. Previously the direct `extension.resource.*` and `extension.gadget.*` branches bypassed
the viewer filter in `ScriptToolSurface`; they now allow only exact reads for viewers. The
Space-scoped semantic full-response cache also bypassed that host gate and could return another
actor's Project data; `/agent/run` no longer reads or writes that shared response cache. Knowledge
search also stopped reading its legacy tenant/Space-only answer cache, whose Vectorize filter
omitted Project, role and user. Its grounded-result cache still keys by exact Project, role-rank and
user. TBR08 remains PARTIAL for other channel, provider, cache and delegation surfaces. TBR11's
direct-script ceiling remains blocked on an owner-approved per-effect admission contract.

**Next action:** continue with P05 from the ordered platform plan: trace whether current host
authority can represent Space-shared provider connections across signed dependencies, activation,
owner selection and revocation; do not infer beneficiary, payer or shared authority.

## Parked plan — Platform completion and guided templates

**Platform completion and guided templates.** See the
[plan](../research/platform-completion-and-guided-templates-plan.md) and
[progress ledger](../research/platform-completion-and-guided-templates-progress.md).

- [x] **P05 — Trace Space-shared provider-connection scope.** Reconcile signed Blueprint
  dependencies, activation, owner connection selection and revocation against current host
  authority. **Latest checkpoint:** source trace complete; current records cannot express a safe
  Space-wide connection. See the P05 ledger entry. Keep the broader P05 requirement partial and
  the provider path gated.
- [x] **P06 — Continue the bounded customer voice-package caller.** Reconcile the installed signed
  phone package's owner dashboard and operations against current installation, line, call-pin and
  provider records. The source trace found the existing bounded scope already covers owner-published
  settings, revision history/rollback drafts, synthetic scenarios and exact-install line/call/cost
  status. P06 remains partial for first-party signed distribution/catalog, managed provisioning,
  verified cost/quality and deployed carrier acceptance; those need publisher/provider evidence.
- [x] **P07 — Fail closed on custom worker-model capability claims.** Reconcile the custom-model
  manifest and worker-selection/resume paths. A custom model has no trusted modality/context/tool
  profile today; do not infer capability from its base model or adapter ID. Enforce current private
  route and required-capability fences after saved-session model restoration. The host now rejects
  unsupported required-capability selections, prevents resumed worker settings from changing a
  local-only or BYOK route, and rechecks current model evidence after restoration. Custom-model
  capability selection itself remains unavailable.
- [x] **P08 — Reconcile bounded sampled-frame authorization and quota.** Trace current attachment
  ownership, owner opt-in, feature gate, egress, size/time limits and OCR/visual quota at the route
  and provider handoff. The route now rechecks active Space/tenant, current owner opt-in and egress,
  and the exact unexpired task attachment before media extraction, after extraction and immediately
  before model dispatch. P08 remains partial for deployed MediaSandbox/Workers AI and provider
  acceptance; no gate was enabled.
- [x] **P09 — Reconcile the disabled provider-training action.** Verify imports and every reachable
  `submit_training` caller against the current provider API/account, consent, dataset deletion,
  evaluation and billing contract. The owner lifecycle route reaches SpaceDO, which returns an
  explicit `training_unavailable` 501; import remains a separate existing-adapter path. No provider
  training API or billing call is reachable. P09 remains partial pending a verified provider/account,
  consent/data lifecycle, evaluation and billing contract.
- [x] **P10 — Reconcile signed extension update recovery.** Trace reachable Space-shared and
  Project-bound owner review/apply/status/recovery callers against exact publisher, installation,
  generation, dependency, runtime-drain and update-receipt fences. Implement a missing recovery slice
  only where current records enforce it; preserve unsupported migration/authority changes as gated.

**P10 checkpoint:** Space-shared review binds the signed source/candidate and exact installation; apply
rechecks the current paused version, publisher, candidate artifact, dependency closure and runtime
drain. Gadget migrations use deterministic operation keys and MicroApp receipts; the final pin change
and update receipt are atomic. Owner status lists durable receipts, and a retry with the same review
token returns the matching receipt. Project review/apply binds installation generation, source and
candidate manifest/artifact, publisher key, request ID and runtime drain. The reachable resume action
discovers staged receipts and revalidates the exact staged generation, both signed releases, compiled
artifacts and active publisher key before issuing a fresh token for the same request. Project recovery
is intentionally bound to the original receipt actor; another owner/admin cannot take over without a
separate authority contract. No current-record recovery slice was missing, so no code changed. P10/P24
remain partial for broader authority/connection/price changes, migration policy, cross-tenant artifact
rights, scanning/retention and deployed/live acceptance. Evidence is in the P ledger's P10 checkpoint.

**Parked requirements:** P01/P02 still need operator-attested resource separation, read-only receipts,
per-D1 baselines and deployed isolation; P03/P20 need product policy; P05/P06/P09 need verified
provider/marketplace terms, account and pricing contracts; P07 needs trusted custom-model capability
profiles; P08/P10/P24 retain provider/deployed acceptance and the broader lifecycle contracts. The
remaining P01–P24 dependencies are itemized in the linked progress ledger's current status index.
No additional local source-only P task is ready. Resume when a listed contract/evidence dependency
changes or relevant source changes.

## Reconciled plan — AgentPort managed messaging providers

See the [plan](../research/agentport-messaging-providers-managed-resale-plan.md) and [progress
ledger](../research/agentport-messaging-providers-managed-resale-progress.md).

- [x] **Reconcile current AgentPort and messaging callers.** Trace provider adapter and reachable
  channel/event/session, consent, owner credential, billing, Knowledge and deletion paths against
  the current managed-services, channel, extension and shared-compute records. Separate code gaps
  supported by current authority from provider agreement, account, pricing, jurisdiction and live
  acceptance gates. Do not provision accounts, send messages, buy service or enable a provider.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
native Cloudflare Email lane, and reachable AgentMail and Telnyx-specific paths. AgentMail event
dispatch carries references and checks owner-selected routes; local unlink clears saved credentials
and revokes AgentPort access but does not erase upstream provider data. No ClawMessenger, Linq, Photon
or Sendblue adapter exists, and no current authority or records support implementing one. No tests or
typechecks ran; `git diff --check` passed. Evidence: the AgentPort messaging progress ledger.
**Next action:** reconcile AP01–AP06 against this branch's provider-neutral SDK, verified-capability
UI and AgentPhone gates. Keep AgentPhone absent and unavailable without verified provider evidence.

## Reconciled plan — AgentPhone and AgentPort adapter evaluation

See the [plan](../research/agentphone-agentport-adapter-evaluation-plan.md) and [progress
ledger](../research/agentphone-agentport-adapter-evaluation-progress.md).

- [x] **AP01–AP06 — Reconcile current capability, SDK and setup surfaces.** The generic operator-
  verified capability gate, provider-neutral typed AgentPort metadata and owner setup-scope UI are
  present. No AgentPhone adapter or current verified provider evidence exists; AP02–AP05 and live
  AP06 acceptance remain provider/API/commercial gates.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
ManagedServicesPanel shows only the newest currently verified capability and explicitly separates
scope from connection/live availability. SDK discovery is provider-declaration metadata only. No
AgentPhone support was found; Telnyx managed and streaming gates remain false. No tests or typechecks
ran; no provider action occurred. Evidence: the AP progress ledger.
**Handoff:** this reconciliation advanced to WhatsApp source tracing, which is complete. Focused
WhatsApp member-phone regression tests were then run and passed; remaining provider/phone acceptance
is blocked by the separate dependencies recorded in that plan. The post-test readiness review found
no next independent local task.

## Paused plan — WhatsApp member routing and extension testing

See the [plan](../../new%20plan/WHATSAPP-MEMBER-ROUTING-AND-EXTENSION-TESTING-PLAN.md).

- [x] **Reconcile current WhatsApp member, customer and test routing.** Trace the current shared
  inbound pairing, provider webhook, contact verification, membership/Project checks, extension
  execution, simulation and replay callers. The source review and first supported inbound-routing
  fixes are recorded in the [progress ledger](../research/whatsapp-member-routing-and-extension-testing-progress.md).

- [x] **Add one-turn customer extension simulation.** The Channels panel now runs the exact active
  WhatsApp handler through the no-capability isolate for an owner/admin with project access. Reply,
  answer-request and session-update outputs are staged for display; Knowledge/model answering,
  attachment reads, provider delivery and persistent session writes are excluded. Agent and
  targeted Shell typechecks passed; the full Shell typecheck still reports stale `.next/types`
  imports for missing generated routes. No tests, provider actions or deployment ran.

- [x] **Add member grants and verified contact routing.** Requires a multi-Space/project sender
  selection model that preserves the plan's per-member identity and current membership checks; do
  not reuse executive contacts or infer ownership from pairing.

  - [x] Add admin-managed WhatsApp member grants for Space or exact Project scope, including
    revisioned audit events. This grants record is not yet used to route inbound messages.
  - [x] Add member-started, short-lived single-use contact verification and a separate hashed
    multi-Space sender map. The signed inbound code proves contact control and binds the sender to
    the requesting member and Space; it does not use pairing or executive-contact records.
  - [x] Route verified senders to the current granted Space/Project assistant. Multiple choices
    require a sender-scoped, 30-minute `USE` selection. The Agent DO rechecks the exact contact,
    grant, Space membership, channel state, Project membership and current selection before
    transcript persistence, assistant execution and reply delivery.
  - [x] Add owner/member setup and route visibility, and an explicit Customer service only versus
    Staff and customers connection mode. The Channels panel manages exact-scope grants, self
    verification/replacement/revocation, current route selection and last successful use. The
    connection mode gates member and executive routing; customer-only inbound uses the customer
    extension path or remains in human review.

- [x] **Add isolated conversation replay.** The owner/admin Project inbox now replays a selected
  WhatsApp event through the current signed installation in a fresh isolate conversation. Active
  settings and optional current session state are snapshotted; edited input is transient. Replies,
  answer requests, Knowledge and tool behavior are staged through no-op simulation adapters. No
  provider effects or session writes run. The audit retains only bounded metadata and conversation
  deletion clears linked audit rows. Agents/Spaces typechecks and `git diff --check` pass; full Shell
  typecheck reports only stale `.next/types` imports for four missing routes. No tests, migration,
  provider action or deployment ran.

- [x] **Add a customer-service WhatsApp SDK example.** Build a versioned channel-only package
  example with owner-approved scoped Knowledge, bounded session state, staff escalation through the
  host inbox and documentation of the synthetic test/replay surfaces. Do not include provider
  credentials or claim unverified live behavior.

- [ ] **Blocked · Add bounded WhatsApp member phone testing — live acceptance.** Source routing and
  focused local regression coverage are complete; migration and real phone/provider acceptance
  remain open under the dependency below. Offer an optional, expiring single-use entry
  challenge for an authenticated member's verified sender, exact destination, Project and active
  extension installation. Keep every test turn on the customer handler before privileged routing;
  support explicit exit/revocation and show test status in the dashboard and chat.

  - [x] Implement source routing and status. Redemption runs before pairing, verification, member
    selection and executive commands. Test turns use their pinned customer handler and an isolated
    conversation/memory scope; the Agent DO rechecks current membership, grant, contact, destination,
    channel binding and installed version before handling and delivery. Explicit chat/dashboard exit,
    access-change revocation, retry receipts, inbox marking and chat labels are wired.
  - [x] **WhatsApp member-phone local regression tests.** A real-SQLite in-memory D1 fixture covers
    challenge redemption before pairing, duplicate provider retry, expired challenge, pinned
    customer-handler dispatch with executive routing disabled, active-session expiry/revocation, and
    idempotent exit. The Agent DO rejects a session when its current-authority check fails. Three
    Agents suites pass 20/20; Agents typecheck and `git diff --check` pass. No remote migration ran.
  - [ ] **Blocked — migration and live phone acceptance.** Requires separate authorization to apply
    migration `0289`, a configured test account, and provider/UI acceptance. No migration, provider
    message or deployment has run.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
webhook before pairing, verification, member route selection or executive commands. Active turns
forward only to the pinned customer handler with executive routing disabled and a separate Agent DO
conversation/memory scope. The Agent DO revalidates the contact, grant, Space/Project membership,
exact channel binding, test expiry and installed package version before handling and again before
answer, delivery and state persistence. Chat shows active/exit labels, the Project inbox marks test
events, and contact/grant/mode/channel/extension changes close active sessions and consume pending
challenges. Provider retry receipts retain only HMAC event keys for seven days. Migration `0289`
remains unapplied. The local follow-up adds webhook and Agent DO regression fixtures; three Agents
suites pass 20/20, Agents typecheck and `git diff --check` pass. Provider fetches are intercepted;
no provider message, migration, deployment or live phone acceptance ran. **Resume condition:** obtain
separate authorization to apply migration `0289`, configure a test account and authorize provider/UI
phone acceptance.

**Readiness review after the local tests:** all remaining unchecked plan items were rechecked against
their current queue entries and ledgers. The first pass found no independent local task; a final APW07
review identified a barrier-driven publication-race regression that does not require external policy
or provider access, so the queue now selects that task. Other remaining work depends on
policy/product contracts, jurisdiction/provider discovery, external pricing/API evidence, live
deployment access or practitioner validation. Their exact dependencies and resume conditions are
recorded in each plan section.

## Paused plan — Commercial cleaning Space template

See the [plan](../research/commercial-cleaning-space-template-plan.md) and [progress ledger](../research/commercial-cleaning-space-template-progress.md).

- [x] **Reconcile the existing Space Template and extension source.** The SDK has a portable,
  secret-free `SpaceBlueprint` contract and a private reference-template pattern. No commercial
  cleaning template, domain records, or operational integrations exist. Marketplace and runtime
  machinery is generic; it does not prove an installed vertical workflow. The source map and exact
  first slice are recorded in the progress ledger.
- [x] **Add the first fictional operations demo Blueprint.** Use one pilot project with synthetic
  site, scope, shift, inspection and blocked-work records plus a review packet. Keep it data-only:
  no credentials, connections, access grants, purchases, live sends or safety instructions. The SDK
  typecheck and `git diff --check` pass; no tests or activation ran.
- [ ] **Blocked — operational workflow and pilot validation.** Resume after practitioner discovery
  establishes the approved site/visit/correction records and transitions, and focused tests are
  requested. Partner contact, payment, provider setup and deployed acceptance remain separately
  unauthorized.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
with synthetic site, scope, shift, blocked task, inspection, exception and unsent client-update
fixtures. It has no credentials, connectors, permissions or live writes. SDK typecheck and
`git diff --check` pass. No tests, activation, partner contact, payment or provider operation ran.
**Next action:** wait for practitioner-approved operational records/transitions and requested test
coverage before extending this vertical workflow. The queue advances to the corporate-recovery
claims prototype.

## Paused plan — Corporate recovery claims prototype

See the [plan](../research/corporate-recovery-claims-prototype-plan.md) and [progress ledger](../research/corporate-recovery-claims-prototype-progress.md).

- [x] **Reconcile the current template, document and evidence source.** No vertical claims register,
  correction workflow, page-provenance store or brief generator exists. Generic Knowledge, document
  and artifact services do not establish those behaviors. The source map and partner/legal gates are
  recorded in the progress ledger.
- [x] **Add a private synthetic claims-review demo Blueprint.** Include the fictional claim/ledger
  variance, duplicate reference, missing document, ambiguous field, second currency and a review
  packet. Label legal/status conventions illustrative. Keep it data-only without real parsing,
  persistence, permissions, legal decisions, credentials or external effects. The exported SDK
  Blueprint includes source-indexed fictional fixtures, a USD 6,000 variance, explicit missing
  delivery record, duplicate candidate, unreadable invoice suffix, separate EUR claim, illustrative
  status labels and draft meeting brief. SDK typecheck and `git diff --check` pass; no tests ran.
- [ ] **Blocked — Functional claims register and evidence workflow.** The plan's import, correction
  history, role isolation, revised brief and export require a separate source design beyond the
  static data-only Blueprint. Resume after the owner selects that functional scope and practitioners
  validate the status/checklist language and access contract; request focused tests before making
  behavioral guarantees. No practitioner contact or real data is authorized.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
fictional claim and ledger records, page/excerpt references, an explicit missing delivery item,
ambiguous invoice suffix, duplicate candidate, separate-currency example and simulation-only review
packet. Ledger rows reconcile to USD 42,000; the displayed variance is USD 6,000. The SDK typecheck
and `git diff --check` pass. No tests, practitioner contact, real data, listing, payment or live
effect ran. **Next action:** hold functional workflow work until its scope, practitioner-validated
status/checklist language and access contract are approved, then request focused test coverage.

## Previous plan checkpoint — Resumable workers, durable workflows and branches

See the [plan](../research/resumable-workers-durable-workflows-and-branches-plan.md) and
[progress ledger](../research/resumable-workers-durable-workflows-and-branches-progress.md).

- [x] **PW01–PW06 — Source-to-ledger reconciliation.** Current code matches the saved summaries for
  branch/runtime routing, goal graph and signed communication, named leases, checked integration,
  per-attempt usage receipts, and exact-attempt publication permits. Remaining gaps and the source
  evidence are in the PW ledger. No runtime/deployed acceptance is inferred.
- [x] **PW06 — Direct scheduled-script pre-effect revision fence.** After policy and Project spend
  admission, the direct scheduled-script path rechecks the persisted service session and exact
  enabled job revision/script immediately before `tools.run`. A stale or unavailable authority
  attempts zero settlement for the Project spend reservation and fails closed. Agents typecheck and
  `git diff --check` pass; no tests or deployed acceptance ran. This fence cannot cancel an operation
  after it starts.
- [x] **PW06 — Scheduled direct-script outcome reconciliation.** Before direct dispatch, one D1 batch
  records the exact run identity, authorization revision and bounded attempt receipt in both the
  dispatch claim and run history with `outcome_unknown`. Later sweeps stay blocked until an
  owner/admin resolves that exact run with evidence. Ambiguous responses and script-level failures
  remain unknown; no provider rollback or completion is inferred. Agents and Spaces typechecks,
  Shell source-only typecheck and `git diff --check` pass; no tests or deployed acceptance ran.
- [x] **PW01 — Require an immutable Coordinator base for Project worker branches.** Project worker
  spawning now requires the unified-workspace flag and Coordinator binding before reserving the
  parent task branch; worker-branch reservation repeats the guard. The legacy R2 seed path cannot
  dispatch a Project worker. Agents typecheck and `git diff --check` pass; no tests or deployed
  acceptance ran.
- [ ] **Blocked · PW01 — Worker-branch retention and deletion semantics.** The current ledgers do
  not define an approved branch TTL or deletion policy. Preserve staged branch content; resume when
  the applicable owner approves retention, cleanup and recovery semantics. D9 (owner-approved
  2026-11-25) now defines 7 days after publication and 30 days after failed/terminated end; MS-20
  landed the local slice (Coordinator `/v1/branch/retire`, flag-gated alarm sweep, NaelaoAgentDO
  retire calls) behind `WORKER_BRANCH_RETENTION_ENABLED`, default off. Local evidence only; live
  enablement and deployed acceptance remain.
- [x] **PW02 — Correlate directed help requests with durable replies.** Task-blackboard messages can
  include an authenticated reply reference. The transaction checks the original question/blocker
  was addressed to the replying worker and the reply includes the original sender; existing host
  recipient grants still apply. Original and reply messages remain separate durable records, and
  goal activity UI displays the linked request. Agents typecheck, Shell source-only typecheck and
  `git diff --check` pass; no tests or deployed acceptance ran.
- [x] **PW02 — Recheck private-Project access for goal activity messages.** The route now forwards
  the authenticated caller role and AgentDO rechecks current Project read scope before projecting
  each Project-backed goal. Revoked/denied scopes omit that complete goal; thrown authority errors
  return 503. Agents worker typecheck and `git diff --check` pass; no tests or deployed acceptance
  ran.

**PW02 checkpoint.** Goal Activity now revalidates the actor's current Project read scope inside
`NaelaoAgentDO.handleGoalActivity` before reading and returning a Project-backed journal, task
projection or blackboard messages. The authenticated route forwards the caller role for the
membership and Project authority check. A denied scope filters the entire goal; an authority
exception returns 503. Agents worker typecheck and `git diff --check` pass. No tests, deployment or
live acceptance ran.

The PW plan has no remaining ready task: worker-branch retention/deletion remains blocked pending
an approved owner policy. The APW plan remains parked because its open cost, retention and live
acceptance work has explicit dependencies, while APW07–APW09 overlaps owning plans. The next plan
in the ordered list is S/U.

## Previous plan checkpoint — Adaptive planner, worker coordination and memory

**Adaptive planner, worker coordination and memory.** See the [plan](../research/adaptive-planner-worker-swarm-memory-plan.md)
and [progress ledger](../research/adaptive-planner-worker-swarm-memory-progress.md). APW01 was
reconciled in that ledger. Existing partial implementations remain recorded there.

- [x] **APW02 — Host admission for dynamic goal graph expansion.** Structured proposals can add at
  most three one-level children under the 12-task graph limit. The host derives stable child identity
  and authority, checks the parent's unused worker-token budget, actor scope, decision references and
  Billing path at admission, then rechecks authorization, decisions and Billing path at dispatch.
  It persists task membership/grants and serializes admissions against the graph limit. Expansion remains disabled
  unless explicitly enabled. See the APW ledger's 2026-11-23 checkpoint.
- [x] **APW02 — Goal-run evidence joins and report-only routing history.** Verification, queue/execution
  timing, worker model tokens/budget and internal-credit usage now join through stable task worker IDs.
  Progressive concurrency changes retain a bounded 32-entry journal history with the triggering task
  outcome and verification outcome where available. This is report-only; no routing behavior changed.
- [ ] **Blocked · APW02 — Cost-aware routing selection.** Do not tune concurrency from internal credits
  until a per-goal spend objective and a controlled quality/cost comparison baseline are defined. The
  current receipts are observable, but include unpriced events and do not represent provider invoices.
  Resume after the comparative evaluation contract supplies those inputs; keep progressive routing
  disabled meanwhile.
- [x] **APW02 — Hierarchical planner tree.** Root graphs admit at most four depth-two planners;
  nested planners can create leaf tasks only. Each graph remains capped at 12 tasks, and nested child
  task-token allocations sum within the assigned parent-task ceiling. The delegated child receives
  that assigned ceiling in its host context; signed scope and caller authorization remain inherited.
- [x] **APW02 — Safe cancellation of redundant workers.** Explicit independent `redundancy_group`s can
  stop remaining work after a completed and verified result. Dispatch cancellation is fenced in the
  durable outbox and exact-attempt child start check; late results and uncertain effects remain visible.
  `GOAL_REDUNDANT_CANCELLATION_ENABLED` is off by default.
- [x] **APW02 — Comparative protocol and deterministic fixture.** The paired protocol and local
  scheduler/evidence fixture compare one-worker, sequential and adaptive arms with synthetic tasks,
  host evidence, lost-ack recovery, latency and resource exclusion. It records no model-quality,
  provider-cost or deployed-runtime claim. See the [protocol](../benchmarks/adaptive-goal-routing-comparative-protocol.md)
  and APW ledger follow-up.
- [ ] **Blocked · APW02 — Real-runtime/provider comparative acceptance and cost-aware routing.** Resume
  after staging runtime/provider access is available, a per-goal spend ceiling and quality/latency
  thresholds are approved, a powered representative task set and blinded rubric are frozen, and
  provider usage can be reconciled to invoices. Keep progressive routing, dynamic expansion and
  redundant-worker cancellation disabled until separately accepted and authorized.
- [x] **APW03 — Goal task branch lineage projection.** Goal activity now joins the exact worker row
  only after checking parent-run, tenant, Space, actor and Project scope. It shows the branch base,
  recorded checkpoint pin, checked validation receipts and publication attempt status without
  exposing worker output. The UI labels the checkpoint as recorded and not rechecked for freshness.
  See the APW03 ledger follow-up.
- [x] **APW03 — Conflict review and owner decision controls.** The existing worker conflict receipt
  already has fresh version previews, expected-hash checks, reviewer-authored resolution and checked
  publication. Added a Project Journal decision register panel with exact-revision approve/reject,
  explicit supersession and workspace-pin rechecks. Stale proposals can be rejected, never approved.
  See the APW03 ledger follow-up.
- [x] **APW04 — Memory source provenance audit.** Knowledge source adapter,
  source revision, source hash, grant revision and chunk hash now flow through scoped search,
  citations and agent citation metadata. Project, Space and personal memory adapters expose stable
  row IDs and update/create timestamps but no content revision/hash; those exact gaps are in the APW
  ledger. Local/mock verification is recorded in the APW ledger; timestamps remain freshness
  metadata, not immutable revisions.
  See the APW ledger follow-up.
- [x] **APW04 — Retention invalidation and context privacy evaluation.** Recall validates promoted
  semantic vectors against live actor-scoped SQLite rows, so failed vector cleanup cannot restore a
  deleted note. Local tests also cover bounded actor-filtered ingress, role-gated facts, denial of
  Project Knowledge retrieval before search without membership, and isolation of fact/Fabric/Wiki
  recall between Projects. See the APW ledger follow-ups.
- [ ] **Blocked · APW04 — Retention schedule approval.** Personal and Project Fabric/Wiki plus
  promoted vectors have no approved TTL or erase schedule; current code only decays facts and caps
  unpromoted episodes. Resume after a retention owner approves per-class duration and deletion
  semantics. Do not introduce a new expiry without that policy. Under D9 (owner-approved 2026-11-25) the run-log retention slice (MS-21) has landed locally behind `RUN_LOG_RETENTION_ENABLED` (default off); Project-memory retention (MS-22) has landed locally behind `PROJECT_MEMORY_RETENTION_ENABLED` (default off): SpaceDO migration 163, a deletion tombstone, an owner/admin memory hold and a bounded alarm sweep of 30-day-deleted Projects; personal memory, live acceptance and the live schedule remain open.
- [x] **APW05 — Goal/task and runtime admission/accounting comparison.** Goal workers inherit bounded
  token budgets and ordinary model calls reserve against configured Project spend caps or plan token
  quotas; System One decisions use separate durable Billing holds. These do not define an aggregate
  per-goal credit ceiling. Dynamic extension workflows have owner-set
  run/monthly credit budgets and durable reservations; default AgentTaskWorkflow initializes its
  workflow journal without a run-credit budget. Its optional session ceiling is checked before a
  run and incremented after settlement, not atomically reserved. Shared compute enforces configured
  global/tenant limits and has hierarchical tenant/Space/Project/actor promotion, but no task
  priority weights. Exact path comparison and blockers are recorded in the APW ledger.
- [ ] **Blocked · APW05 — Aggregate goal credits and cost-aware scheduling.** No approved per-goal
  or per-task credit ceiling, cost/quality objective, or task-priority weights exist. Resume after
  those policies and their exact Billing reservation contract are approved; keep model/runtime
  cost selection and automatic thrash control disabled meanwhile. MS-18 local slice landed (flag
  `GOAL_CREDIT_CEILING_ENABLED`, off): a per-goal 200-credit ceiling gates task dispatch and an
  owner/admin raise route resumes it. MS-26 landed locally (same flag): a budget-held goal reports the existing `awaiting_approval` run status with `pending_budget_approval` (never completion) and a raise re-enters the same goal journal once; live Billing reservation acceptance remains.
- [ ] **Blocked · APW05 — Provider USD acceptance.** Internal credits and per-inference price
  snapshots are not invoice-reconciled provider charges. Resume with staging/provider access,
  representative controlled task runs, approved thresholds and reconciled invoices; reuse the APW02
  comparative protocol and blocker rather than duplicating its evaluation.
- [x] **APW06 — Goal decision-hold remediation.** Goal task rows map stale/missing decision reasons,
  display the exact referenced IDs/revisions and link directly to the Project Journal review panel.
  The link does not mutate or resume the task; the existing Project route rechecks current access,
  proposal revision and workspace pin. Source-only Shell typecheck and `git diff --check` pass;
  local UI evidence only, no browser/deployed acceptance.
- [x] **APW06 — Authorized conversation stop control.** The processing-task stop sends the task/run
  ID through the existing conversation-scoped cancel route. The route requires Space membership or
  access to that exact session; AgentDO persists `cancelling`, signals the active operation and the
  loop checks cancellation at step boundaries. The UI warns that in-flight work may finish or be
  interrupted, committed external effects are not undone, and the final result must be reviewed
  before retry. Project task activity remains read-only for run control.
- [ ] **Blocked · APW06 — Project task pause/cancel controls.** Project list/detail authorization
  permits status viewing, not mutation. The generic `WorkflowRunDO.cancel` path is not public and
  can terminate a workflow without reconciling `TaskDO`; goal-DAG cancellation is only for redundant
  workers. Resume after an owner/admin authority contract and a durable task/workflow cancellation
  receipt define status reconciliation and uncertain-effect review. Keep Project task controls
  read-only until then. **Stop slice landed locally (MS-07):** owner/admin or Project-owner `POST /spaces/:spaceId/projects/:projectId/task-stop` forwards to the conversation AgentDO stop and writes a durable `task_control_receipts` row (`stopped`, `already_terminal`, `uncertain`); pause/resume stay out of scope and `WorkflowRunDO.cancel` stays unused. Mock/local evidence only.
- [ ] **Blocked · APW06 — Topology and budget preferences.** User/admin preferences need an approved
  authority and precedence contract before changing worker count, model/runtime routing or budget.
  Resume when that contract is approved; keep existing rollout defaults unchanged. Local slice MS-23 landed: a pure precedence resolver (`workers/agents/src/shared/worker-preferences.ts`, 19/19 tests); Local slice MS-24 landed: SpaceDO migration 164 plus Space limits, Project override, own-user preference and owner/admin audit routes with bounds validation and one audit row per change (mock/local evidence); Local slice MS-25 landed behind `WORKER_PREFERENCES_ENABLED` (off): goal start snapshots the resolved preferences on the goal journal and applies them to worker capacity, model tier policy and the MS-18 ceiling (mock/local evidence); live acceptance and enabling the flag remain.
- [ ] **Blocked · APW06 — Real-runtime/deployed acceptance.** Resume with staging runtime access and
  separately accepted pause/cancel and task-control behavior; do not treat local/mock UI evidence
  as live acceptance.
- [ ] **APW07–APW09 — Cross-plan integration, recovery, and evaluation.** A bounded Goal Activity
  review signal now flags completed workers with distinct reported paths under the same exact Project
  decision revision. It is explicitly untrusted, review-only, and does not establish semantic conflict
  or authorize publication. Deterministic candidate classes (same path, migration, dependency
  manifest, exported interface, unknown) landed locally as `workerOutputConflictCandidates`; still
  untrusted and review-only, and the owner-approved taxonomy for confirmed conflicts remains open.
  Its test passes 3/3; Agents/Shell typechecks and `git diff --check` pass.
  Full APW07 classification still needs an APW/PW-approved evidence taxonomy, including interface
  evidence and uncertainty handling. The barrier-driven publication-race test and source-base
  validation lineage are complete. Validation
  receipts pin source base/commit, target revision/manifest, candidate and validation heads, command
  digest and publication outcome. Coordinator conflict reasons cover deterministic text/path/content
  collisions, not semantic/interface conflicts across files; resume classification after APW/PW owners
  approve the evidence taxonomy, candidate-versus-confirmed states, uncertainty handling and whether
  any classifier may use an existing task budget. Keep every classification untrusted and review-only.
  The local Node fixture does not exercise parent-DO permit storage against a real Coordinator DO;
  resume with authorized multi-DO staging access and cancellation before/after the permit. APW08 local
  budget, saved-scope, current-route, workspace-pin, access-gate, approval-resume fencing and interrupted-
  resume recovery tests are complete. User-facing pause/resume/approval still needs an owner/admin authority and durable
  status/effect-reconciliation contract; template/SDK topology declarations need a reviewed
  reusable-definition contract. Real interruption acceptance needs the deployed runtime. APW09 still needs a frozen representative
  quality/economics evaluation, complete provider-charge reconciliation and authorized real-runtime
  acceptance. Track each slice in PW, EP, workflow, platform, SC and TBR as applicable; see the APW
  ledger for the requirement mapping.
- [x] **APW07 — Barrier-test cancellation during an authorized publication request.**
  `worker-integration-validation.test.ts` pauses the simulated Artifact Worker request after
  `authorizePublication` returns, cancels while that request is pending, then releases it and checks
  the publication result is recorded without claiming rollback or replay. The focused suite passes
  16/16; Agents typecheck and `git diff --check` pass. This is local helper/host-contract evidence,
  not real DO storage concurrency or deployed Coordinator acceptance.
- [x] **APW07 — Preserve the worker source-base pin in validation lineage.** Validation receipts now
  carry the actual source-branch parent, Coordinator revision and manifest hash; the safe Goal Activity
  projection validates pins against the current lineage while preserving legacy receipts without a
  pin. Focused validation/lineage/route/delegation tests pass 39/39; Agents typecheck and
  `git diff --check` pass. The delegation test fixture now dispatches through its declared local model.
  This is local source evidence only; no real multi-DO Coordinator acceptance ran.
- [x] **APW08 — Revalidate resumed-worker token budget.** Tests prove a resumed worker receives the
  lesser of its saved budget and the current parent budget, minus prior token use; a zero remainder is
  denied without dispatch. `delegation-admission.test.ts` passes 17/17, Agents typecheck and
  `git diff --check` pass. This is local recovery evidence, not deployed runtime acceptance.
- [x] **APW08 — Revalidate saved worker scope on resume.** Actor and Project mismatch fixtures prove a
  resumed worker is rejected before dispatch when its saved scope differs from the current parent
  request. `delegation-admission.test.ts` passes 19/19, Agents typecheck and `git diff --check` pass.
  This verifies scope matching locally; live membership/grant revocation and runtime acceptance remain
  separate.
- [x] **APW08 — Revalidate a resumed worker's runtime route.** A saved remote model is rejected under
  the current local-only parent policy before any child request; prior token usage is preserved.
  `delegation-admission.test.ts` passes 20/20, Agents typecheck and `git diff --check` pass. This is a
  local policy-fixture test; live route/capability acceptance remains separate.
- [x] **APW08 — Revalidate saved workspace checkpoint pins during resume.** Regression cases with a
  changed revision or manifest hash prove the saved payload is withheld from the resumed child and a
  stale-checkpoint notice is used instead. `delegation-admission.test.ts` passes 22/22, Agents
  typecheck and `git diff --check` pass. Coordinator pin reads are mocked; live workspace acceptance
  remains separate.
- [x] **APW08 — Revalidate current Project access on resumed worker execution.** The child execution
  gate reads current Project assistant access for each attempt; direct gate tests prove revoked access
  and an unavailable authority both fail closed. `worker-run-access-revalidation.test.ts` passes 2/2,
  Agents typecheck and `git diff --check` pass. The unit test does not simulate actual child-DO
  dispatch, live membership revocation or deployed acceptance.
- [x] **APW08 — Preserve delegated approval-resume fencing.** Continuation context now carries the
  HMAC-bound worker attempt and runtime capability, plus signed resume authorization after HITL
  resolution. The parent start check atomically moves only the exact waiting attempt to `running`;
  duplicate, stale-attempt and unmarked fresh-run requests are denied. Four focused suites pass
  30/30; Agents typecheck and `git diff --check` pass. These are local fixtures, not cross-DO runtime
  acceptance.
- [x] **APW08 — Revalidate the resumed worker's runtime capability.** A worker's signed preferred
  capability is matched against the current Project runtime inventory and installed binaries before
  dispatch. A regression removes `ffmpeg` from the current inventory and proves the managed command
  fails without using a stale image or external machine; the approval-resume fixture separately
  proves the signed capability is forwarded in continuation context. The environment,
  approval-context and delegation-contract suites pass 28/28; Agents typecheck and `git diff --check`
  pass. These are local fixtures, not deployed capability acceptance.
- [x] **APW08 — Recover a claimed approval continuation after DO interruption.** A persisted
  `resuming` checkpoint reuses its saved continuation run ID; partial continuation tokens are
  included in the remaining-budget check. The parent records that exact resumed run ID and accepts
  only it for an idempotent start-check after recovery; other fresh IDs remain denied. The recovery,
  parent-admission and delegation-contract suites pass 29/29; Agents typecheck and `git diff --check`
  pass. Local fixtures do not simulate actual DO eviction or deployed recovery.
- [x] **APW08 — Remaining recovery and topology readiness review.** Current source confirms delegated
  `long_running` work has no wall-clock deadline; its expiry, approval-wait and resume semantics need
  an owner-reviewed contract. SDK `workerRoles` bind primitives but do not define reusable task/workflow
  topology; APW/PW/TBR owners must review the versioned schema, topology/model/capability/evidence/
  communication fields, reuse lifecycle and host-only authority/budget rule before implementation.
  Local approval recovery is covered, while real DO eviction/cross-DO/provider-effect acceptance needs
  authorized staging bindings and a disposable effect fixture. No independent APW08 code gap remains.
  See the [APW ledger](../research/adaptive-planner-worker-swarm-memory-progress.md).

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
candidates in `0abb4433`; route and helper regressions pass 9/9 in pushed commit `4e040d97`, Agents
and Shell typechecks pass, and `git diff --check` passes. The authorized Goal Activity caller receives
the candidate; a different actor receives no goal. Full classification remains blocked on the APW/PW evidence contract.
On remote tip `9a1ea1a1`, `worker-integration-validation.test.ts`,
`environments.test.ts`, `delegation-contract.test.ts`, `worker-run-access-revalidation.test.ts`,
`delegated-worker-approval-resume.test.ts` and `delegation-admission.test.ts` pass **70/70**;
Agents typecheck and `git diff --check` pass. This is local revalidation only. APW08 deadline,
reusable SDK/template definition, and live recovery contracts
were reconciled against current sources and APW/PW/TBR owners; no additional source-only change is
ready until the owner-reviewed duration and definition contracts exist. APW07 source-base validation
lineage is preserved and projected safely; four
focused suites pass 39/39. APW08 budget/scope/route/pin tests pass 22/22, current Project access gate
tests pass 2/2, and delegated approval-resume contract/start-fence suites pass 30/30. Agents typecheck
and `git diff --check` pass. No real multi-DO publication race, live membership revocation, actual
Coordinator pin read, actual DO eviction/recovery or interruption runtime ran. The resumed preferred-
runtime capability suites pass 28/28. Approval continuation recovery, parent start-fence and contract
suites pass 29/29; Agents typecheck and `git diff --check` pass. **Exact next action:** resume APW07
after APW/PW owners approve its conflict evidence taxonomy; then implement and test the approved
classification mechanism. Keep APW08 deadline/definition contracts and all live acceptance gates open.

**APW checkpoint history.** APW06 goal decision-hold remediation adds a status explanation with
exact decision references and revisions plus a direct link to the Project decision review panel. It
adds no review write or task-resume path; the existing Project route retains access, exact-revision
and workspace-pin checks. APW06 conversation stop semantics and Project-control limits are recorded
above and in the APW ledger.

APW05 source reconciliation confirms that goal tasks have bounded token budgets; ordinary model
calls reserve against configured Project spend caps or plan token quotas, and System One decisions
use durable per-call Billing holds. These do not define an aggregate goal credit ceiling. Dynamic
extension workflows have owner-approved per-run/monthly budgets and durable reservations; default
AgentTaskWorkflow has no run-credit hold, and its optional session ceiling is a pre-run check plus
post-run tally increment rather than an atomic reservation. Existing shared-compute capacity limits
and hierarchical promotion do not include task priority weights. Exact blockers and evidence are in
the APW ledger. APW05 remains partial and unchecked.

APW05 comparison is source inspection only, with no deployed Billing or provider acceptance. The
APW04 local test evidence remains in its ledger; no retention schedule was invented.

**APW resume conditions:** return when an approved aggregate cost/priority policy, retention
schedule, task-control authority/recovery contract, or staging acceptance access becomes available.
APW07–APW09 implementation remains owned by PW, EP, workflow, platform, SC and TBR plans.

The existing **SC03** synchronous capacity retry was reconciled as implemented in `f9a2a02a`.
Track detached dispatch separately in the [shared compute ledger](../research/shared-compute-scheduling-and-budget-progress.md).
It needs durable invocation authority, alarm-safe revalidation and fresh Billing admission.
Keep disconnected replay disabled while those prerequisites are open.

## Paused plan — Planner investigation and worker reuse

See the [plan](../research/planner-investigation-and-worker-reuse-plan.md) and record implementation
evidence in the [APW ledger](../research/adaptive-planner-worker-swarm-memory-progress.md). This
entry supplements existing APW/PW/TBR requirements and uses their IDs.

- [x] **APW01/APW02 — Audit and enforce the planner investigation boundary.** Trace current Project,
  Space and nested planner callers, then deliver one locally verified host boundary slice around an
  existing exact decision or goal/evidence lookup. Migrate legitimate discovery callers to workers
  and close the corresponding planner `Read` and virtual CLI bypasses. Continue with supported
  exact workspace excerpts and verify invocation as well as tool discovery.
  - [x] **APW01/APW02 — First exact Project decision read.** Added `project_journal.read_decision`
    and `naelao project decision <id> --revision <n>` for Project planners. It derives Project scope
    from the run, returns one exact decision revision with its read-time workspace status, and denies
    planner `Read`, aliases, and virtual shell file inspection. Four focused suites pass 49/49;
    Agents typecheck and `git diff --check` pass. Pushed as `fee19873`.
  - [x] **APW01/APW02 — Direct alias, virtual shell and resume audit.** Confirmed persistent and
    nested planner scope is host-set in `NaelaoAgentDO`; delegated planner identity is included in
    the signed delegation contract and revalidated on resume. `ScriptToolSurface.run` gates raw
    operation names before dispatch, Code Mode authorization maps `storage.read` through the same
    gate, shell pipelines authorize each command, redirects/listings authorize file access, and
    saved commands are authorized before their source is loaded. Added regressions for `code.execute_bash`,
    pipeline and input-redirection reads, saved-command lookup, Code Mode tool caps and signed planner
    mutation. Five focused suites pass 53/53; Agents typecheck and `git diff --check` pass. Local
    checkpoint pending. No further broad planner file/domain reader was found on these paths.
  - [x] **APW01/APW02 — Bounded exact workspace excerpt.** Added Project-only
    `project_journal.read_workspace_excerpt` for one normalized path, immutable revision and bounded
    line range. It rejects non-text/binary payloads and caps each response at 8 KiB, with host-owned
    per-run admission of four calls and 24 KiB total requested response bytes. Stale revisions are
    marked; absent/deleted, unsafe and unpinned reads fail closed. Three focused suites pass 31/31;
    Agents typecheck and `git diff --check` pass. Local checkpoint pending push.
  - [x] **APW01/APW02 — Thread coordination scope.** Project planners now have their list/search
    selectors clamped to the run's Project; exact thread reads reject foreign Project/Space targets
    before fetching messages. Broad Space thread listings now filter private Projects using the
    viewer's membership/owner role. Project coordination and thread hierarchy suites pass 71/71;
    Agents and Spaces typechecks pass. Local checkpoint pending push.
  - [x] **APW01/APW02 — Project worker roster scope.** The roster now filters Space agent definitions
    by a non-empty current Project `allowed_agent_ids` list (including its default agent), preserves
    the general assistant, and fails closed if Project scope cannot be read. A disallowed consult
    target is rejected before dispatch. Task blackboard remains worker-only; Goal Activity is actor
    indexed and rechecks Project access; evidence collection verifies parent, actor scope, branch
    and declared file paths. Four focused suites pass 70/70; Agents typecheck and `git diff --check`
    pass. Local checkpoint pending push.
  - [x] Review the surviving planner operation allowlist against current callers. Project decision
    and workspace excerpt readers are disclosed/invocable only for Project planners; Space invocation
    is denied, including Code Mode. Thread and roster reads stay within the current Project; actor,
    Project and attempt checks remain on Goal Activity, evidence, blackboard and resume routes. Live
    coordinator/provider acceptance remains separate.
- [x] **APW02 — Use one scoped investigation worker by default and fan out independent tasks.** Added
  `naelao agent send --id <worker-id> --task <follow-up>` as the typed path to continue a dependent
  investigation in its existing session. The host keeps the same ID and revalidates saved actor,
  Project, attempt, branch, capabilities and remaining budget. Independent DAG work still uses distinct
  task worker IDs and host-capped concurrency; direct dependencies receive bounded untrusted handoffs,
  and failed/partial states remain visible while descendants block. Five focused suites pass 105/105;
  Agents typecheck and `git diff --check` pass. Pushed as `7c17eaad`.
- [ ] **Blocked · APW08 — Reusable and ephemeral worker definitions and delegated deadlines.** The
  source/owner review found no safe parser or host-binding slice before the APW/PW/TBR owners approve
  the versioned definition schema, topology/model/capability/evidence/communication fields,
  package/grant binding, reuse lifecycle and explicit host-only authority/budget rule. Delegated
  `long_running` workers also need an owner-approved active-duration, approval-wait, expiry/cleanup
  and expired-resume contract; do not infer the ordinary AgentDO 10-minute limit. Resume after both
  contracts are recorded, then implement independently testable parser/binding and deadline slices.
  Update: the MS-10 parser slice landed locally (versioned parser only, 8/8 tests); host binding,
  grant intersection and delegated-deadline enforcement remain unbuilt.
- [x] **APW02/APW09 — Local task-shape comparison and boundary verification.** The paired synthetic
  scheduler fixture and authorized caller regressions cover planner shell/raw-domain denial, bounded
  exact Project reads, bounded untrusted dependency handoffs and worker execution access checks.
  Eight focused suites pass 123/123 with two provider/live tests skipped; Agents typecheck and
  `git diff --check` pass. See the [comparison protocol](../benchmarks/adaptive-goal-routing-comparative-protocol.md)
  and [APW ledger](../research/adaptive-planner-worker-swarm-memory-progress.md). This is local
  fixture evidence only.
- [ ] **Blocked · APW09 — Real-runtime/provider comparison and rollout decision.** Resume only with
  authorized staging runtime and provider/quota, frozen representative tasks and analysis, approved
  quality/latency thresholds and per-goal spend ceiling, and reconcilable provider usage/invoice
  evidence. Keep progressive routing and cost-aware defaults disabled.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
verified and pushed as `fee19873`; alias/pipeline/Code Mode/stored-command/resume regressions passed
53/53 and were pushed as `c140822b`. The bounded Project excerpt passed 31/31 and was pushed as
`5158d3bb`. Project thread scope passed 71/71 and was pushed as `b9a36f40`. The project-agent roster
and task/evidence scope audit passed 70/70 and was pushed as `3207c0bb`; exact-reader Project/Space
discovery and invocation checks pass 15/15 with Agents typecheck. APW02's same-session follow-up
command and DAG handoff checks pass five suites at 105/105 with Agents typecheck and is pushed as
`7c17eaad`. The APW08 review found the delegated deadline and reusable-definition contracts are
owner-blocked, with no independent safe parser/host-binding slice. The APW02/APW09 local comparison
plus boundary suites pass 123/123 (two provider/live tests skipped), Agents typecheck and diff hygiene.
**Exact next action:** resume APW07 classification after APW/PW owners approve its evidence taxonomy,
or resume APW08 definition/deadline work after its owners approve the versioned schema and expiry
contract. Keep APW09 live acceptance blocked until its exact staging/provider prerequisites are met.

## Active plan — AgentPort credential broker

See the [plan](../research/agentport-credential-broker-plan.md) and [CB progress ledger](../research/agentport-credential-broker-progress.md).

- [x] **CB01 — Source and threat-model audit.** The audit traced AgentPort mandate key storage and
  revocation, account/grant authorization, UserPort MCP mediation, provider manifests, AgentMail
  credential storage/use/unlink, result exposure, idempotency and uncertain sends. The source audit
  identifies the internal assistant AgentMail operation gate as the next local slice. AgentPort
  route/core tests pass 20/20; AgentMail tests pass 17/17; MCP gate/revocation tests pass 10/10; provider
  SDK tests pass 2/2. Local source/fixture evidence only; no provider action, deployment or live claim.
- [x] **CB02 — Scoped host execution path for AgentMail operations.** The internal assistant route
  now admits only `agentmail-operation`; existing current-scope, owner identity/account, AgentPort
  grant, autonomy, recipient, daily-limit and idempotency checks still run. Internal route tests prove
  owner account access and foreign-account/grant denials; send tests cover allowed recipient,
  standing autonomy, daily limit and no duplicate provider call on replay. The daily-limit error now
  maps to 429. AgentMail tests pass 19/19, Agents typecheck and `git diff --check` pass. See the CB
  ledger; no provider action or live acceptance was run.
- [x] **CB03 — Local credential lifecycle and leakage review.** User-connected credential and
  webhook secrets remain AES-GCM encrypted under the tenant-derived communications key with
  identity/account AAD; same-owner inbox reconnect replaces the local ciphertext after regional
  inbox validation. Owner unlink clears local secrets and reconciles AgentPort revoke. Scoped user
  erasure now confirms AgentPort revoke before scrubbing AgentMail credentials, webhook references
  and managed-service pointers; failed revoke preserves the identity and credential for retry.
  Tests verify replacement key use, absence from connect/tool results, scoped erasure, and
  fail-closed revoke; existing unlink tests verify local secret deletion and blocked reuse. Source
  review found no AgentMail credential logging and the provider SDK remains metadata-only.
  `agentmail.test.ts` plus `erasure-product-scope.test.ts` pass 23/23, Agents typecheck and diff
  check pass. Upstream key invalidation/rotation, inbox/message deletion, and webhook removal are
  unverified. Evidence: [CB ledger](../research/agentport-credential-broker-progress.md).
- [ ] **CB04 — Provider-minted temporary credential feasibility.** AgentMail documents an
  inbox-scoped API key endpoint, permission whitelist intersected with inbox scope, optional key
  expiry, and a key-delete endpoint. A short-lived key with only the AgentMail permission required
  for each existing host operation reduces authority, so proceed with a local wrapper and fixtures.
  The credential remains a transferable bearer with no documented audience/holder binding;
  refresh means minting a replacement with the owner credential. Live expiry enforcement,
  revocation latency, EU endpoint support and billing effects remain provider acceptance items.
  See source links and evidence boundary in the [CB ledger](../research/agentport-credential-broker-progress.md).
- [x] **CB04 local implementation.** AgentMail operation calls now use a 120-second inbox-scoped
  key and exactly one permission (`message_read`, `message_send`, or `draft_create`), validate the
  returned scope/permissions/expiry, and delete the key in `finally`. Bad scope fails closed and
  still attempts deletion. Parent credentials are not sent on operation requests or returned to
  callers. The focused AgentMail and erasure suites pass 24/24, Agents typecheck and diff hygiene
  pass. No provider request was made.
- [ ] **CB04 provider acceptance.** Confirm a disposable account can create the requested
  inbox-scoped keys with bounded `expires_at`, that expiry and delete actually invalidate them in
  US and EU, that the parent grant can manage child keys, and whether key creation changes billing.
  Resume only with provider sandbox credentials and acceptance evidence; this does not block
  independent CB05 local contract work.
- [x] **CB05 — Unified adapter and developer contract (local).** Provider SDK capability schemas
  are now typed, closed object schemas bound to declared capabilities and round-trip through
  metadata-only manifest publishing. MCP UserPort dispatch recomputes the deterministic action
  binding for each selected tool and rejects duplicate, oversized or substituted stored mappings
  before AgentPort authorization. Extension/template requirements remain host gatekeeper requests;
  schemas do not create grants. Provider SDK tests pass 2/2; MCP gate tests pass 10/10; provider SDK
  and MCP Hub typechecks and diff hygiene pass. Commits `f9f4945a` and `79623759`; see the [CB
  ledger](../research/agentport-credential-broker-progress.md). No live registration or provider
  action was performed.
- **CB05 checkpoint:** provider SDK now validates typed, closed capability schemas and requires
  every schema to match a capability declared in the same manifest. Schema round-trip and
  undeclared/permissive schema rejection pass; publish remains metadata-only and creates no grant.
  Provider SDK tests pass 2/2 and typecheck passes. The MCP gate now recomputes each selected
  tool's deterministic `mcp.tool.<sha256 prefix>` action and rejects substituted, duplicate or
  oversized stored mappings before authorization; MCP gate tests pass 10/10, MCP Hub typecheck and
  diff hygiene pass. The extension/template source pass found their requirements remain host
  gatekeeper requests. **Exact next action:** make AgentMail sends fail closed on an existing
  indeterminate receipt and test timeout plus replay does not dispatch a duplicate.
- [ ] **CB06 — Controls, accounting and acceptance.** Integrate existing approval, budget, billing,
  idempotency and operation-recovery authorities. Verify cross-tenant isolation, revoked/expired
  grants, malicious recipient/tool input, parameter substitution, stale policy, duplicate/unknown
  dispatch, provider timeout, callback replay, token leakage, log redaction and revocation race.
  Local MS-12 AgentMail tests landed for malicious recipients, substitution, log redaction and revocation race (34/34, mock/local evidence only; live provider behavior still gated).
- [x] **CB06 local control slice — indeterminate send replay.** An existing send receipt now blocks
  redispatch unless it is already recorded as sent; a request-hash mismatch still reports an
  idempotency conflict. A simulated provider timeout persists `indeterminate`, and the same-request
  replay returns 409 without creating another temporary key or calling send. AgentMail plus scoped
  erasure tests pass 25/25, Agents typecheck and `git diff --check` pass. AgentMail's published
  contract describes `Idempotency-Key` replay, but live behavior is tracked separately under provider
  acceptance and no live request was made. See the CB ledger.
- [x] **CB06 local control slice — current policy before dispatch.** AgentMail rechecks the
  account/identity state and current standing autonomy/recipient policy after AgentPort action
  authorization and again after temporary-key creation, immediately before provider dispatch. A
  fixture changes autonomy to approval-required during key creation; dispatch is denied and the key
  is deleted. AgentMail plus scoped erasure tests pass 26/26, Agents typecheck and diff hygiene
  pass. AgentPort does not provide a permit atomic with remote provider dispatch, so this narrows
  but does not eliminate the cross-system revocation race; see the CB ledger.
- [x] **CB06 local control slice — AgentPort callback replay.** The signed AgentMail event fixture
  now replays an already queued delivery and verifies the endpoint acknowledges with 204 without
  a second session-queue send or AgentPort claim. The focused callback integration test passes; it
  runs within the AgentMail suite recorded above. This is local fixture evidence only.
- [x] **CB06 local control slice — tenant and grant expiry boundary tests.** The AgentMail internal
  route rejects a connection ID belonging to another tenant even when its owner and AgentPort
  assistant ID match, before any provider call. AgentPort action authorization rejects a grant
  after its `expires_at` passes; existing coverage also rejects a revoked grant, action mismatch
  and resource substitution. AgentMail tests pass 25/25; AgentPort route/core tests pass 20/20;
  both workers typecheck and `git diff --check` passes. These are local fixtures.
- [x] **CB06 local control slice — send parameter substitution.** Reusing a successful send key
  with a changed subject now has a regression proving the stored payload hash rejects it as
  `agentmail_idempotency_conflict`; the route maps that conflict to 409 rather than 502. Existing
  tests retain recipient, autonomy, daily cap and same-request replay checks. AgentMail plus
  erasure tests pass 26/26, Agents typecheck and diff hygiene pass.
- [x] **CB06 local control slice — unknown action and credential leakage.** Unknown AgentMail
  operations are rejected before AgentPort authorization and mapped to 400. Success and provider
  timeout responses are asserted to exclude both parent and temporary API keys. Source review of
  `agentmail.ts` and its route found no credential logging; provider errors expose only a status
  code. AgentMail plus erasure tests pass 26/26, Agents typecheck and diff hygiene pass.
- [x] **CB06 local control slice — atomic send receipt claim.** New send receipts use
  `ON CONFLICT DO NOTHING`; a concurrent loser re-reads the durable receipt and returns the saved
  sent result or remains fenced for reconciliation. A barrier-driven pair of identical sends proves
  only one temporary key and one provider dispatch occur. AgentMail plus erasure tests pass 27/27,
  Agents typecheck and diff hygiene pass.
- [x] **CB06 local control slice — concurrent daily-cap admission and outcome accuracy.** The same
  atomic insert admits a send only while today's sent, sending and indeterminate receipts remain
  below the policy limit, preventing concurrent distinct keys from exceeding the cap. Pre-dispatch
  failures delete their un-dispatched claim so corrected attempts can retry; failures after the
  provider call begins remain indeterminate. Concurrent duplicate and distinct-key cap tests pass
  within the AgentMail 27/27 suite; Agents typecheck and diff hygiene pass.
- [x] **CB06 local control slice — owner-visible reconciliation state.** The scoped AgentMail
  connection status now reports an indeterminate-send count and a reconciliation-required flag,
  without exposing provider inbox IDs, payloads, idempotency hashes or credentials. A local fixture
  verifies the signal. AgentMail plus erasure suites pass 28/28, Agents typecheck and diff hygiene
  pass. This surfaces the blocker; it does not resolve the provider outcome.
- [x] **CB06 local control slice — bounded send result.** Successful send/reply/forward operations
  return only the provider message ID (or `{sent:true}` if the accepted response omits it), rather
  than passing through the provider response object. Idempotent replay returns the saved minimal
  receipt. A fixture includes thread, body, recipient and debug fields and verifies they are not
  returned. AgentMail plus erasure suites pass 28/28, Agents typecheck and diff hygiene pass.
- [x] **CB06 local source audit — approvals, caps, action/effect audit and callback recovery.**
  Standing autonomy and recipient allowlist are revalidated before send; AgentPort checks current
  account/service/agent/grant and expiry and persists an action receipt; an atomic local effect
  receipt enforces idempotency and daily count caps; signed callback receipts claim, queue, ack and
  fence replay. Timeout remains indeterminate and visible in owner status. Focused tests above
  verify these local controls. No standalone approval, wallet-budget or per-message monetary source
  was found for AgentMail sends.
- [ ] **CB06 payer/price/budget contract.** Managed-service credit reservations cover AgentMail
  provision and renewal only. Existing managed-service cost budgets evaluate alerts and do not gate
  dispatch. No verified per-message AgentMail cost feed/invoice import, tenant payer allocation,
  message price, or owner-approved send cap in currency exists. Resume this slice when the provider
  payer/rate and customer charge contract are authoritative and available to the send admission
  path; do not create Naelao charges from a count-only ceiling.
- [ ] **CB06 provider/live acceptance.** With separately authorized disposable AgentMail credentials,
  verify temporary-key expiry/revocation, provider idempotency, regional support, billing and
  callback/revocation behavior. Also resolve whether a provider-supported lookup or accepted retry
  procedure can reconcile indeterminate sends and whether an enforceable cross-system revocation
  permit exists. Keep deployment separate and gated by its own authorization.
- [ ] **CB06 deployment acceptance.** Remains separate until the reviewed account, payer, region and
  recovery contracts pass live acceptance and deployment is explicitly authorized.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.
AgentMail plus erasure suites pass **28/28**, Agents typecheck and diff hygiene pass. The pushed
slices cover indeterminate replay, current policy rechecks, callback replay, cross-tenant and grant
expiry boundaries, payload substitution, early unknown-action rejection, credential/result
redaction, atomic duplicate-send and daily-cap admission, outcome accuracy, and owner-visible
reconciliation state. AgentMail's published idempotency retry documentation is not live acceptance.
No per-message cost/payer contract, documented send lookup, or atomic AgentPort-to-provider
revocation permit exists. The queue-wide review found no independent local task ready. **Exact next
action:** resume the payer/price task when its authoritative contract is available; resume provider
acceptance only with separately authorized disposable credentials; keep deployment as a distinct
authorization gate. The queue remains blocked with work open.

## Ordered plan list

Unchecked entries mean work or reconciliation remains, even where the linked ledgers already
contain substantial implementation. Activate one entry at a time. Copy only the missing tasks
into the active checklist. Keep finished task checkboxes and evidence in the queue or its linked
ledgers when moving to another plan.

1. [ ] **Paused; no ready source task after final APW review.** [Planner investigation and worker reuse](../research/planner-investigation-and-worker-reuse-plan.md) · [checklist](#paused-plan--planner-investigation-and-worker-reuse). APW02/APW09 local comparison and boundary verification are complete. APW07 classification, APW08 contracts and APW09 live acceptance remain blocked below and in the APW ledger.
2. [ ] **Earlier APW work remains open under existing dependencies.** [Adaptive planner, worker coordination and memory](../research/adaptive-planner-worker-swarm-memory-plan.md) · [APW ledger](../research/adaptive-planner-worker-swarm-memory-progress.md). A review-only APW07 shared-decision/distinct-path signal is implemented; full conflict classification and APW08 deadline/reusable-definition work need owner-reviewed contracts. APW04–APW06 and APW09 retain policy/authority/evaluation gates. Cross-DO recovery/publication and economics acceptance need authorized staging. Fixed a Shell durable-task list routing bug (it reached the Spaces AVOS task DAG; now `/durable-tasks` routes to Agents).
3. [ ] [Resumable workers, durable workflows and branches](../research/resumable-workers-durable-workflows-and-branches-plan.md) · [PW ledger](../research/resumable-workers-durable-workflows-and-branches-progress.md). No ready tasks remain; worker-branch retention landed locally (MS-20, flag off) and awaits live enablement. Use the [planner and worker isolation plan](../research/planner-worker-isolation-and-conflict-resolution-plan.md) and platform section 12 for the existing PW contracts.
4. [ ] **Paused; Project runtime changes are tracked under SPR.** [Managed services and sidecar runtime](../research/managed-services-and-sidecar-runtime-plan.md) · [S/U ledger](../research/managed-services-and-sidecar-implementation-progress.md). Resume independent work when its recorded dependencies change.
5. [ ] **Paused; local acceptance complete, live acceptance blocked.** [One Tier 6 container per Project](../research/single-project-tier-6-runtime-plan.md) · [SPR checklist](#paused-plan--single-project-tier-6-runtime). This plan owns the new runtime constraint for S4 and the affected S3/U10 callers.
6. [ ] **Paused; no ready source task.** [Shared compute scheduling and budget](../research/shared-compute-scheduling-and-budget-plan.md) · [SC ledger](../research/shared-compute-scheduling-and-budget-progress.md). Resume SC03 when durable invocation consent, exact alarm-safe authority revalidation and pre-dispatch reservation are supported; resume SC04 when owner-approved Space/Project caps exist.
7. [ ] **Reconciled; no standalone task selected.** [Unified platform](../research/naelao-unified-platform-deep-plan.md) · [U ledger](../research/unified-platform-implementation-progress.md). Code gaps remain tracked in their owning plans; remaining checked-workspace/runtime acceptance requires authorized deployed/provider evidence.
8. [ ] **Paused; no ready source task.** [Mature Knowledge platform](../research/mature-knowledge-platform-plan.md) · [K ledger](../research/mature-knowledge-platform-implementation-progress.md). K21 deployed acceptance and the K20 response-cache identity contract remain blocked; K15 waits on exact provider scope/freshness/cleanup evidence.
9. [ ] **Paused; remaining EP06 billing-price/cap and provider/live acceptance gates have no current local rate/acceptance contract.** The versioned unit price table (MS-14, `ext-units-2026-11-25`) has landed locally (mock/local only); the owner usage estimate and cap status (MS-15) now show locally as estimate-only with no charge; with the flag off, in-reservation settlement (MS-16) has landed locally: `WorkflowRunDO` accumulates the run's resource units in its journal and, only when `EXTENSION_RESOURCE_PRICING_ENABLED` is `true`, adds their once-rounded price to the existing settle quantity (capped at the hold; mock/local only, flag stays off), and default caps (MS-17) have landed locally (a new project installation seeds 200 run / 1,000 monthly credits at revision 1; existing rows untouched; mock/local only), ; this item still waits on cross-resource caps (the per-goal ceiling is queue item 2, MS-18) and provider/live acceptance. [Extensible platform and managed resources](../research/extensible-platform-and-managed-resources-plan.md) · EP entries in the [platform ledger](../research/platform-completion-and-guided-templates-progress.md)
10. [ ] **Paused; no current code-ready task.** [Template business roles and member onboarding](../research/template-business-roles-and-member-onboarding-plan.md) · [TBR ledger](../research/template-business-roles-and-member-onboarding-progress.md). TBR08's workflow-resource dispatch slice is locally fixed; broad channel/provider/cache/delegation acceptance remains partial. TBR11's direct-script per-effect ceiling needs an owner-approved admission contract; role-to-resource mapping and private-Project policy remain unresolved.
11. [ ] **Paused; no local source-only task is ready.** [Platform completion and guided templates](../research/platform-completion-and-guided-templates-plan.md) · [P ledger](../research/platform-completion-and-guided-templates-progress.md). Resume when one of the recorded policy, provider, resource-inventory or deployed-acceptance dependencies changes.
12. [ ] **Source reconciled; provider work remains gated by terms, API and pricing evidence.** [AgentPort managed messaging providers](../research/agentport-messaging-providers-managed-resale-plan.md) · [progress ledger](../research/agentport-messaging-providers-managed-resale-progress.md)
13. [ ] **Blocked; CB01–CB05 and CB06 local controls are verified.** [AgentPort credential broker and constrained provider actions](../research/agentport-credential-broker-plan.md) · [CB ledger](../research/agentport-credential-broker-progress.md). MS-19 landed the local slice of the CB06 payer/price/budget contract behind `AGENTMAIL_SEND_BILLING_ENABLED` (default off): a Naelao-managed send reserves, settles, releases or marks uncertain its configured `send` credits (mock/local evidence only; live provider pricing is still gated). CB06 still needs the authoritative managed-send payer/price/budget contract, provider reconciliation and revocation acceptance with separately authorized disposable credentials, and a separate deployment authorization. CB4A remains an expired informational draft.
14. [ ] **Source reconciled; provider work remains gated by API, commercial and regional evidence.** [AgentPhone and AgentPort adapter evaluation](../research/agentphone-agentport-adapter-evaluation-plan.md) · [AP ledger](../research/agentphone-agentport-adapter-evaluation-progress.md)
15. [ ] **Paused; source and focused local regression tests verified; migration/live acceptance blocked.** [WhatsApp member routing, extension testing, SDK and starter templates](../../new%20plan/WHATSAPP-MEMBER-ROUTING-AND-EXTENSION-TESTING-PLAN.md). Resume on the separate migration authorization, configured test-account and provider/UI acceptance dependencies recorded above.
16. [ ] **Paused; fictional static demo source is complete; operator validation is required for further workflow work.** [Commercial cleaning Space template](../research/commercial-cleaning-space-template-plan.md) · [progress ledger](../research/commercial-cleaning-space-template-progress.md)
17. [ ] **Paused; the private static Blueprint is complete; a functional workflow awaits approved scope and practitioner validation.** [Corporate recovery claims prototype](../research/corporate-recovery-claims-prototype-plan.md) · [progress ledger](../research/corporate-recovery-claims-prototype-progress.md)
18. [ ] **Evidence seeded; discovery blocked.** [Founder Growth TODO](../research/founder-growth-todo.md) · [evidence worksheet](../research/founder-growth-evidence.md). The first-hand evidence seed and workflow cluster are recorded. The next action is a discovery conversation with a founder who welcomes replies; no outreach is authorized and no paid demand is established. Resume when a permitted, welcomed route and separate outreach authorization are available, or an inbound founder starts the conversation.
19. [ ] **Paused; local work complete, live acceptance blocked.** [Subspace Blackboard Coordination](../research/subspace-blackboard-coordination-plan.md): SBB01–SBB04.2 done locally, including template role routes (MS-04–06) and flag-gated resource links (MS-01–03). Only SBB04.3 live acceptance/deployment remains, which needs separate authorization.

22. [ ] **Draft for owner review; no implementation yet.** [Planner–Worker Swarm spec v2](../../new%20plan/V2-spec.md) (from [V2.md](../../new%20plan/V2.md)): maps the plan onto the existing goal planner/DAG, adds the competitive planning strategy as tasks SWT-01..SWT-15, owner decisions SD-1..SD-5.

21. [ ] **Active; owner approved the spec and all OD-1..OD-8 recommendations on 2026-11-26. P0 runs as master-spec tasks MS-27..MS-30.** [Managed, Providers and AgentPort spec v2](../../new%20plan/V-spec.md) (from [V.md](../../new%20plan/V.md)): reconciles the plan with existing managed-service, AgentPort, billing and email code; phases P0–P6 with exit criteria; owner decisions OD-1..OD-8 listed in §18. P1 (Naelao Email) follows P0. MS-27 landed the P0 schema locally (migration 0291: offerings, commercial agreements, resource columns and the `managed_resources` view; P0 schema landed locally, not applied remotely; no code reads it yet). MS-28 added the flag-off (`MANAGED_OFFERINGS_ENABLED`) operator offering/agreement admin routes in the agents worker, the shared fail-closed `resolveOfferingAdmission` in `@naelao/billing-core` (called only by tests until MS-29) and migration 0292 (testing-tenant allowlist column plus Telnyx trigger classification); local only, not applied remotely. MS-29 moved the AgentMail and Workers AI quote rules out of the Billing reserve route into offering data (`quote_policy`, admission fail-closed) behind the same flag, with a never-auto-applied operator seed (`docs/operations/managed-offerings-seed.sql`); local/mock only, flag off. MS-30 links standalone AgentPort organizations to a new free `orgs` row behind `AGENTPORT_ORG_LINK_ENABLED` (migration 0293, nullable unique `agentport_organizations.org_id`; no backfill, not applied remotely) and the Billing reserve route now replays an existing reservation before offering admission. P0 (MS-27..MS-30) is complete locally; P1 (Naelao Email) has started: MS-31 landed the flag-off `workers/email` scaffold, migration 0294 (`nemail_*`, not applied remotely), API keys and inbox CRUD locally, MS-32 added the flag-off inbound `email()` handler (raw MIME to R2 before parsing, dedup, in-inbox threading, attachment limits), the cursor-paginated message/thread read API and the `nemail_events` outbox (migration 0295, not applied remotely; local only), MS-33 added outbound send, drafts, suppression from DSN/ARF reports, abuse limits with auto-pause, the local usage ledger and `GET /v1/usage` (migration 0296, not applied remotely; local only), and MS-34 added signed webhooks with retry and dead-letter (flag off, local only; migration 0297 not applied remotely; the destination guard is literal-host only, so DNS-resolved private addresses are not yet checked), and MS-35 moved AgentPort email behind Naelao Email (service binding, sealed per-tenant key, native code and `email()` handler removed, flag-off behaviour identical), added the `naelao-email` Agents provider adapter behind `MANAGED_OFFERINGS_ENABLED` and the never-auto-applied seed for `off_naelao_email_inbox_v1` (migrations 0298-0300, not applied remotely). P1 complete locally (MS-31..MS-35); live use needs the OD-2 domain and DNS, the R2 bucket, the `NEMAIL_WEBHOOK_KEY` secret and operator approval of the offering and agreement (verify the capability version, approve the first-party agreement, admit testing tenants). Pre-enable items: the MS-34 webhook SSRF guard checks literal hosts only (no DNS resolution), so a hostname that resolves to a private address is not yet refused; and Email Routing for the managed domain must point at `naelao-email`, not AgentPort. MS-36 (P2) landed the flag-off (`MANAGED_SUBSCRIPTIONS_ENABLED`) generic subscription renewal sweep with grace, suspension, owner notices and the MR-LIFE-2 release gate, and re-expressed the AgentMail rental sweep as its first subscription type (migration 0301, not applied remotely; local/mock only; actual release of suspended resources, reactivation and live acceptance remain). MS-37 (P2) added the provider-free offering-driven quote creator (`communications/managed-quotes.ts`: every charge component, minimum monthly cost, tenant/offering/region/configuration-hash/price_version binding, expiry at most 15 minutes, `verifyOfferingQuote` with `quote_expired`/`quote_price_changed`/`quote_binding_mismatch`; migration 0302, not applied remotely) that the AgentMail and Workers AI quote paths use behind `MANAGED_OFFERINGS_ENABLED` with the same Billing-visible fields (flag off unchanged; local/mock only; the provision paths still use their own quote checks and the seeded AgentMail/Workers AI offerings carry no priced components yet). MS-38 (P2) added the flag-off (`MANAGED_RECONCILIATION_ENABLED`) daily inventory sweep (Naelao Email adapter only, findings never delete anything), monthly provider-cost versus settled-charge comparison and operator read/acknowledge routes (migration 0303, not applied remotely; local/mock only). MS-39 (P2) added flag-off (`MANAGED_LIMITS_COMPOSED_ENABLED`) composed spending-limit admission in the Billing reserve route (plan, mandate period and caller-supplied per-install, per-goal, Project and grant headroom enforced atomically in the reservation INSERT, `budget_exceeded` with `limit_kind`, chunked reservation helper; migration 0304, not applied remotely; local/mock only; no caller supplies the external headroom yet). MS-40 (P2) bills Managed Naelao Email inboxes behind `MANAGED_SUBSCRIPTIONS_ENABLED` (plus `MANAGED_OFFERINGS_ENABLED` for provisioning): the adapter enrolls a `naelao_email_inbox` subscription at provision from the offering's charge components, each period end reads the inbox's sends from a new HMAC usage-by-period route in the email worker, settles overage once per period (10 credits per extra 1,000 rounded up) and charges the next rental, idempotent per subscription and period (migration 0305, not applied remotely; direct tenants are never enrolled and the route refuses them; local/mock only). P2 complete locally (MS-36..MS-40) with remaining wiring items: no caller supplies `composed_limits` or uses the chunk helper, the provision paths do not yet call `verifyOfferingQuote`, other adapters (AgentMail, Telnyx, Higgsfield) have no inventory listing, and live use needs operator-verified `renew`/`usage` plan entitlements for `naelao/email`, a caller of the adapter passing `spaceId`/`userId`, and the pause of sending on suspension is not wired. MS-41 (P2) wired the callers that exist, all flag-off and local/mock only: the Project daily spend headroom now reaches the Billing reserve as `composed_limits` (`MANAGED_LIMITS_COMPOSED_ENABLED` in Agents), the AgentMail and Workers AI run paths call `verifyOfferingQuote`, and a suspended `naelao_email_inbox` subscription pauses that inbox's sending through a new email-worker route (migration 0306, not applied remotely); per-goal, per-install and grant `maxSpend` limits, incremental reservation, and `spaceId`/`userId` on adapter provision have no caller yet, and nothing resumes a paused inbox until a reactivation path exists. MS-42 (P3) added the flag-off (`MANAGED_RESOURCES_PANEL_ENABLED`) owner/admin-only `managed-resources` read route over the `managed_resources` view (not-found shape for every failure, no strategy names or refs) and a provider-agnostic list in `ManagedServicesPanel`; list only (no owner suspend or export exists yet), local/mock only. MS-43 (P3) added the flag-off add-resource flow on the same route (`resource-options` with hard filters then `preference_rank` then price and a reason, `resource-quote` showing every component, `resource-provision` requiring an unexpired matching quote, a paid plan for recurring offerings and an adapter, which only `naelao/email` has, and now receives `spaceId`/`userId`) plus the Shell add-resource flow; local/mock only. MS-44 (P3) added flag-off (`TEMPLATE_RESOURCE_REQUIREMENTS_ENABLED` in Spaces) template resource requirements: `BlueprintResourceRequirementV1` in the SDK, activation preview options per requirement (reuse first, create Managed with prices, connect BYOK shown as unavailable, skip if optional), pending proposals in a new SpaceDO table (migration 165, no spend or grants at activation) and an owner/admin approval route that provisions once through the MS-43 quote and provision actions and grants reused resources to approver-named agents through a new Agents `resource-grant` action; a newly provisioned resource has no AgentPort account yet, so its named grants are recorded as deferred, and the Shell approval UI and router allowlist entries are not built; local/mock only. P3 complete locally (MS-42..MS-44). MS-45 (P4) added the shared `runManagedExecution` host pipeline (authenticate, AgentPort authorize, policy, approval bound to the payload sha256, claim, reserve, execute, settle/release/uncertain, chained outcome receipt) with AgentMail sends moved onto it behind `MANAGED_EXECUTION_PIPELINE_ENABLED` (migrations 0307 and 0308, not applied remotely; new internal AgentPort `actions/outcome` route; the Naelao Email adapter send runs through `executeAdapterOperation`, but no HTTP caller exists because adapter-provisioned inboxes have no AgentPort account yet; local/mock only). MS-47 (P2/P3 leftovers, flag-off, local/mock only) registers a Managed Naelao Email inbox as a `managed_service_accounts` row with an AgentPort account at provision so MS-44 grants apply, and adds owner suspend/resume, subscription reactivation (charge, then resume sending), the Shell template-proposal approval UI with its router allowlist entry, and offering-driven resource types; MS-48 and MS-46 follow, and live acceptance remains. MS-48 (local, flag-gated) also touched items 2 (worker-branch retire retry, run-log alarm pruning, project-memory legacy backfill), 3 (the same retire retry and alarm sweep) and 13 (send-mandate revoke on stop) and item 21 (webhook DoH guard, AgentPort link retry, `usage_events.metadata_json` migration 0309 not applied remotely); the AgentMail inventory listing stays open. MS-46 (P4) added the flag-off (`PROVIDER_EVENT_MODULE_ENABLED`) provider-event module in the agents worker (per-provider `verifyWebhook`/`normalizeWebhook`, `processed_webhook_events` dedup, dead letter for an unknown resource in new migration 0310, not applied remotely, references-only envelope, delivery-time AgentPort grant re-check before a wake), with the Telnyx, Meta and AgentMail verifiers moved in with identical behavior; the existing routes keep their own journals and responses, and `ingestProviderEvent` has no route caller yet; local/mock only. P4 complete locally (MS-45, MS-46). MS-49 (local, flag-gated) then moved the Telnyx managed, Meta direct and per-channel WhatsApp and AgentMail webhook routes onto `ingestProviderEvent` (dedup claim before the route journals, grant screen before any wake, provider-facing statuses unchanged), leaving the platform-inbound WhatsApp and BYO Telnyx routes on their own paths. MS-50 (local, flag-gated, list-only) added the AgentMail inventory listing to the same sweep: org-level `GET /v0/inboxes` per host in use (limit 100, `next_page_token`, platform key, naelao_managed rows only; registered only when `AGENTMAIL_API_KEY` is set), from public-doc evidence (`docs/research/agentmail-inventory-evidence.md`) and not verified live. MS-51 (local, flag-gated `TEMPLATE_RUNTIME_PROFILE_ENABLED`, off) lets a template name an operator-approved Project image profile and size for the single DynamicSandboxDO container: publish gate, listing requirement (plan floor, credits per hour), activation admission and selection through the existing owner runtime-profile route; see `docs/template-runtime-profiles.md`; no image build or live approval.

20. [ ] **Active; MS-01 to MS-13 verified locally and pushed; MS-14 to MS-25 queued from owner decisions D8 (prices/caps), D9 (retention), D10 (preferences) approved 2026-11-25.** [Master implementation spec](master-implementation-spec.md). Commits 1ace1e7d (MS-01) through the MS-13 commit; each task's result line is in the spec. MS-12 fixed a real AgentMail bug: a malformed recipient in a mixed list was dropped before the allowlist check and could be dispatched. MS-13 fixed task detail so a Space member can no longer read another Project's task by ID, and allowlisted durable tasks and Stop for product end users on the router. Local only; no deployment or live acceptance.

23. [ ] **STT default changed and locally verified; authenticated staging acceptance blocks production.** [OpenRouter model catalog](../research/openrouter-model-catalog-2026-11.md). The plan default is Whisper Large v3 Turbo; Qwen3 ASR 0.6B is selectable on Free+ and 1.7B on Growth+. Billing, Agents, Spaces, Agent SDK, and model-list parity tests pass (9+13+5+4+1); the four package typechecks and diff check pass. The owner approved production, but the documented pre-production gate still requires an authenticated staging transcription and a matching `stt_seconds` usage row. This workspace has no Wrangler login or staging session/Space ID. Exact next action: connect Wrangler credentials and provide access to an existing staging session and Space ID; run the transcription and verify its usage row, then deploy to production under the approved workflow. No production deployment or migration was run.

## Latest plan checkpoint — Subspace Blackboard Coordination

See the [plan](../research/subspace-blackboard-coordination-plan.md).

- [x] **SBB01 — Trace current sibling identity, membership and blackboard callers.** The authoritative route for this first slice is the logical department hierarchy in one parent SpaceDO. The active immediate-sibling predicate, direct member/parent owner-admin authorization path, distinct assistant identities and scoped task-blackboard model are recorded in the [SBB01 source audit](../research/subspace-blackboard-coordination-plan.md#sbb01-source-audit--2026-11-25). Use the existing `root` / `dept-a` (Sales) / `dept-b` (Research) fixture plus `other-root` / `other-dept` as the non-sibling control. D1 `parent_space_id` alone is not sufficient authority.
- [x] **SBB02 — Implement one directed route.** SpaceDO migration 159 stores parent-owned routes/messages; Spaces routes derive user/parent scope and SpaceDO rechecks active sibling and membership authority. The API supports bounded source handoff, one linked reply, each participant's current board view, stable retry IDs, revocation, 500-message route capacity and 100-message reads. Helper, SpaceDO and route tests pass 8/8; Spaces typecheck and diff hygiene pass. No deployment/live acceptance ran.
- [x] **SBB03 — Add owner, assistant and template configuration.** Resolve template role bindings to actual logical subspaces, propose routes for explicit approval, expose owner/assistant configure and revoke actions, and connect subspace assistants to board publish/read using their own identity and current grants. Keep sharing disabled by default. Add bounded multi-recipient updates and scoped resource references only where current grant paths support them.
  - [x] **SBB03.1 — Expose route discovery and owner controls in the department view.** Active routes are listed only after current subspace membership is checked. The department page exposes explicit route creation/revocation for actors who can manage both siblings and source/target board views with question and linked-reply composition. Sharing remains opt-in. Spaces tests pass 9/9, Router product-session path tests pass 92/92, Shell typecheck passes.
  - [x] **SBB03.2 — Bind assistant board operations to exact subspace identities.** Internal Spaces read/publish calls require a valid tenant HMAC and host-selected assistant actor. SpaceDO compares that actor to the current immutable assistant record for the exact active child, revalidates the active sibling route each time, and keeps grant create/revoke outside the assistant script. Focused SpaceDO/Spaces route tests pass 7/7, assistant operation tests 3/3, Spaces and Agents typechecks and `git diff --check` pass. Local only; no live acceptance ran.
  - [x] **SBB03.3 — Resolve template roles to proposed routes.** Landed via master spec MS-04–06 (`620dc370`, `541984d6`, `5078f144`): signed `SpaceBlueprint` symbolic subspace roles and route proposals (SDK validation), owner role→department mapping at activation, migration 162 pending `subspace_route_proposals` approved only by an owner with manage on both subspaces, router allowlist and Shell inbox. Mock/local evidence only.
  - [x] **SBB03.4 — Add bounded multi-recipient updates.** Migration 160 stores the source, sender, canonical recipient routes and payload under a stable broadcast ID. SpaceDO validates 2–10 distinct destination children, every active source route, current sibling pairs, allowed kind, capacity and sender write authority before one transaction writes the broadcast and all per-route message copies. Identical retries return the existing copies; changed recipient/payload reuse conflicts; revocation blocks retries and future reads. Spaces tests pass 19/19, Agents tests 4/4, Router path tests 94/94, Spaces/Agents/Shell typechecks and diff hygiene pass. Local only; no deployment/live acceptance ran.
  - [x] **SBB04.1 — Verify current directed-route and fan-out privacy/lifecycle behavior locally.** The regression suite covers non-siblings, tenant-HMAC mismatch, wrong assistant IDs and roles, removed memberships, ignored undeclared payload fields, invalid message kinds, conflicting route/message/broadcast IDs, exact duplicate fan-out (one copy per route), rejected incomplete fan-out, recipient-to-recipient isolation, route revocation, and hidden stale-route metadata/counts. Focused Spaces suites pass 21/21 and Spaces typecheck passes.
  - [x] **SBB04.2 — Audit separately scoped resource links.** Source audit found exact, expiring, revocable `cross_space_grants` and a Knowledge shared-document reader, but no caller binds the authenticated route recipient to a capability check and then reads the resource. SpaceDO accepted-document records have no public Spaces route or Knowledge reader integration. Keep message resource links unavailable until a recipient-side resolver binds recipient subspace and user/assistant identity to the exact target/resource, verifies the current capability and revocation at each fetch, and returns content only after that check. Spaces grant tests pass 6/6; Knowledge shared-reader tests pass 4/4. See the SBB04.2 source audit in the plan. **Resource links landed (MS-01–03, `1ace1e7d`, `232681f0`, `73b64e14`):** messages carry a `resource_ref` that grants nothing; the recipient's own accepted, unexpired, unrevoked capability is checked on every open before the Knowledge shared reader; `SUBSPACE_RESOURCE_LINKS_ENABLED` defaults off. Mock/local evidence only.
  - [ ] **SBB04.3 — Live acceptance and deployment.** Keep disabled and separately tracked; this local work does not authorize rollout or production data migration.

**Latest checkpoint:** NQA08 local matrix is complete: `5def3ea6` adds axe checks and fixes D-036..D-038; `755ae999` adds a run-scoped `qa-*` local fixture; J1.3 and J2.1 pass on all four projects in GitHub Actions run `46409662522` (local stack), and `playwright --list` shows 12 cases. Local desktop/mobile Chromium also pass 4/4. Local WebKit/tablet remain unavailable because the host lacks GTK/WebKit libraries. The staging health-only deployment run `46408500271` passed 11/11; **blocked: staging browser acceptance** because the live app has no authorized API to create and tear down an isolated `qa-*` tenant, while the local fixture is intentionally loopback-only. Resume when a staging QA fixture API or equivalent safe test credential path exists; do not leave test accounts or Spaces. `ad9a16b5` fixed the excluded pnpm patch in the modal-host Docker context; its CI run `46408770769` passes. Outside commits `b7d2631f` and `43ce03c1` were merged in `cb62d383`: redirect handling, product plan model selection, and refreshed route/external inventories. `quality-inventory --check` and the register validator pass. NQA07 remains blocked on a staging-only failure trigger and request-id-filtered Workers Logs. **Next ready substep:** NQA05 D-028 — permit the four confirmed reachable Product-session routes, then classify unused tunnel API wrappers as unknown. NQA05 shared-type adoption follows. NQA08 staging acceptance remains open.

**Resume action:** SBB04.3 live acceptance and deployment only, after separate authorization.

## Final queue readiness review — 2026-11-25 (after SBB04.2 resource-link audit)

I reviewed all 19 unchecked entries in the ordered plan list against their current queue checklists,
the latest linked owner ledgers, and the current source. The 2026-11-24 dependency table and the
2026-11-25 CB06 review remain applicable to the other plans: APW/PW need owner-reviewed evidence,
retention, deadline and reusable-definition contracts or authorized staging receipts; S/U/SPR need
supported provider, jurisdiction, runtime and Cloudflare acceptance evidence; SC needs durable
invocation consent and approved caps; K needs deployed mutation/revocation evidence, cache identity
rules or provider scope/freshness/cleanup evidence; EP/TBR need approved prices/caps, identity and
grant contracts; P needs its recorded resource, policy, platform-admin, event, accounting or
artifact-rights contracts; AgentPort/AgentPhone need verified provider terms, APIs, payer/prices,
regions and lifecycle evidence; WhatsApp needs migration authorization and a configured test
account; the two prototypes need operator/practitioner-approved scope; Founder Growth needs an
inbound founder or an authorized, welcomed discovery route. Their existing local implementation and
verification notes were rechecked and revealed no new independent source-only slice.

For SBB, focused local evidence is current: route/fan-out privacy tests pass **21/21**, cross-space
grant tests pass **6/6**, and Knowledge shared-reader tests pass **4/4**. The SBB04.2 audit closes
the source-audit task but identifies a concrete integration prerequisite: no API gives the recipient
an accepted exact capability and no reader combines proof of current membership in the grantee
subspace, current user/assistant identity, resource target and an expiry/revocation check before
returning content. Define that recipient token acceptance and resolver contract before implementing
resource links. SBB03.3 remains blocked on signed symbolic subspace roles and owner mapping/review
inputs in authoring, preview and activation. SBB04.3 live acceptance/deployment remains separately
unauthorized. No local implementation, integration or verification task is ready across the queue.

The queue remains blocked with work open; keep rollout and deployment disabled. `AGENTS.md` has no
active pointer until one of the listed dependencies changes. On resume, fetch the branch and select
the first newly ready task from the ordered plan list; do not treat this checkpoint as completion.

## Queue readiness review — 2026-11-24 (after `4e040d97`)

I rechecked every unchecked plan against the current source and its latest owner ledger after pushing
`4e040d97`. SPR01's active-branch inventory refresh remains complete; its current routing callers,
focused local suites and typecheck are recorded in the SPR ledger. APW07 now has both unit and route
coverage for the bounded review candidate; the route test proves owner projection and other-actor
filtering. Its focused suites pass 9/9 with Agents and Shell typechecks. Semantic/interface
classification and APW08 deadline/reusable-definition work still need owner-reviewed contracts. I
found no independent local implementation, integration or verification slice ready in the remaining
plans without choosing a missing policy/contract, relying on unsupported provider behavior, or
obtaining live/practitioner evidence. Keep unchecked plan rows open; do not mark the queue complete.

| Plan | Readiness result and exact resume dependency |
| --- | --- |
| APW | Conflict taxonomy/evidence contract (APW/PW owners); bounded worker deadline and expiry contract; versioned reusable task/workflow definition contract (APW/PW/TBR owners); approved retention, task-control and per-goal cost policies; staging DO/provider receipts and frozen evaluation protocol. Implement only after each applicable contract is recorded. |
| PW | Owner-approved branch retention, deletion and recovery policy; real runtime isolation, cross-DO publication/cancellation and provider-cost acceptance require authorized Cloudflare bindings and reconciled effect/invoice receipts. Other local caller slices are recorded complete in the queue and PW/platform ledgers. |
| S/U | U05/U06 need a supported authenticated writer/drain/flush/reconnect transport; U09 needs approved key and jurisdiction bindings; U10 needs regional Cloudflare configuration and provider support or an accepted migration path for physical snapshot purge and historic unregistered sidecar discovery; U11 needs authoritative provider/idle-cost feeds; Modal needs pricing and settlement before a caller. |
| SPR | Local SPR01–SPR05 implementation/fixtures are complete. Resume live allocation, replacement, cleanup and erasure acceptance with approved jurisdiction-specific Sandboxes/D1/R2 configuration and authorized Cloudflare lifecycle receipts; physical snapshot purge and historic sidecar discovery need supported provider APIs or an accepted migration. |
| SC | SC03 detached replay requires a reviewed durable invocation-consent/job contract, revocable authority revision, alarm-safe revalidation, fresh pre-dispatch Billing reservation and owner status/cancel/retry; SC04 requires owner-approved Space/Project caps. |
| Unified platform | No standalone local task: code is assigned to S/U, SC, PW, K, EP, TBR and P owners. Remaining checked-workspace/runtime claims require authorized deployed/provider receipts against those owners' exact contracts. |
| Knowledge | K21 needs authorized migration 0284 and deployed mutation/revocation/delete-race evidence; K20 needs host-owned response-cache identity/effect and exact authority-revision rules; K15 needs provider-approved scope/identifier/freshness/deletion/retention and isolated cost evidence. Keep caches and provider gates off. |
| EP | EP06 needs owner-approved resource-unit prices and cross-resource caps before quotes/reservations; provider invoices and deployed export/uninstall/cleanup receipts need authorized provider acceptance. Keep resource descriptors unavailable. |
| TBR | TBR11 needs atomic per-effect ceiling consumption bound to exact job identity/revision; TBR04 needs approved symbolic-resource-to-host-grant bindings; TBR07 needs a decision on same-Space owner/admin access to private Projects and a cross-store deny/exception contract. Provider/channel and multi-user acceptance remain separate. |
| Platform completion (P) | No standalone local slice after the 2026-11-23 P10 source reconciliation. P01/P02 need distinct Cloudflare resource ownership, 158 read-only receipts and operator-attested D1 baselines; P03/P12 need approved grace/restriction/retry policy; P13 needs a supported platform-admin identity, backlog/DLQ source and redacted idempotent replay contract; P16 needs an accepted Discord attachment signature contract and real event; P17 needs cross-issuer identity handoff; P20 needs payout/refund accounting policy; P24 needs cross-tenant artifact rights and scanning/retention policy. Provider and deployment acceptance remains separate. |
| AgentPort providers | Candidate-specific executed terms, API/auth/event and account lifecycle contracts, supported territories, exact payer/rates/invoice evidence, and retention/deletion duties are missing. Reopen one adapter only after those records are verified. |
| AgentPhone | Verified API/auth/signature/event and voice/media behavior, parent/subaccount terms, supported regions, payer/rate/invoice evidence, deletion behavior and disposable live acceptance are missing. Do not infer support from other providers. |
| WhatsApp member routing | Local route and focused regression work is complete. Resume after authorization for migration 0289, a configured disposable test account, and separately authorized provider, browser/UI and live routing acceptance. |
| Commercial cleaning template | Practitioner discovery must approve site/scope/visit/correction/inspection records, transitions and evidence; pilot scope/terms must be agreed before operational workflows or validation. No partner contact is authorized. |
| Corporate recovery claims | Owner-approved functional scope and practitioner-validated status/checklist language, provenance and access contract are required before import/correction/export behavior; real claims data and practitioner outreach are not authorized. |
| Managed Providers spec (V) | P5 is blocked on OD-1's accountant confirmation; P6 provider work awaits verified terms, APIs, payer/rates and region evidence. Live rollout remains separately gated. |
| Space error/settings recovery | Local code and tests are complete at `d451c59c`; live acceptance requires Wrangler credentials, deployment authorization for this change and a staging Space/session. |
| STT default change | Local implementation is complete; live acceptance requires Wrangler credentials plus an existing staging session/Space ID, followed by transcription and matching `stt_seconds` evidence before production deploy. |

## Readiness follow-up — 2026-11-30 (after `d451c59c`)

I rechecked the current ordered-plan summaries and the recorded blockers for every unfinished plan.
The prior queue-wide review remains applicable: no parked plan's owner policy, provider contract,
jurisdiction, test-account, practitioner, pricing or deployed-evidence dependency changed. The
newly reported Space/settings failures did reveal independent local work, now completed and pushed
at `d451c59c`; its focused local tests and three worker/app typechecks pass. No additional
source-only implementation task is ready from the other unfinished plans. The Space recovery
deployment and live acceptance are blocked by unauthenticated Wrangler, missing staging Space/session
and separate authorization for this change. STT staging acceptance is blocked by unauthenticated
Wrangler and missing existing staging session/Space ID. The queue remains open with work blocked;
resume each live check when its exact dependencies are available.

At this review, the queue was blocked with work remaining. APW07 classification, APW08 deadline
and reusable-definition contracts, and deployed acceptance were gated as recorded above. The
planner investigation plan was activated after that review and supplied a local comparison task,
which is now complete. The final queue readiness review below supersedes this earlier decision.
Keep all rollout gates disabled.

## Final queue readiness review — 2026-11-24 (after local APW comparison)

The APW02/APW09 local comparison and boundary verification are now complete and pushed with this
checkpoint. I rechecked every remaining unchecked plan against the readiness table above, the current
queue entries and their linked owner ledgers. The prior table's non-APW dependencies are unchanged.
APW07 semantic/interface classification still needs the APW/PW evidence taxonomy; APW08 needs the
owner-reviewed reusable-definition and delegated deadline/expiry contracts; APW09 live comparison
needs authorized staging/provider access, frozen tasks and thresholds, a spend ceiling and reconciled
usage/invoice evidence. The other paused plans retain the specific policy, provider, operator or
deployed-evidence dependencies in the table. I found no independent local implementation,
integration or verification task ready. The queue remains blocked with work open; deployment and live
acceptance remain separate, and rollout gates stay disabled. Resume when a listed dependency changes.

## Final queue readiness review — 2026-11-25 (after AgentPort credential broker local controls)

The CB06 local implementation and audit are complete through commit `4db9426c`. The focused
AgentMail and erasure suites pass **28/28**, Agents typecheck and diff hygiene pass. The source pass
confirms standing autonomy/recipient checks, current AgentPort account/service/agent/grant/expiry
authorization, atomic daily admission, durable local send and action receipts, signed callback
replay fencing, bounded result handling, credential redaction and owner-visible unknown state.
CB06 remains open for three concrete reasons: there is no verified per-message provider price,
tenant payer allocation or invoice/cost feed to connect a monetary budget; AgentMail has no
documented read-only send lookup by idempotency key and its documented retry behavior has not been
live accepted; and AgentPort exposes no enforceable one-shot revocation permit spanning remote
provider dispatch. Live expiry, revocation latency, regional support and billing acceptance require
separately authorized disposable credentials. Deployment remains a separate authorization gate.

I reviewed every other unchecked plan against the current ordered plan list, the 2026-11-24
readiness table and each linked latest owner ledger. No dependency changed and no independent local
implementation or verification task became ready: APW/PW need owner-approved contracts or staging
receipts; S/U and SPR need supported providers, jurisdiction configuration or live Cloudflare
receipts; SC needs durable consent/cap contracts; K/EP/TBR/P need their recorded identity, price,
policy, practitioner or deployed-evidence prerequisites; AgentPort messaging and AgentPhone need
verified terms/API/payer/region contracts; WhatsApp needs migration authorization and test account;
the two prototypes need practitioner-approved scope. The CB06 status and provider work remain open.
The queue is blocked with work remaining and rollout/deployment disabled. Resume when one of these
exact dependencies changes; keep `AGENTS.md` without an active pointer until then.

## Checkpoint archive

The former AGENTS.md is preserved at [checkpoints through 3a8701a6](agents-checkpoints-through-3a8701a6.md).
Its dated pointers document prior work. Resume through the active queue above. Copies from the
planning branch are kept under [planning branch snapshots](../research/planning-branch-snapshots/).
Use the current plans and ledgers for implementation status.

**J2.4 implementation checkpoint (2026-11-30):** fetched `origin/Mcbt5s-Backup-2` and fast-forward integrated outside commits `c8ff5e05` (Agents shell parser sends full-bash scripts to just-bash instead of rejecting them) and merge `0787e7cf`; neither changes the active plan or J2.4 contract. The local-only J2.4 fixture now seeds a signed QA template, drives the normal Shell create/review/approve path, and asserts stored Space/Project STT defaults, the active Free-plan managed-model default, and the activation API's selected runtime, plan-denied runtime downgrade, applied STT, and fallback STT decisions. Browser workflow grep now includes J2.4. Local acceptance uncovered D-046: a successful `INSERT OR IGNORE` in the SpaceDO activation claim returned `rowsWritten=0` under this Workerd build, leaving an `installing` record and false conflict. The claim now reads SQLite `changes()` within the same synchronous transaction; J2.4 passes on desktop Chromium and mobile Chromium. The reference installation claim suite passes 3/3, Spaces and Shell typechecks pass, the quality validator passes (46 defects / 11 groups / 45 cases / 62 capabilities), inventory check passes (9 files), and `git diff --check` passes. The local WebKit and tablet launches are blocked because this machine lacks `libgtk-4`, `libgraphene`, `libharfbuzz-icu`, `libmanette`, `libhyphen`, and `libGLESv2`; GitHub Actions installs these dependencies. Read-only subagent audits confirmed the harness gaps and expected Shell/API response contract; neither changed files. **Outside priority change:** owner-authored commit `d0470977` adds a priority override to complete NPR1–NPR7 before resuming NQA10; the newer owner instruction takes precedence. The J2.4 code and fix remain uncommitted and preserved in the working tree. **Resume action after NPR completes:** finish J2.4 by rerunning its four-project browser matrix (local WebKit/tablet lack system libraries), fetch/integrate the latest remote, commit and push the preserved code, then verify its GitHub Actions browser matrix and staging run before closing J2.4. NPR1–NPR3 are the current priority task per the new plan checkpoint table.


**Historical checkpoint correction (2026-12-04):** the local-only J2.4 changes described in the 2026-11-30 paragraph below were not present in the clean fetched checkout. The D-046 correction has been recreated in the 2026-12-04 resume checkpoint above; the signed-template browser fixture and workflow inclusion still need to be reimplemented. The 2026-11-30 NPR-first instruction is superseded by the owner's 2026-12-03 priority to complete P0–P7 first; that plan is complete.

## NPR priority override resume checkpoint (2026-11-30)

Owner-authored remote commit `d0470977` adds the NPR1–NPR7 planner/worker/just-bash plan and explicitly prioritizes it ahead of NQA10. This is a priority override, so the queued NQA10 task is paused until NPR completion. At receipt of the override, J2.4 has uncommitted local edits in `.github/workflows/browser-plan.yml`, `docs/quality/defects.jsonl`, `tests/plan/browser/06-space-lifecycle.spec.ts`, `tests/plan/runtime/spaces-worker-test-entry.ts`, `tests/plan/support/assistant-journey-api.mjs`, and `workers/spaces/src/do/SpaceDO.ts`; preserve them unchanged. Focused SpaceDO tests pass 3/3; Spaces/Shell typechecks pass; J2.4 desktop/mobile Chromium pass, while local WebKit/tablet need missing host libraries. The new plan checkpoint table's next action is **NPR1–NPR3**. **Next action:** inventory existing planner shell and coordination code, then implement the NPR1–NPR3 substeps in the new plan and update that plan's checkpoint table after every push.


**Benchmark checkpoint (2026-12-03):** T06 passed on staging with GLM 5.3 Flash. Run `d2f3eb1e-4e22-4d85-a13e-a8e61bdc0b32`, session `d3a52ad1-0739-4915-a5f2-d9232b7c69d8`; JSON create plus planner readback succeeded. Completion visible in 54.976 s; daily meter 268,218/1M, weekly 1,216,885/2.5M. The measured amount is token quota, not a verified USD charge. Next case: T07; check quota and health before dispatch, do not bypass plan refusal.


**Benchmark checkpoint (2026-12-03):** T07 passed on staging with GLM 5.3 Flash. Run `11b762cb-7963-40f6-8196-02963f06a5a8`, session `a5983c53-6d72-4e5e-8589-6bf691d42849`; coder Delegate plus Read and independent file GET matched exact Markdown. Completion 46.068 s; daily quota 349,479/1M. Reload confirmed NQA-004: answer remains, Last run resets to `—`. Next: T08 after quota and health gate.


**Benchmark checkpoint (2026-12-03):** T09 failed. Run `f8fbf32a-5606-41b4-ba6a-24f85f96ec57`, session `c231d3c8-1200-4a1c-975a-6fec04dc42cb`; worker could not resolve `./clamp.js` in the isolated workspace and parent retries exhausted the run. Local replay passed, but the app did not run tests. Findings NQA-014 (Node sibling module resolution) and NQA-015 (retries after worker failure). Daily meter 675,260/1M. Continue at T10 after read-only health/quota check; do not replay T09.


**Quota checkpoint (2026-12-03):** Latest same-account context-usage GET: daily 935,520/1,000,000, weekly/monthly 1,884,187. This rose 260,260 from the first post-T09 read (675,260); delayed settlement versus shared-tenant activity is unresolved and does not establish cross-account transcript leakage. T10 is paused before inference because 64,480 daily headroom is below prior multi-step task usage. Continue read-only QA; resume model tasks after natural reset only.


**Read-only accessibility checkpoint (2026-12-03):** Keyboard smoke covered `/new`, `/settings`, `/workflows`, and `/extensions`. Message composer is reachable at Tab 38; sampled visible form fields have associated labels; no trap observed. Two more `/settings/data-ops` reads returned 500, reinforcing NQA-007. No form/settings mutation. Evidence is `docs/quality/benchmarks/evidence/keyboard-a11y-2026-12-03.json`. Continue non-inference QA while usage is 935,520/1M.


**Workflow validation checkpoint (2026-12-03):** Confirmed NQA-016 in the staging UI: malformed unsaved args hide the preview and disable Save/Offline mock without an explanation. No save/mock action or workflow API write occurred; only idempotent Space Bot ensure POST. Evidence `docs/quality/benchmarks/evidence/workflow-invalid-json.png`, regression RQ-14. No source fix made; continue non-inference QA while model quota remains paused.

Ruling: retire a Space's legacy sharing writers only after its scoped preview reports zero unprocessed candidates and every quarantined source has its legacy visibility/ACL bypass revoked; open quarantine metadata may remain for later admin resolution — preserves access isolation while avoiding indefinite retention of obsolete mutation paths — cost if wrong: members in quarantined legacy shares need a separate owner-approved resolution flow before access can be restored.
