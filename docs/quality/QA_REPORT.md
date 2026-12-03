# Naelao staging QA report

**Interim verdict: NOT READY for a release review.** T01–T04 and T06–T08 passed; T05 is partial and T09 failed. The owner authorized fixing QA findings on 2026-12-03. Local fixes for NQA-008, NQA-014–017 and NQA-020 now pass focused tests/typechecks, but are not yet pushed or staging-verified. T10 is blocked by natural plan headroom; T11–T26 remain untested. Further feature, role, accessibility, reliability and staging recovery coverage remains open.

## Scope and results

- Environment: `https://naelao-shell-staging.pages.dev` only.
- Account: one throwaway `@example.com` product-end-user account; one test Space.
- Model: GLM 5.3 Flash only.
- Benchmark tasks attempted: 9 (seven passed, one partial, one failed); one earlier setup failure was recovered by retry. T10–T26 remain untested. A separate `.txt` smoke was correctly blocked by quota, without a plan change or second account.
- Three additional read-only UI probes covered Spaces activity, navigation, and mobile layout; activity initially appeared as zero, but the 2026-12-03 recheck now reconciles at 8 runs/75% success/507.5K tokens. The initial freshness delay remains unexplained (NQA-005); navigation and mobile page-width checks passed.
- One unauthenticated access check returned 401 and redirected to sign-in.
- After cooldown, Projects and Sessions pages rendered without request failures. The project list showed one bot project; Sessions was empty because current assistant chats are thread-linked. The T02 answer remained visible after reload while its Stats `Last run` status did not.
- Additional read-only route review covered settings, analytics, extensions, workflows, notifications, usage, plan, assistant settings, bots, and workers. Each page returned HTTP 200 with no browser page errors or failed requests in the slow sweep. Representative pages were checked at mobile (390 × 844), tablet (768 × 1024), and desktop (1365 × 900); no page-level horizontal overflow was found. Keyboard smoke on chat/settings/workflows/extensions found no tab trap and associated labels on sampled controls, but the Message composer came at Tab 38 from the page body. Screen-reader, focus-indicator, contrast, target-size, and full assistive-technology coverage remain untested.
- Repeated Settings loads exposed NQA-007: the archive/key-rotation data endpoint consistently returned generic HTTP 500. Across visits, nine request IDs were captured; one 8-second visit produced four failures. The panel initially says there are no verified archives, then shows a generic error around eight seconds later. No archive/rotation action was triggered.
- Post-cooldown checks reproduced `Malformed JWT` on intended project detail panels (NQA-009/UI-12). Narrow exact-path fixes were pushed in `93b446dc`; staging workflow `47009503622` passed and 11 scoped routes returned 200. Computer/provider global reads remain intentionally JWT-only; the product panel now shows an explicit unavailable state (NQA-012), verified in workflow `47011828612`. Knowledge reads still return 404 under a separate `project_access` policy gap (NQA-013).
- Usage and Analytics pages show zero/no usage despite the successful GLM runs and high tenant plan meter. Their underlying ledgers appear distinct (`usage_events` scoped to Space versus tenant-level plan accounting); the product contract is unresolved, so this is not yet classified as a billing defect.
- Mobile Space-home smoke at 390 × 844 found no document-level horizontal overflow. This does not cover accessibility or all controls.
- Nine inference runs attempted across T01–T09; seven passed, T05 is partial and T09 failed. T01 took 28.161 seconds; T02 took 22.478 seconds; T06/T07 took 54.976/46.068 seconds; T08 took 89.288 seconds; T09 returned its terminal failure after 196.575 seconds. T02's final answer was correct and persisted after reload. No reliable time-to-first-token measurement was captured.
- Exact USD spend is unavailable in the UI/trace evidence. The campaign stayed under the $10 authorization to the best of available evidence; do not treat unknown provider cost as zero.
- A successful response used 11,550 input/4 output tokens (T01) and 11,572 input/39 output tokens (T02). Both traces used provider usage and answered without tools, appropriate for the prompts.
- T03, T04, T06, T07 and T08 passed after the natural daily quota reset. The separate `.txt` smoke hit `plan_token_quota_reached` before inference; it was treated as a correct safety stop. No plan-limit change, manual D1 mutation, or second-account workaround was attempted. One app-created test subspace was added to the isolated QA Space to exercise its detail flow. A later read-only check after T09 found 935,520/1M daily use; tenant-shared attribution is documented in the usage investigation. T10 was not started because its expected task size exceeds remaining headroom.
- T05's file-content assertion passed, but a broad staging API outage interrupted status/trace confirmation. A local polling-recovery hardening change now retains the durable run identifier after transient polling errors; automated and live verification are pending (NQA-010/011).

## Confirmed findings

**Fix status update (2026-12-03):** Local changes now address the source defects NQA-008, NQA-014, NQA-016, NQA-017 and NQA-020; NQA-015 has a partial prompt/result-level retry mitigation. Focused local suites and typechecks pass. Staging deployment `47059989112` succeeded. NQA-016 and NQA-017 now pass browser display/interaction checks without saving or answering; NQA-020 persistence is still unverified because `/data-ops` returns 500. NQA-008/014/015 still need live GLM confirmation. NQA-018 was reclassified as a QA identifier transcription error; no product defect was demonstrated.

1. **New product-end-user accounts use their product tenant's shared plan meter.** The new QA account showed about 925.5K/1M daily usage after its first 11.5K-token run. Code inspection confirms plan usage is aggregated by tenant/org ID, while signup gives product end users the product tenant ID. This explains high starting usage if other users or earlier activity used the same tenant. It does not expose message content. Product-level vs user-level quota scope needs an explicit decision.
2. **Preflight admission versus displayed usage remains unresolved.** T04 was refused before inference while its displayed meter was below the cap. Admission can include the estimated request and active holds, while the UI reports settled use. A later aggregate snapshot had no active reservations, but T04's contemporaneous reservation state was not captured; this is not enough to confirm a meter defect.
3. **One session-creation request returned a generic 500.** T03 failed before a session/run ID; a direct retry on the same thread returned 201. Root cause is unconfirmed and should be correlated with staging logs.
4. **Last-run status is client-local.** T02's answer and usage persist after reload, but the Stats field shows `Last run —`; T04's quota-refusal reason also disappears. Frontend code review confirms run/error state is not hydrated from durable history. Confirm the desired persistence contract.
5. **Space analytics freshness was delayed or inconsistent.** An early read showed zero activity after successful runs; later the page reconciled to 8 runs / 8 credits / 75% success / 507.5K tokens, matching the recorded benchmark runs. The reason and expected update delay remain unknown (NQA-005); there is no current demonstrated mismatch.
6. **Archive and key-rotation inventory repeatedly fails.** `/v1/spaces/:id/data-ops` returns 500 with generic errors on repeated UI requests. The panel reports an empty archive list before the delayed error appears. Server root cause is unknown; correlate the request IDs in NQA-007 with staging Worker logs.
7. **Project detail panels initially rejected valid product sessions.** Narrow path allowlist changes were pushed in `93b446dc` and staging workflow `47009503622` passed; 11 intended detail routes returned 200. Automated Router tests remain blocked by the missing local Vitest dependency. Separate global Computer/Provider panels remain unavailable to product sessions (NQA-012), and Knowledge routes still return 404 (NQA-013).
8. **Staging API became broadly unavailable during T05.** Multiple read-only APIs returned 500s and health requests timed out. The cause remains unknown; no inference is made about production (NQA-010).
9. **Settings inventory reads have persistent side effects.** Source inspection confirms the `GET /data-ops` handler inserts a storage-measurement row and deletes rows older than 365 days. A live Settings page visit issued four such GETs, all returning 500; the source finding is confirmed, but whether those failed requests committed writes and what caused the 500s are unknown (NQA-007/020).

## UX enhancement opportunities

- **NQA-019:** Authentication and recovery inputs use placeholder text as their visible labels. Chromium reports each placeholder as a textbox accessible name; adding persistent visible labels could retain context after typing. No screen-reader failure was reproduced.
- **NQA-021:** Space Bot's auto-approved-action input also relies on a placeholder visually, though Chromium exposes it as its textbox name. A persistent label could improve context in this approval-policy editor.

## Security, data integrity, performance

- No cross-account transcript access was attempted. Code evidence points to a shared tenant quota aggregate, not transcript leakage.
- Unauthenticated access to the T02 messages endpoint returned 401 and direct thread navigation redirected to `/login`; no content was displayed. Authenticated cross-user isolation remains untested.
- Four additional unauthenticated reads to the lab Space's subspace list, blackboard routes, approvals inbox and analytics returned 401 `unauthorized` without resource data (SEC-02). This does not establish isolation between two authenticated accounts.
- No unauthorized resource, destructive operation, external message, or production system was tested.
- Total response latency was 22–28 seconds in the two successful runs. Streaming/first-token latency remains unmeasured.
- A separate single-sample read-only page pass measured FCP at 0.336–1.636s and slowest API call per page at 0.776–1.143s for Spaces, Approvals, and Agents. These timings do not measure assistant generation; the first `/spaces` load was slower than the other two routes. Repeated shell bootstrap reads were observed but not attributed to a bug. Evidence: `benchmarks/route-performance-2026-12-03.json`.
- No browser JavaScript errors were recorded in the bounded benchmark runs. HTTP reliability was not clean: one T08 thread reload briefly captured 21 HTTP 500s across key UI reads; a following reload and direct read-only checks recovered. NQA-010 remains intermittent.
- A later read-only `/plugins` → `/extensions` visit also stalled during repeated read-only 500s, then rendered normally on an isolated retry after 12 seconds. `/threads` rendered its conversation list. The latest UI usage display (935.5K/1M) matched the usage API (935,520); this does not explain tenant-level attribution. NQA-010 remains open. Evidence: `benchmarks/extensions-transient-readout-2026-12-03.json`.
- Existing T07 session detail rendered its saved answer, but “Last run” remained `—` and 15 background GETs failed with 500 `internal_error`, including active-run and trace reads. This sample reinforces NQA-004 and NQA-010; it did not start a run. Evidence: `benchmarks/session-detail-transient-errors-2026-12-03.json`.
- The Settings archive inventory again returned four 500s on one visit. Code review identified the GET-side measurement insert and prune; no database query was run, so committed effects from the failed responses are unknown. Evidence: `benchmarks/settings-single-retest-2026-12-03.json`; regression spec RQ-16.
- T03's pending AskUser appeared on `/approvals` with generic approval controls and no answer fields. Both thread detail URLs tested for its listed thread returned 404, so this QA account could not reach the question card to answer it. NQA-017/018; no approval or answer was submitted. Evidence: `benchmarks/askuser-approval-thread-navigation-2026-12-03.json`.
- Agent roster/detail pages loaded; one Naelao Agent was listed, with its current “Run within limits” autonomy and 277-tool catalog entry. No settings were changed. Evidence: `benchmarks/agent-detail-readonly-2026-12-03.json`.
- The Approvals page at 390×844 had no horizontal overflow; visible decision buttons were 40px high. The question display issue remains NQA-017. Screenshot: `benchmarks/evidence/approvals-mobile-2026-12-03.png`.
- The invitation acceptance route handled a missing token safely: it displayed an invalid-link message, disabled Accept, and sent no requests. A valid token flow remains untested. Evidence: `benchmarks/invitation-invalid-link-readonly-2026-12-03.json`.
- Knowledge rendered the empty state; its Add dialog showed the 1 MiB Space limit and supported file types, with Add disabled while empty. No content was submitted. Form labels are a follow-up accessibility check. Evidence: `benchmarks/knowledge-empty-and-add-dialog-2026-12-03.json`.
- Live auth/recovery routes rendered all forms. A Chromium accessibility-tree check found non-empty textbox names from placeholders for all ten fields. Persistent visible labels are optional UX improvements (NQA-019), not confirmed accessibility failures; no screen reader was used. Evidence: `benchmarks/auth-accessible-tree-2026-12-03.json` and raw DOM captures.
- The Space Bot auto-approved-action field also has its placeholder exposed as a Chromium textbox name. A persistent label could improve context while typing; no allowlist changes were made (NQA-021 enhancement). Evidence: `benchmarks/evidence/assistant-allowlist-input-2026-12-03.png`.
- The `/approvals` page rendered the pending AskUser after the latest successful staging deploy; this is load-only evidence and does not close NQA-017/018. Evidence: `benchmarks/approvals-recheck-2026-12-03.json`.
- The original rapid 22-route sweep hit rate limits and is treated as contaminated. The slower follow-up rendered the ten listed pages and the separate representative viewport sweep found no horizontal overflow. Many features remain untested.
- Existing targeted Vitest suites could not start: the installed worker shim points to an absent root `node_modules/.pnpm` Vitest package. No dependency install was attempted due the user's instruction and zero free space.

## Remaining blockers and next steps

1. Continue the mission using `QA_TODO.md`; do not treat this interim report as completion.
2. Verify the local NQA-009 route fix with Router tests and the staging Project detail page after service recovery; continue investigating NQA-007 and the contaminated UI-13 route separately.
3. Investigate aggregate usage/reservation scope and the zero Space analytics writer without querying transcript content.
4. After staging health recovers, rerun T05 once and continue T06–T26 on the same account; do not bypass quota.
5. Measure streaming with timestamped DOM evidence and continue role/isolation, keyboard/accessibility, integration, error-recovery, and regression coverage.

## Change boundary

After this report-only checkpoint, the owner directed the work to proceed with narrow fixes and commits. NQA-009's router allowlist and regression cases, plus NQA-011's transient run-poll recovery logic and classification tests, are implemented locally. No deployment or live verification has occurred. Production remains untouched. Continue to report automated/live verification gaps explicitly.


T06–T08 also passed: JSON creation/readback (54.976 s), Markdown creation/readback (46.068 s), and Python file/test workflow (89.288 s). T08 fell back from unavailable pytest to `python3 test_is_even.py`; the trace records three passing cases and independent file GETs confirm both files. T07 reload again showed the answer persisted while Last run reset to `—` (NQA-004). Daily meter was 935,520/1M at the latest read-only check, with 64,480 remaining; exact USD spend is unavailable, so no cost total is claimed.


A read-only `/workflows` draft interaction confirmed NQA-016: malformed JSON disables save/offline mock with an empty alert; no action or remote workflow mutation occurred.

## Additional subspace coverage

- Created one clearly named test subspace inside the isolated lab Space and linked it to the lab's Space Bot project. The generated project link opened the canonical detail page, and its project, subspace, and sibling-route reads returned 200. The expected empty sibling-route state rendered. No coordination route, message, broadcast, or permission change was performed. Evidence: `benchmarks/subspace-detail-readonly-2026-12-03.json` and `benchmarks/evidence/subspace-detail-2026-12-03.png`.
- This is partial coverage only. Multi-subspace coordination and proposal review remain untested; destructive/revocation actions were not attempted.

## Assistant response timing and streaming

- T01/T02 final-answer latency was 28.161s / 22.478s, but first visible text was not timestamped. Source review shows the client requests ticketed SSE when available; on the plan-disabled path it polls every 1.5 seconds and renders `partial_answer` while a run is still active. This establishes intended behavior only, not that the live UI actually shows progressive text. The streaming claim remains unverified; RQ-10 requires a timestamped live run after quota reset using GLM 5.3 Flash.

- Empty login/signup/password-recovery form submissions were blocked by native required-field validation; email-verification actions were disabled while empty. No credentials, tokens, or non-GET requests. Evidence: `benchmarks/auth-empty-validation-2026-12-03.json`.
- Synthetic malformed-email and short-password inputs were blocked by native browser validation on login/signup/recovery; no form submit request was emitted. Valid reset/verification and email delivery were not tested. Evidence: `benchmarks/auth-invalid-input-validation-2026-12-03.json`.


## QA fix phase evidence and limits (2026-12-03)

- Local focused tests: Spaces 23/23; Agents 45/45; Shell repair suite 10/10 plus polling recovery 12/12; root failure classification 21/21. Agents/Spaces/Shell typechecks and package build pass. No live inference was used.
- Planned staging regressions after checkpoint deploy: workflow malformed-input/correction behavior (NQA-016), AskUser inbox rendering without submitting a response (NQA-017), and repeated read-only `/data-ops` GET with safe persistence observation (NQA-020).
- NQA-008, NQA-014 and NQA-015 require a GLM 5.3 Flash live reproduction to validate behavior; no extra account, quota adjustment or other model may be used. The account's natural daily cap was near exhausted at the last observation.
- No commit/push/deploy has occurred for the fixes at the time of this report update. Continue readiness verdict NOT READY until staging checks and the remaining critical user journeys are complete.


## Staging verification after QA repair checkpoint (2026-12-03)

- Commit `e4b4413b` deployed successfully to staging via workflow `47059989112`, including health probe.
- NQA-016 passes in browser: malformed args show the message, correction restores preview, and invalid mock JSON is separately reported. No workflow saved or executed.
- NQA-017 passes for display: four AskUser answer fields and Continue appear; generic approval actions are absent. No answer submitted.
- NQA-007 remains a staging failure: four read-only `/data-ops` calls returned 500; UI reference `8e8da11b-387a-45f6-9c30-55307592de2e`. This blocks live confirmation that NQA-020's deployed GET leaves persisted rows unchanged; the local SpaceDO regression passes 23/23.
- Project listing had a transient 500 and recovered after cooldown. The isolated QA Project used to reach workflows is recorded in `benchmarks/qa-fix-live-verification-2026-12-03.json`.
- No model calls, quota changes, additional accounts, external messages, or production access. Readiness remains **NOT READY**.


## NQA-007 investigation status (2026-12-03)

A 90-second, manual, staging-only Worker log summary workflow has been prepared. It filters the SpaceDO error event and emits only whitelisted exception categories/counts; it omits raw messages, request identifiers, and secrets. YAML parsing and synthetic sanitizer checks pass. It has not yet been pushed/dispatched, so NQA-007's root cause remains unknown.
