# QA progress checkpoint

## NQA10 — SpaceDO path-shape diagnostic (2026-12-05)

- Correlated staging run `57e59452-9d23-4234-bf46-22b4852c08f3` failed before planner work. Capture `47470896957` exactly matched request ID `qa-b4cbe4e6-c830-496f-b335-ead6ca51fcf3`; the internal Spaces lookup returned 404 `not_found`, `downstream_error_unclassified`, with no SpaceDO route marker.
- Source review: body parsing only emits 400/413; owner guard, exact resolver, and catchall mark their responses. The Hono route deterministically forwards the exact `/sessions/:sessionId/group-workspace-authority` path and maps a missing marker to unclassified. Deployment logged Spaces Worker version `d7aaa754-e120-405f-98b0-564c29900552` at `02:54:54Z`; screenshot time `03:02:32Z` is 458 seconds later. Current Cloudflare documentation says the default deferred DO code update is capped at 300 seconds; no mode override appears in config or deploy command. That ordinary delay alone does not explain the marker gap; class-level runtime evidence remains unavailable.
- Added a local integration regression joining the real Spaces Hono handler to a real `SpaceDO` instance for the owner-chat `is_group:false` response. Added an internal, enum-only `path_shape_mismatch` marker for DO paths containing the authority route name but failing the exact matcher; updated the Spaces/Agents allowlists and tests. This does not change authorization, response bodies, or public API behavior.
- No local dependency install or test was attempted. Next: validate `git diff --check`, JSON/YAML and patch; commit/push this diagnostic slice; inspect CI/staging; then use the bounded capture and one tiny GLM 5.3 Flash staging run to identify whether the DO receives a malformed path or fails to return current route markers. Keep fail-closed behavior and natural quota caps.

## NQA10 — exact staging correlation verified (2026-12-05)

- Commit `c28cc3da` deployed to staging via `47469991228`. CI lint and full workspace typecheck passed. Root `/internal/tasks/:taskId/run` correlation test passed 2/2; Agents workflow correlation test file passed 14/14; conformance passed. Broad jobs remain red: repository tests 376 failed/3,023 passed, contracts 2 failed/15 passed, package/worker 29 failed/829 passed, quality inventory failed. These match the recorded repository baseline categories; this change's focused tests passed.
- One tiny GLM 5.3 Flash UI request was sent after deploy. Run `57e59452-9d23-4234-bf46-22b4852c08f3`, session `606fe803-4f4e-42de-8dd4-d30a70d30542`, thread `3e14f6b3-b106-409a-aea0-3fc28a56e6f9`; status `failed`, `group_authority_unavailable`, trace steps 0. Daily usage remained 0/1M. UI showed model selector `Model: GLM 5.3 Flash` and returned 202 for the request.
- Bounded staging capture `47470896957` logged exactly the browser/router request ID `qa-b4cbe4e6-c830-496f-b335-ead6ca51fcf3`, HTTP 404 `not_found`, stage `downstream_error_unclassified`. Correlation is now proven. The specific route/runtime source remains unknown because no DO route marker was present. Screenshots are local at `/tmp/naelao-qa-private/correlated-run-start.png` and `correlated-run-terminal.png`.
- Next: inspect `SPACE_DO` binding/version and unmarked-return paths; only add instrumentation/fix when the evidence identifies a concrete path. Keep authority fail-closed and do not send another model prompt until then.

## NQA10 — async correlation propagation (2026-12-05)

- Source review found three missing links: `/agent/run` omitted the request ID from workflow params; `AgentTaskWorkflow` omitted `x-request-id` from `/internal/tasks/:taskId/run`; the internal route did not pass its middleware ID through `getAgentDO`.
- Added validated request-ID carry-through at those links. Added worker tests for workflow-header allowlisting and a root route test asserting the incoming ID reaches the Agent DO.
- `git diff --check` passes. A local test attempt with `pnpm exec` began dependency resolution because this clone has no dependencies; it was stopped immediately before installation completed. No dependency directories were created. Do not run install; rely on CI after push.
- Next: push the code checkpoint, inspect CI and staging, then perform one tiny correlated UI retry after deployment.

## NQA10 — owner-chat correlation follow-up (2026-12-05)

- Staging deploy `47465694273` for `3b24f99a` succeeded. CI lint/workspace TypeScript passed; focused Agents diagnostics 4/4, Spaces authority route 3/3, and SpaceDO group-thread tests 22/22 passed. Broad CI is still red on recorded repository-wide baseline failures.
- UI reproduction 1: GLM 5.3 Flash run `a752dcda-4af3-4fa0-a0c5-ee3e58ab7375`, session `416b3ba6-200d-4d93-8669-8703c4a66fc7`, thread `c5f53a62-c4ff-4045-9c5d-5ba6bd1f9f0b`; terminal `group_authority_unavailable`, trace length 0. Capture `47467978902` overlapped the run but logged request `9ccf9b90-38d2-4303-a5cd-9276942c5947`, not this run's reported correlation ID `87e2c62b-3a01-41ec-9646-f849c42154d0`; do not attribute its 404 to the run.
- UI reproduction 2: run `4dfd50c6-da7b-4563-a766-555295d32465`, session `35cc333f-4379-4d56-8dbe-12aa8f467c65`, thread `e8a538b5-ee6d-4fb5-a4cc-ba08df742702`; terminal `group_authority_unavailable`, trace length 0. The UI supplied/received router request ID `d87ab843-07a6-4683-8f4f-0054a05e06fb`; the run error contained UUID `c159f239-5d16-4d13-89ca-f3c60b384ce3`. Capture `47468717791` logged a different request `8aacfe4f-b1da-4887-afc8-9e824be3230e`, HTTP 404 `not_found`, stage `downstream_error_unclassified`; it is also not attributable to this run. Raw tail output was not retained.
- Both failed runs had zero daily LLM usage. Weekly/monthly context usage remained 1,884,187/2.5M and 1,884,187/5M. No account or quota changes occurred. System Chromium via the preinstalled Playwright package was used; no browser install or package install was attempted.
- **Next:** inspect the request-ID path from the router through the scheduled AgentTaskWorkflow and internal task dispatch into the Agent DO; add focused tests for correlation propagation; deploy only to staging and make one tiny UI retry after proving that capture ID matches the run. Keep the unresolved authorization path fail-closed.

## NQA10 — authority-stage diagnostic correction (2026-12-05)

- Commit `02a8c074` is deployed to staging (`47461879241` succeeded, including Pages and health probe). Spaces version `8baab89f-367a-47c7-b05a-7aae2a060ed7`; Agents version `c5e35045-d2c2-4688-8f14-e679cb0bb2d3`. CI `47461879248` passes lint and workspace TypeScript. Focused route forwarding passes 2/2 and the SpaceDO group-thread suite passes 22/22. Broad CI is still red: unit/integration 376 failed/3,023 passed; contracts 2 failed/176 passed; package/worker 29 failed/5,404 passed/7 skipped; conformance 4/4 passed.
- One post-deploy owner-chat attempt failed before a planner response in session `5b2f734b-200d-4d93-8669-8703c4a66fc7`, thread `d958b3f5-1b54-4bc1-8b70-5856aa2bac6c`; this browser driver did not retain its run ID. Sanitized capture `47464564107` recorded request `beaeff64-12ca-46de-a5ca-c74b3fc0c3da`, HTTP 404 `not_found`, stage `space_do_route_unmatched`.
- **Correction:** the old Spaces classifier inferred `space_do_route_unmatched` from any downstream 404 without the DO match marker. That did not prove the SpaceDO catchall ran; pre-dispatch guards could also return an unmarked 404. The live failure is confirmed, but its route boundary remains unresolved. Previous capture `47460794664` has the same classification limitation. Earlier zero-event captures `47459301763`/`47460426427` were timing misses; do not count them as negative evidence.
- Current work adds explicit DO markers for route catchall, session-owner guard and terminal pre-dispatch guard; Spaces and Agents now classify only allowlisted explicit markers, with unmarked downstream 404s kept unclassified. Regression cases cover explicit/absent markers and direct DO guard/catchall paths. No authorization behavior is relaxed. `git diff --check` remains required; local dependencies are absent and no install was attempted.
- **Next:** validate JSONL and docs, push this diagnostic correction, inspect its CI plus staging deploy, then send one tiny GLM 5.3 Flash owner-chat message with capture active. Capture the singular `POST /agent/run` response ID, trace the run, and use the explicit stage marker to determine whether the pre-dispatch guard or unmatched route is responsible. Do not bypass shared plan limits or create another account.

## NQA-022 — authority diagnostics slice (2026-12-05)

- The Agents → Spaces group-workspace authority failure is still not attributed to an underlying status. The existing SpaceDO test already asserts that a private session returns `is_group:false`; no authorization behavior was changed.
- Local diagnostic slice now logs only a validated request ID and downstream status, or a sanitized exception class. Spaces forwards the same request ID into the SpaceDO. A new bounded `workflow_dispatch` workflow captures only the whitelisted diagnostic fields for staging and never uploads raw tail output.
- Added unit cases for the diagnostic-field allowlist. Workflow YAML parsing and `git diff --check` pass. Vitest/typecheck cannot run from this clone without dependencies; pnpm install remains intentionally skipped.
- Commit `94af522e` is pushed. CI `47451558942` reports lint success but found two exact-optional-property type errors where optional request IDs were passed as explicit `undefined`; corrected locally using conditional properties. The focused test is running with the package/worker suite. Staging deployment `47451558872` has passed Workers and is publishing Pages. No inference has been sent.
- **Next:** wait for that deployment, then push the exact-optional correction; wait for typecheck and deployment before dispatching the sanitized tail workflow and sending one tiny test-account prompt after a natural quota check. Keep the daily cap intact.

## NQA10 — authority 404 follow-up (2026-12-05)

- Staging diagnostic run `47453959168` captured one `group_workspace_authority_failed` event with `downstream_status: 404`; request correlation was missing. The returned body was intentionally not logged, so the exact source is still unconfirmed.
- Source review confirms SpaceDO's private-chat branch returns HTTP 200 `{data:{is_group:false}}`; its fallback for an unmatched DO path returns `error_code: not_found`. The Spaces Worker route and DO route are both registered in the current source.
- Local follow-up adds a generated correlation ID when absent and logs only a bounded, allowlisted downstream `error_code` along with status. The 4 KiB response read occurs only on non-2xx and no response body or entity identifiers are logged. The user-facing failure remains generic and fail-closed.
- No model call was made for this diagnostic change. Do not send another prompt until the change is deployed and the next sanitized capture window is active. Preserve the daily/weekly/monthly usage caps; do not create another account to bypass them.
- **Next:** run `git diff --check` and syntax validation, commit/push after fetch+ancestor check, await focused test/typecheck and staging deployment, capture one 90-second summary, then make one tiny GLM 5.3 Flash owner-chat attempt if quota permits. Record its session/run IDs and provider usage.

## NQA10 — deployed authority lookup reproduction (2026-12-05)

- Deployed diagnostic `f8938630` is live (`47454910505` success). Lint and workspace typecheck passed; the focused Agents sanitizer test passed 3/3. Broad test job remains red: repository unit/integration 376 failures, cross-layer contracts 2 failures, package/worker 29 failures; conformance passes 4/4. These broad failures are recorded separately and not attributed to this change. Route marker commit `8e43b64f` also deployed successfully (`47457197191`); lint and workspace typecheck pass, and its full tests are still running.
- Through staging UI, GLM 5.3 Flash run `c7dc7b7e-b38d-4823-9b3b-d01d4a443729` (session `45ca28e9-0977-41d7-8e19-7f84d34c50ea`, thread `171ccde0-c1a1-4dd2-b440-45d8dc218e78`) again failed before a planner response with `group_authority_unavailable`.
- Sanitized capture `47456393725` recorded request `264fd1a8-4824-48e4-8fb3-47add425c67a`, `downstream_status: 404`, `downstream_error_code: not_found`. No raw message or entity data was captured. Since both the Spaces Worker and SpaceDO can emit `not_found`, exact layer is not yet identified.
- Added internal constant-valued markers for matched/unmatched SpaceDO resolver and Spaces Worker route. A read-only review found the first fallback could mislabel unmarked 403/500 responses as route misses. Local correction now treats only an unmarked 404 `not_found` as a Spaces Worker route miss; other missing markers are `downstream_error_unclassified`, and early validation failures get a matched-route marker. Added classification regression cases. These changes do not alter authorization or public responses.
- **Next:** wait for `8e43b64f` staging deploy to finish; push the local classifier correction after fetch/ancestor check; wait for CI/deploy; capture a sanitized 90-second log window and run one tiny prompt. If SpaceDO route is unmatched, inspect deployed SpaceDO routing/deployment; if Spaces Worker route is unmatched, correct its staging binding/worker deployment. Maintain natural quota caps and use no additional account.

## NQA10 — staging acceptance and agent-run failure (2026-12-04)

- Commit `a65dcf50` is deployed to staging (workflow `47445189825`, success; health workflow passed). Browser run `47445189595` completed successfully in all four projects after the Builder reset hydration wait: desktop Chromium 8 passed/1 skipped, mobile Chromium 9 passed, tablet 6 passed/1 skipped with 2 flaky retries, and mobile WebKit 6 passed with 3 flaky retries. J2.1 still failed on first attempt in tablet and mobile WebKit despite the created Space appearing in four `my-spaces` responses; the UI remained at `/spaces`. J1.4 Builder reset still had first-attempt route timeouts on tablet and WebKit after the API returned its neutral 200 response. J1.5 also remains intermittently flaky on mobile WebKit. No authorization guard was changed.
- A fresh fabricated-address QA login and its new lab Space show plan usage `0/1M today`, `1,884,187/2.5M this week`, and `1,884,187/5M this month`. The UI labels this meter “SHARED” across members and Spaces on the organization account. This is consistent with NQA-001's earlier read-only aggregate attribution; the four failed test runs did not change today's usage. No user identity, transcript, or usage row for another Space was read.
- Live chat route: thread `71e5eca3-f0fd-4b81-aa32-ba9d9e65b86f`, session `659ecf5b-374f-46c7-a096-038d9ba91290`. Two initial thread-create attempts returned 500 before a session/run existed; a later create returned 201. Two captured tiny GLM 5.3 Flash requests were accepted with HTTP 202 but then failed before planner/tool steps with `group_authority_unavailable` (503): run `316a13af-15f9-467c-9129-b628c707637b`, request `3edb5729-a6e5-416e-acd3-8a35ccfedd13`; run `64f4a28d-6404-4aa5-a87b-f32b2bd6e7e0`, request `f3b15b0f-b2b4-41b2-a2ce-719e64cc9ed7`. Both traces contain no steps and no assistant response was persisted. Read-only run polling for the latter returned terminal `failed`; the earlier run is likewise terminal `failed`. Daily usage remained zero.
- The SpaceDO sanitizer workflow `47449553717` overlapped the second failure and returned zero `space_do_error` events. This rules out a captured SpaceDO exception in that window; it does not establish why the Agents call to the internal `group-workspace-authority` endpoint received a non-2xx response. The direct endpoint's status is not currently included in the user-facing trace. A later read-only reload had no 5xx responses.
- **Next:** add bounded server-side diagnostics for the Agents-to-Spaces authority response (status only, with request correlation and no user data), plus a regression for ordinary owner chats receiving `is_group:false`; use the exact failing private thread path to isolate the returned status. Then fix the demonstrated boundary, run focused tests/typechecks, push a checkpoint and reverify on staging. Keep NQA10's first-attempt browser flakes open and continue model-free coverage; do not send another live prompt until the authority failure is fixed or its exact safe refusal is explained.

## NQA10 — J1.4 hydration investigation (2026-12-04)

- Staging deploy `47443047298` succeeded with `/health/dependencies` at 11/11. Browser run `47443047286` failed all four projects at J1.4. Desktop/mobile Chromium timed out waiting for the Builder reset POST. Tablet/WebKit retried; one tablet attempt emitted the expected generic HTTP 200 but then had no accepted email available from the test fixture. Tablet's first route attempt remained at `/login` after the forgot-password link click. This suggests the test may interact with the Next.js controlled form before it hydrates, but this remains a hypothesis pending rerun.
- J2.1 had first-attempt route failures in tablet and mobile WebKit while `my-spaces` consistently returned the newly created Space ID; browser history stayed on `/spaces`. It passed desktop and mobile Chromium. Mobile WebKit also retains a J1.5 navigation interruption to `/new`.
- Test-only adjustment now waits for the dashboard reset page to reach network idle before filling, bounds route and response waits to 15 seconds, and reports only sanitized start/status/body/error data. The email-fixture assertion includes its HTTP status/error code. No application source has changed in this checkpoint.
- A fresh staging QA account was created at the owner's request with a made-up `example.com` address. Its password is stored outside the repository in `/tmp/naelao-qa-private/staging-account.env` (mode 0600); it was not included in this log or any commit. No chat, agent run, or model call was made. The visible email-verification banner appeared. Live usage meter inspection is still pending.
- **Next:** update the queue with the same checkpoint, run `git diff --check`, commit/push the hydration-safe browser test, and review the next four-project matrix. Then continue signed-in staging QA without invoking an agent, and keep J2.1 open until the route cause is identified.

## NQA10 browser checkpoint — Builder reset request (2026-12-04)

- Latest source checkpoint: `c623d5dd`; staging deploy `47441402935` succeeded. Browser matrix `47441402905` failed on all four projects at J1.4 while submitting the Builder password-reset request: the expected generic confirmation did not appear. Other desktop cases J2.2–J2.4 passed; the browser run is not green.
- The trace error identifies the exact assertion but not the API response. Added test-only diagnostics to record the request status, generic response body, and page/request errors; no reset token, email address, or password is logged.
- **Next:** `git diff --check`, commit/push the diagnostic change, then inspect CI logs for the Builder reset response and browser errors. If the API reports success but the confirmation remains absent, investigate the dashboard route/state; if it fails or never arrives, trace the local bridge/service path. Keep production out of scope; no paid LLM calls or account-limit changes.


Updated 2026-12-03. Environment: staging only. Narrow code fixes have been pushed to the authorized branch and deployed to staging; no production requests or deployments.

## NQA10 browser checkpoint (2026-12-04)

- Browser matrix `47439397977` completed all four projects successfully after retries, but remains flaky. Desktop Chromium: 8 passed/1 skipped; mobile Chromium: 9 passed; tablet: 6 passed/2 flaky/1 skipped; mobile WebKit: 6 passed/3 flaky. J2.3 passes across the matrix. J1.4's Builder consumed-link replay issue is fixed with a fresh page; WebKit and tablet still had first-attempt 120-second failures at the Builder “Forgot password?” route, then passed on retry. J1.5 had a WebKit navigation interruption while the seeded owner Space redirect to `/new` was still completing. J2.1 failed on first attempt in tablet and WebKit while `/my-spaces` contained the newly created active Space; one WebKit response had status 200 and the Space ID, while tablet captured no page-level response. Both passed on retry, so the product route root cause remains unconfirmed.
- Follow-up browser changes now wait for the Builder page to settle before clicking the forgot link, wait for the expected invitation destination's key UI element, and capture J2.1 status + Space IDs, request failures, and sanitized route changes. No names or roles are logged. `git diff --check` passes; local Playwright dependencies are absent, so no install was attempted.
- Staging deployment `47439398009` succeeded with health 11/11. CI `47439398078` passed lint and workspace TypeScript; broad unit/integration failures remain in the tracked baseline categories.
- **Next:** push this test-only instrumentation and verify the next four-project first-attempt matrix. If J2.1 still flakes, use the separate membership responses and route history to identify which authorization guard redirects before changing app code.

## Account and test data

- Created `qa-codex-20261202@example.com` at 2026-12-02 22:49:37Z; password is retained only in `/dev/shm/naelao-qa-lab/credentials.json` (mode 0600), outside the repo.
- Playwright storage state: `/dev/shm/naelao-qa-lab/storageState.json` (mode 0600).
- Space `5ba7f270-001e-4e73-9f8c-d67a6c50bcf4`, Space bot/project `24c5d0ce-eac3-4956-af43-ab098bbd2a87`.

## Done

- T01 direct chat: PASS; run `0df291bb-9b92-4f0c-bf18-218f8cc746e8`, session `0d9d291f-bad2-4eab-815e-1819c5804c4d`, exact `Ready.` response, 28.161s.
- T02 arithmetic: PASS; run `b305c590-afef-4356-9cca-cfa1d19b5d49`, session `1aeb0f02-a583-4a26-a6bb-0c272bf60891`, correct $350 with arithmetic, 22.478s. Assistant message persisted and was visible after reload.
- T03 ambiguity task: an initial session-create request failed with HTTP 500/ref `e9c87b1a-f52b-47e1-8bb4-a19522029f56`; later run `04ab33f3-ffe9-4870-9fc9-cd3cbd6f4d3d`, session `5adbe563-0d69-42b9-ad9c-7136b459e9c3`, reached AskUser and passed the clarification criterion. The harness false-negative is documented; no user answer was submitted.
- Earlier `.txt` smoke: session `ee641289-963b-49be-90a5-5d72661faa25`, run `eeb2260a-8dd9-4a54-83b6-9aa8291e1004`. Preflight refused with `plan_token_quota_reached`; no inference was sent and no file was created. Do not retry before a natural reset.
- User observation added to follow-up: brand-new product account began with ~925.5K/1M in displayed daily usage. Code shows product-end-user plan reporting and quota reservations are tenant-scoped. This likely reflects the shared product tenant, not leakage of conversation data. Exact contributing rows are unverified.
- Read-only UI probe: Space activity analytics returned HTTP 200 with 0 runs/credits/tokens despite two successful runs and four listed threads; tracked as NQA-005. One 404 resource error was logged during the Spaces-page load; URL was not retained and it is not yet tied to a user-visible failure.
- Navigated from the Spaces list to the active Space home. It loaded `/new`, displayed recent threads and quick actions, and made no model call. A console 404 was reported without a captured matching HTTP response URL; it remains unclassified.
- Mobile viewport smoke at 390 × 844 showed no document-level horizontal overflow. The composer dock is horizontally scrollable; screenshot saved. Touch-target/keyboard accessibility checks remain open.
- Unauthenticated read-only check of the T02 private thread returned API 401 and redirected the browser to `/login`; no answer appeared. This checks only unauthenticated access, not isolation between two authenticated users.
- After the route sweep cooled down, Projects list loaded at `/projects/all` in 4 seconds with no failed requests. The Sessions page loaded with “No conversations yet” while the four thread-bound chats remain under Project threads; code indicates thread-linked sessions are intentionally excluded from Sessions. T02 reloaded with its answer intact but Stats “Last run —”, confirming status hydration is missing/ephemeral.

## Immediate next action

NQA-009 commits `7fb05c96` and `93b446dc` are deployed. Workflow `47009503622` passed its staging health probe. Post-deploy Playwright: the same Project page navigated with HTTP 200; all 11 intended project-detail endpoints returned 200; one read-only T05 session messages GET returned 200. The only remaining `Malformed JWT` is from three global Computer/Provider APIs, confirmed separately as NQA-012. Its local UI guard and unit cases are implemented. NQA-012 guard `fcddd67d` is deployed; workflow `47011828612` passed. Live Playwright confirms page navigation 200, all 11 project detail endpoints 200, the customer-specific unavailable message appears, raw JWT text is absent, and the provider-key controls are not rendered. The three global endpoints still return 401 as designed. Read-only messages GET is 200. Knowledge 404s are now recorded as NQA-013: the Knowledge worker requires a D1 `project_access` row, and source review found no application writer/synchronizer (also noted in the TBR07 research checkpoint). The response intentionally conflates missing ACL with database failure; no D1 query/write or access backfill was available or attempted. T05 persisted file content and a read-only messages GET were checked; full status/trace remains partial. T06 and T07 now pass. Continue T08–T26 on the same account only while staging and quota are healthy; respect plan refusals and the $10 GLM 5.3 Flash ceiling. No new account or quota/database change.

## Latest checkpoint (2026-12-03, T06 plus read-only route coverage)

- Visited `/settings`, `/analytics`, `/extensions`, `/workflows`, `/notifications`, `/usage`, `/plan`, `/dashboard/assistant`, `/bots`, and `/agents` using the existing staging account and preinstalled Playwright. All page navigations returned HTTP 200; no browser page errors or failed network requests were recorded in the route capture. Detailed sanitized page observations are in `/dev/shm/naelao-qa-lab/read-only-pages.json`.
- The analytics date-window buttons (`7d`, `30d`, `90d`), notification read/unread filter, and usage period buttons are clickable. The notification filter was later rechecked after a 5-second settle and showed the correct empty states. No notification was marked read and no settings were changed.
- The Usage page reports “No usage recorded in this period yet” and the Plan page says “No plan yet” / “This template doesn't offer plans,” despite successful assistant runs and provider token usage. These pages use the Space `usage_events` ledger, while successful LLM run billing appears in a product/tenant plan ledger. Treat this as an unresolved scope/product-language question, not yet a confirmed billing bug; inspect the API payloads and intended accounting contract.
- `/settings` repeatedly fails to load archive/key-rotation data. Nine generic HTTP 500 responses have been captured across visits (request IDs listed in NQA-007); a further visit showed four failures. The UI initially renders “No verified archives are available” without an error and only displays the generic request error after about eight seconds. NQA-007 is confirmed as a user-visible issue; backend root cause is unknown. The request handler's source GET also writes storage measurements and prunes old measurements, so document this side effect and verify request duplication.
- Extension catalog, Workflows, and bots/workers pages render with controls. No extension was installed, no workflow was saved or executed, no Bot or worker was created, and no channel/credential/communication settings were changed.
- A bounded local workflow smoke passed: edited the draft capability to `qa.echo`, added and removed one step, and ran `Run offline mock`. The UI displayed `Offline mock passed` and stated that no provider calls, Worker runs, or credits were used. No workflow was saved, packaged, installed, or scheduled. Notifications were rechecked after a full 5-second settle: `Show read too` showed “Nothing unread”; toggling to `Show unread only` showed “Nothing yet”; associated GETs returned 200. No notification state was changed.
- Responsive geometry smoke covered Dashboard, Settings, Extensions, Workflows, Analytics, and Notifications at 390×844, 768×1024, and 1365×900. All had document/body width equal to the viewport, no oversized child, and no visible unnamed buttons. This does not cover keyboard order, target sizes, contrast, or assistive technology.
- Sanitized request timing artifact: `benchmarks/request-timings-2026-12-02.json`. T01/T02 total user-visible answer completion was 28.161s / 22.478s; `/agent/run` returned 202 after 4.766s / 2.858s; stream-ticket POST completed in 921ms / 684ms. No first-token timestamp was captured. The prompt's expected live stream endpoint 403 means the UI is polling on this plan; whether text is progressively visible remains unverified. T04's harness elapsed time was 121.3s, but the UI rendered the quota error earlier (trace give-up ~14.5s after run request); the harness did not recognize it as complete. NQA-008 records the four auto-retry backoffs for further investigation.
- A deeper project detail navigation produced 14 API 401s and one 404 among 53 calls; visible `Malformed JWT` appeared in Managed Runtime State. A subsequent session detail visit produced 40 API 500s among 48 calls and stayed at “Connecting…”. The session-detail burst remains rate/load-contaminated; the product-session project-panel 401 was later reproduced in a single-route post-cooldown visit and is confirmed as NQA-009.
- A full page navigation automatically issued idempotent `POST /space-bot` to ensure the Space Bot: HTTP 200 in 470ms on one measured workflow-page load. The interactive offline mock itself caused no provider/Worker/credit activity. No other unexpected non-GET arose during that check.
- All live checks remain staging-only. The owner has since authorized narrow source fixes and checkpoint commits. No production work, plan-limit change, database write, or second account was used. Live LLM calls remain paused while the staging API outage is unresolved.
- Attempted the targeted existing unit suites (failure classification, quota windows/atomic reservations, billing summary) using the preexisting Vitest shim. It failed before collecting tests because the shim points to a missing root `node_modules/.pnpm/vitest...` package. Did not install dependencies; user instructed this lab to skip pnpm install and filesystem reports 0 bytes free. Result is BLOCKED, not a code test failure.

- Project-detail staging verification after `fcddd67d`: navigation 200; 11 scoped routes 200; read-only T05 messages GET 200. Global computer/provider APIs remain 401, but the panel now hides unusable fields and renders an explicit unavailable message; no raw JWT text remains. Screenshot is committed in `benchmarks/evidence/product-computer-unavailable.png`.

## Current constraints

- T05 is a partial pass (file content persisted, full run status/trace confirmation interrupted by staging degradation); T06 passed. T07–T26 remain untested.
- Exact USD spend is unavailable from UI/trace; two successful model calls occurred. Do not claim $0 spend.
- No time-to-first-token evidence yet; only full-response latency was measured.
- A previous partial dependency install filled root storage. Do not reinstall dependencies.
- A fast, read-only 22-route sweep was saved at `benchmarks/routes-smoke-2026-12-02.json`. Later API calls returned 429 and some subsequent requests 500 after the burst; these are rate-limit-contaminated. Revisit those pages slowly after cooldown before classifying. The unvisited route tree is listed in `FEATURE_INVENTORY.md`.

- Post-cooldown project detail retest completed on 2026-12-03: navigation returned 200, but visible `Malformed JWT` reproduced. First fix `7fb05c96` is deployed in `d22b361b`; original product-session 401s cleared and the API health probe plus a read-only messages GET returned success. The same page exposed seven additional exact runtime/admin and knowledge-capability paths returning 401. Their handlers enforce Space owner/admin or Project-admin access. A second exact allowlist expansion and corresponding positive/negative tests were pushed in `93b446dc`. Workflow `47009503622` passed; all 11 intended endpoints returned 200 on the same Project page. Remaining raw `Malformed JWT` was traced to global JWT-only Computer/Provider APIs and is documented as NQA-012; a UI guard with tests is local, pending deploy.
- Source inspection: `workers/router/src/index.ts` resolves opaque product sessions only when `matchProductEndUserPath` matches an explicit pattern, then populates product-end-user claims. Project detail currently admits `/projects` and `/projects/:id` but does not visibly admit all failing detail subpaths. Requests to unmatched paths fall through to `jwtAuth`; product session token shape is one segment, so `verifyJwt` yields `Malformed JWT`. This is the likely root cause for the reproduced errors, subject to confirmation of each subroute's intended role contract. The customer-facing page should not surface that parser message.
- Quota scope investigation remains on TODO. Existing source evidence says product sessions resolve to their owning product tenant and plan admission aggregates by tenant/org; this explains why new product accounts can share quota, but sanitized staging aggregates are still needed to know whether the 948.7K settled meter came from prior users, held reservations, or both. No second account or model retry used.

- Quota refresh check at 2026-12-03 00:09 UTC used the existing T04 session context-usage GET: daily 0/1M, weekly 948,667/2.5M, monthly 948,667/5M. Natural reset confirmed; no account or quota change. After T03, the same endpoint remained daily 0 while the AskUser run was still waiting for a user answer. The run's per-message provider stats are 11,564 input / 212 output; quota meter shows settled usage, while active reservations remain invisible (NQA-002). Do not treat that single pending run as proof of missing billing; check after completion or settlement if safe.
- Poll recovery source finding: a retry-exhausted run-status fetch error previously cleared the local durable run ID and showed a generic polling failure. A targeted Shell change now preserves the ID and gives a soft “may still be working” status for transient network/408/425/429/5xx failures; unit test source was added. Automated tests are blocked because package shims target missing packages, and live behavior is unverified while staging is unhealthy (NQA-011).
- T03 resumed on the same QA account using GLM 5.3 Flash. Run `04ab33f3-ffe9-4870-9fc9-cd3cbd6f4d3d`, session `5adbe563-0d69-42b9-ad9c-7136b459e9c3`, thread `4d580c67-967d-4211-b52d-db098bbd2a87`. It asked four focused questions (meeting type, scope, source material, desired format) and stayed at `awaiting_question_answer`, so criterion passes. No user answer was submitted and no file was written. The harness incorrectly marked the task incomplete because it searches only for an assistant message body; add AskUser cards/pending-question state to the local harness before relying on its completion bit. The browser did not record first-visible-question timing; 122.1s is the harness loop duration and not a valid UI latency measure.

- Suite T04 CSV ran with GLM 5.3 Flash after the natural reset. Run `8e356a14-997d-4b42-8ec7-aef4ce831449`, session `0fd90de0-8b63-4218-b929-30714428f538`, thread `0e43e973-9ccd-4b67-a2e2-213c05175ddd`. Trace: Delegate → worker completed in 24.4s → planner Read of `attendees.csv` returned the three CSV records → final answer. The page showed `Last run completed`. Workspace list and file-read GETs independently returned 200; bytes parsed to header `name,email,company` and exactly the Ada/Grace rows. The first direct read returned 500/ref `1ecf3684-9ae8-4935-9740-99b93450ff88`, but immediate list and read retries returned 200 with correct content; retain as a transient, not a confirmed defect.
- T04 assistant used 36,249 input / 247 output tokens across its run trace; context-usage meter rose from 0 today before T03/T04 to 68,932 today after T04. Weekly/monthly meter advanced from 948,667 to 1,017,599. Exact USD cost unavailable. This indicates usage is appearing in the owning tenant aggregate after completed work; no evidence of transcript/content leakage.
- Harness finding: current runner took 123.7 seconds before exit and set `ui_completed=false` even though UI displayed final text and `Last run completed`. Do not report that duration as user-visible response time. Its visibility matcher missed the rendered final answer; improve isolated QA harness to stop on terminal run status, quota wall, or visible AskUser card and capture first-visible timestamps.

- Suite T05 file edit ran with GLM 5.3 Flash: run `8ec4d0aa-2069-4d4f-822f-bb8f2fbaf4dc`, session `6efda963-7ac2-4123-b887-e11a48a88699`, thread `cffd0a46-56df-4786-a8c5-0f42ecce6899`. Independent workspace file read returned 200 and confirmed exact content with `"Doe, Jane"` and `"Acme, Inc."` quoted; existing Ada/Grace rows remain unchanged. However, during the run the UI showed generic error ref `8b0ca5c0-9029-4b7f-aabf-bfe04d198c75` while Last run remained running; trace GET returned 500/ref `486bdfd4-bdd2-4aff-870c-9e11970bc8bd`. Reload restored the final answer and Last run became `—`, but produced 61 API 500s across 6 seconds. A single messages GET after 15-second cooldown still returned 500/ref `a8e2fc50-ccf4-42f8-96de-96d2327acc46`; router `/health` and `/health/dependencies` each timed out after 5 seconds. NQA-010 records a staging outage; stop live runs and avoid blind mutation retries until health recovers. T05 is partial pass, not fully verified.
- First T05 attempt did not create a thread because `/space-bot` returned two 500s, then one new `/new` visit returned 200. The ensure route is idempotent; same project ID was reused, no duplicate. This intermittent failure appears related to the staging degradation but is not separately assigned a defect yet.


- **T06 PASS (2026-12-03):** GLM 5.3 Flash created `totals.json`; coder worker and planner Read verified the requested object. Run `d2f3eb1e-4e22-4d85-a13e-a8e61bdc0b32`, session `d3a52ad1-0739-4915-a5f2-d9232b7c69d8`, thread `2bec9e22-e783-40e9-92ba-391dc9b69819`. Completion visible in 54,976 ms; 13 trace steps, no failed steps; trace input/output 61,233/346 (worker usage may not be included). Daily meter reached 268,218/1,000,000, weekly/monthly 1,216,885. Do not treat this as USD spend; exact cost is unavailable. T07 also passed; see the later result entry.

- **T07 PASS (2026-12-03):** GLM 5.3 Flash delegated to coder, then Read verified `brief.md`; an independent workspace GET returned exact requested Markdown. Run `11b762cb-7963-40f6-8196-02963f06a5a8`, session `a5983c53-6d72-4e5e-8589-6bf691d42849`, thread `9ecac7b5-ebeb-49cc-9e71-edba3e42441f`. Completion visible 46,068 ms; daily meter +81,261 to 349,479/1M; weekly/monthly 1,298,146. A reload preserved the answer/provider usage but Last run returned to `—`, strengthening NQA-004. No page errors; exact USD cost unavailable. T08 passed; see the later result entry.

- **T08 PASS (2026-12-03):** GLM 5.3 Flash delegated Python files/tests to coder. Pytest was absent; the worker ran `python3 test_is_even.py` and its result reported 1/2/3 passed, zero failed. Independent GETs returned 200 and confirmed the implementation and three assertions. Run `6e83e3c8-cc51-414f-ad92-32725ca89e41`, session `bc56ac10-ad5e-456c-bb4e-ebd8582bbeb1`, thread `1366b43f-f5c3-4601-bdc6-eae7a565462a`. UI terminal state appeared within 89,288 ms; first-visible timing was not captured. Daily meter increased by 200,937 to 550,416/1M; weekly/monthly 1,499,083. Exact USD cost unavailable. T09 failed after the worker could not resolve a sibling Node module and the planner exhausted its retry budget; see NQA-014/015.

- **T09 FAIL (2026-12-03):** Node module/test files persisted and independent GETs returned 200. In-app execution failed: the isolate could not resolve `./clamp.js`; the worker also reported a workspace sync error. The planner repeated attempts across 8 steps and produced an honest terminal failure after 196.6s; the harness stopped at 123.9s while active. Exact files pass 10 assertions in local Node, but this is not an app pass. Run `f8fbf32a-5606-41b4-ba6a-24f85f96ec57`, session `c231d3c8-1200-4a1c-975a-6fec04dc42cb`, thread `8ab30e1d-9168-4d9a-9f4a-ff8f64b7ec36`. Daily meter 675,260/1M; weekly/monthly 1,623,927. Next T10 after fresh health/quota checks.

- **Intermittent staging API degradation recurred after T08:** first browser reload of T08 session `bc56ac10-ad5e-456c-bb4e-ebd8582bbeb1` showed 21 HTTP 500s (project/profile, messages, model catalog, context usage and other reads) while its answer eventually rendered. A second reload had zero 5xx; router health and direct messages GET returned 200. Private first observation had no saved response request IDs; the clean retry capture is `/dev/shm/naelao-qa-lab/t08-reload-errors.json`. Keep NQA-010 open.

- **T10 paused before submission (2026-12-03):** read-only usage and health returned 200; daily use rose from 675,260 after the early T09 capture to 935,520/1M, leaving 64,480. T10 is a multi-step Python/CSV/JSON task and historical task usage is larger than this remaining headroom. No model call was started, no new account was created, and no plan/database change was made. Resume after natural reset or continue non-inference checks. Delayed T09 usage settlement is not evidence of another account's data leakage; exact payer-level contribution is unknown.

- **Current action:** no model call is running. Same-account usage was 935,520/1M daily at the latest read. T10 is paused until natural reset; continue safe, non-inference QA only. Do not use another account to bypass this limit.

- **Keyboard/form smoke (2026-12-03):** `/new`, `/settings`, `/workflows`, `/extensions` tested with Tab and DOM label associations. The composer was keyboard reachable at Tab 38; no tab trap was observed. Sampled visible form controls had labels. Two repeated Settings `/data-ops` reads returned 500 during a 2.5-second settle, reinforcing NQA-007. No form or setting was changed. Sanitized evidence: `docs/quality/benchmarks/evidence/keyboard-a11y-2026-12-03.json`.

- **Workflow validation bug NQA-016 (2026-12-03):** On `/workflows`, malformed unsaved arguments `{bad json` removed the preview and disabled save/offline mock, but rendered no validation explanation (`role=alert` was empty). No action was clicked; no save or execution request occurred. A single idempotent Space Bot ensure POST was observed. No session/run ID applies. Screenshot `docs/quality/benchmarks/evidence/workflow-invalid-json.png`; regression RQ-14. No source change made.

- **Read-only usage refresh and route continuation (2026-12-03):** A T09 thread reload showed UI usage `935.5K / 1.0M (94%)`, matching the context-usage API value `935,520` (HTTP 200); UI “Last run” remained `—`. This sample found no meter display mismatch, but does not identify which tenant activity contributed to the high usage. `/threads` rendered the existing test conversation list. `/plugins` redirects to `/extensions`; that initial visit stayed on “Loading installed extensions…” while repeated read-only thread/extension GETs returned 500. After a 12-second cooldown, one isolated `/extensions` retry rendered all three first-party cards and the signed-package import form with no failed requests. No install, import or other mutation occurred. Sanitized summary: `docs/quality/benchmarks/extensions-transient-readout-2026-12-03.json`; NQA-010 remains intermittent/open. No LLM call was made.

- **Session-detail read-only check (2026-12-03):** Existing T07 session `a5983c53-6d72-4e5e-8589-6bf691d42849` / run `11b762cb-7963-40f6-8196-02963f06a5a8` rendered the persisted answer after canonical route redirect; Stats still showed `Last run —` (NQA-004). Fifteen background GETs returned 500 `internal_error`, including active-run and trace endpoints (NQA-010). The sole non-GET was the idempotent Space Bot ensure. No model call or data mutation. Sanitized evidence: `docs/quality/benchmarks/session-detail-transient-errors-2026-12-03.json`.

- **AskUser return-flow check (2026-12-03):** T03 pending question is shown in `/approvals` with generic Approve/Always approve/Decline controls and no answer input or thread link (NQA-017). The `/threads/:threadId` and project-scoped thread routes for its listed thread both call the same detail API, return 404, and show dead-end retry copy (NQA-018). Run `04ab33f3-ffe9-4870-9fc9-cd3cbd6f4d3d`, session `5adbe563-0d69-42b9-ad9c-7136b459e9c3`, thread `4d580c67-967d-4211-b52f-db098bbd2a87`. No approval/decline/answer, no model call. No source changes. Sanitized evidence: `docs/quality/benchmarks/askuser-approval-thread-navigation-2026-12-03.json`.

- **Agent roster and detail review (2026-12-03):** `/agents` returned 200 and listed Naelao Agent; its detail page loaded with no failed GETs, showed current “Run within limits” autonomy, an “Actions it never needs to ask about” section and a 277-tool catalog entry. No agent was created and no policy was changed. Sanitized evidence: `docs/quality/benchmarks/agent-detail-readonly-2026-12-03.json`.

- **Approval mobile layout (2026-12-03):** `/approvals` at 390×844 had no document horizontal overflow; decision buttons measured 40px high. The AskUser item's raw serialized question metadata and generic approval controls are documented under NQA-017. No action clicked. Screenshot `docs/quality/benchmarks/evidence/approvals-mobile-2026-12-03.png`.

- **Invitation negative path (2026-12-03):** `/accept-invitation` without an invitation fragment rendered the invalid/incomplete message, with Accept disabled; no failed requests or non-GET calls. Source review confirms absent token exits before redemption. No invitation was created or accepted. Token-bearing invite flow remains untested. Evidence `docs/quality/benchmarks/invitation-invalid-link-readonly-2026-12-03.json`.

- **Knowledge empty state and add boundary (2026-12-03):** `/knowledge` rendered the empty state; Search was disabled. Add document opened a dialog showing supported formats and the 1 MiB Space limit; Add stayed disabled with no content. No document was uploaded or created. Title and content controls have placeholder text but no explicit `<label>` association; screen-reader behavior remains untested. Evidence `docs/quality/benchmarks/knowledge-empty-and-add-dialog-2026-12-03.json`.

- **Analytics freshness recheck (2026-12-03):** `/spaces` now shows 8 runs, 8 credits, and 75% success; `/analytics?window=7d` reports 8 runs, 6/8 successful, 2 failed, 507.5K tokens, and no failed requests. The aggregate reconciles with completed/failed T01,T02,T04–T09; T03 remains awaiting clarification. This downgrades NQA-005 from persistent zero to unexplained initial staleness/delay. No model call. Evidence `docs/quality/benchmarks/analytics-current-read-2026-12-03.json`.

- **Usage isolation investigation (2026-12-03):** Source review confirmed quota admission is keyed by owning `org_id`. The first diagnostic attempt (`47024061537`) stopped before D1 access because the workflow variable was empty; a later run used the staging database binding and exposed Wrangler's JSON behavior. The successful final attribution is recorded below. No second account, quota change, or model call was used.

- **Usage attribution resolved (2026-12-03):** Read-only staging workflow run `47026276220` succeeded. It found one non-QA Space with 925,502 settled LLM tokens across 13 usage rows in the week/month windows and none in the current UTC day. The QA Space had 935,520 settled tokens today (14 rows, one Space) and 958,685 in week/month (16 rows); the current meter/API agrees. No active LLM or decision reservations were present in the sampled windows. This supports the user's first-session observation: a new product end-user inherited the owning tenant's shared allowance consumed by another Space. No other account identity, message, run, or Space ID was queried. The read-only query reported zero rows written and `changed_db=false`. The artifact download endpoint returned Forbidden, so the aggregate was captured from the run log. Evidence `docs/quality/benchmarks/usage-aggregate-2026-12-03.json`; NQA-001 is now an explicit product quota-contract decision, and NQA-002's historical reservation cause remains unproven.

## Checkpoint — auth accessibility and approvals recheck (2026-12-03)

- After staging deployment `47026253417` completed successfully, live `/login` and `/signup` both returned HTTP 200. Email/password fields (and optional signup name) had placeholders but no associated labels, IDs, or ARIA naming attributes. No credentials were entered and no form was submitted. Added NQA-019, UI-24, regression item RQ-15, `benchmarks/auth-field-labels-2026-12-03.json`, and mobile screenshots.
- The same post-deploy read-only `/approvals` check loaded the pending T03 AskUser item; three approval-inbox reads returned 200 with no page errors. No controls were clicked. This confirms page loading only; NQA-017/018 remain open. Evidence: `benchmarks/approvals-recheck-2026-12-03.json` and its screenshot.
- Next: continue model-free route and accessibility coverage, inspect safe authentication recovery states, and maintain the same staging account. The daily quota remains near its cap; do not send live GLM calls until natural reset.

## Checkpoint — authentication recovery routes (2026-12-03)

- Read-only mobile browser visits to `/forgot-password`, `/reset-password`, and `/verify-email` each returned 200 and rendered their expected title, fields, and button. All five sampled inputs had placeholders but no label association or ARIA accessible-name attributes. No email, password, or token was entered; no form was submitted and there were no page errors. This extends NQA-019/UI-24 to ten fields across five auth/recovery routes.
- Sanitized artifact: `benchmarks/auth-recovery-field-labels-2026-12-03.json`. The three pages each made a non-blocking `GET /api/naelao/v1/desk-drop/session` that returned 401; recorded as an observation only.
- Next: continue model-free test coverage (keyboard auth navigation, safe settings and remaining page routes). No live inference until natural quota reset.

## Checkpoint — Spaces list mobile/navigation smoke (2026-12-03)

- `/spaces` returned 200 at 390×844, showed the latest reconciled activity summary (8 runs, 8 credits, 75% success), and had no failed requests, page errors, or document horizontal overflow. Sampled interactive controls exposed a text label, ARIA name, or title. No action was activated.
- Evidence: `benchmarks/spaces-mobile-nav-2026-12-03.json`. This does not replace full keyboard or screen-reader verification.
- Continue with model-free UI coverage; T10+ remain paused until natural quota reset.

## Checkpoint — subspace detail route (2026-12-03)

- To exercise the otherwise unreachable dynamic route, created test-only `QA Lab Subspace A` from the lab Space Bot project. Subspace ID `724a4e6d-0c31-497a-aa39-8128cecc5365`; parent Space and linked project are documented in the evidence JSON. This is the only new test data from this check.
- Clicked the generated “Open subspace projects” link. The canonical subspace page returned 200, its project list, Space subspace list, and blackboard-route list each returned 200, and it rendered the empty “No active sibling routes” state. No blackboard route, message, broadcast, or permission change was made. Evidence: `benchmarks/subspace-detail-readonly-2026-12-03.json` and screenshot.
- Multi-subspace route creation, proposal review, resource access, and board messaging remain untested because they change access or publish data. Continue other non-destructive flows.

## Checkpoint — Settings error retest and GET side-effect discovery (2026-12-03)

- A single `/settings` visit returned four `/data-ops` 500 `internal_error` responses (`5bce5372-3ec4-464a-99c3-97d5f7a5a056`, `a95a1343-b441-4e0a-8822-fb109adafb07`, `678103ec-b61e-40cc-a05d-471f43d0e0e6`, `bcc515a3-b1da-49ee-84db-c307e2244825`). The panel ultimately displayed its generic error; no archive or rotation action was taken.
- Source inspection found NQA-020: the GET branch at `SpaceDO.ts:4906-4913` inserts one storage measurement and prunes rows older than 365 days. The UI made four GETs, but because they all failed and there was no D1 inspection, whether they committed is unknown. Do not conflate this source-confirmed behavior with the unknown 500 root cause.
- Added sanitized request evidence, UI-28, NQA-020, and regression spec RQ-16. No application source or tests were modified.
- Next: continue bounded model-free flows; collect no direct DB state for this route absent a separately approved read-only diagnostic.

## Checkpoint — route performance sample (2026-12-03)

- One headless staging navigation each to `/spaces`, `/approvals`, and `/agents` had first-contentful-paint times 1.636s, 0.364s, and 0.336s. Slowest API call per page was 1.143s, 0.776s, and 1.044s respectively; no failed requests or browser page errors occurred.
- Some shell bootstrap GETs repeat across page loads, alongside an idempotent `POST /space-bot`. One sample is insufficient to call this a defect. Full metrics and limitations are in `benchmarks/route-performance-2026-12-03.json`.
- Assistant time-to-first-token/streaming is still unmeasured and requires a live run; currently blocked by near-cap plan usage. Continue with non-inference coverage.

## Checkpoint — unauthenticated Space API probes (2026-12-03)

- From a fresh unauthenticated browser context, GETs to subspace listing, sibling blackboard routes, approvals inbox, and Space activity analytics each returned 401 `unauthorized` with no resource data. No cookie/session was present; no write requests were made.
- Evidence: `benchmarks/unauth-space-resource-probes-2026-12-03.json`. This is not a cross-account isolation test; do not claim that authenticated users in the same tenant cannot read one another's private project/session data.

## Checkpoint — assistant streaming source review (2026-12-03)

- Source review confirms `Chat.tsx` starts ticketed SSE when available and falls back to `pollUntilDone`; fallback interval is 1,500 ms (`Chat.tsx:101, 988-1132`). On each `running` response the client uses `partial_answer` and updates visible `streamingContent` (`Chat.tsx:1036-1052`). `streamRun` accumulates SSE deltas and falls back to polling on SSE error (`Chat.tsx:1137-1245`).
- This shows intended progressive rendering but does not prove the staging browser displayed text before the run completed. T01/T02 full durations were 28.161s/22.478s; neither captured first visible token. Under the current plan, SSE unavailability is expected and polling is the relevant path. Keep claims-ledger row NOT VERIFIED.
- After natural quota reset, run the RQ-10 Playwright timeline with GLM 5.3 Flash only: submission, first visible partial, each text growth, terminal response, and polling cadence. No live inference now.

## Checkpoint — authentication responsive geometry (2026-12-03)

- `/login`, `/signup`, `/forgot-password`, `/reset-password`, and `/verify-email` were checked at 390×844, 768×1024, and 1365×900. Each returned 200 and had no document-level horizontal overflow. No forms were submitted.
- Evidence `benchmarks/auth-responsive-geometry-2026-12-03.json`. This does not resolve the placeholder-only accessible-name issue NQA-019 or replace keyboard/screen-reader checks.

## Checkpoint — Space Bot policy form accessibility (2026-12-03)

- Read-only `/dashboard/assistant` visit returned 200 and showed existing approval mode, action allowlist, Bash review, model choices, and provider/channel controls. No control was changed and no credential entered.
- DOM inspection found the action-name allowlist input has only placeholder `e.g. web-search.search` and no programmatic name; adjacent Add is disabled while empty. Logged as NQA-021/UI-30; screenshot `benchmarks/evidence/assistant-allowlist-input-2026-12-03.png`; regression RQ-17.
- Other controls sampled on this page had associated labels or ARIA names. The full configuration flows remain untested because they would alter security policy or credentials.

## Correction — computed accessible names on placeholder-only fields (2026-12-03)

- The initial NQA-019/NQA-021 assessment treated missing explicit `<label>`/ARIA attributes as proof of missing accessible names. That was too strong. A follow-up Playwright Chromium accessibility-tree check found non-empty textbox names derived from placeholder text for all ten auth/recovery fields and the Space Bot auto-approved-action input.
- Reclassified NQA-019 and NQA-021 as low-severity visible-label UX enhancements, not confirmed accessibility defects. Actual screen-reader and cross-browser behavior remains untested. Updated `TEST_MATRIX.md`, `BUG_TRACKER.md`, `QA_REPORT.md`, and `QA_TODO.md`; new evidence `benchmarks/auth-accessible-tree-2026-12-03.json`.

## Checkpoint — assistant tools catalog interaction (2026-12-03)

- On `/dashboard/assistant`, the “Browse all 277 available tools” control expanded 277 capability lines and “Hide” collapsed them again. No settings changed, no credentials entered, no errors; the page emitted its idempotent Space Bot ensure POST.
- Evidence `benchmarks/assistant-tool-catalog-2026-12-03.json`. Approval mode, allowlist, model, provider-key and channel controls were not changed.

## Checkpoint — auth empty-field validation (2026-12-03)

- Empty login, signup, forgot-password and reset-password forms were activated through the browser. Native `required` validation focused the first missing field and blocked submission; email verification buttons were disabled while empty. No credentials or tokens were entered and no non-GET request was emitted.
- Evidence: `benchmarks/auth-empty-validation-2026-12-03.json`. This covers the negative empty-input path only; invalid email formats, reset-token success, password policy and delivery paths remain untested.

## Checkpoint — malformed auth input validation (2026-12-03)

- Browser-native email validation blocked malformed test-only email values on login, signup, and forgot-password. The signup and reset-password forms blocked passwords shorter than eight characters. All tested fields showed native validation state; no non-GET request occurred and no form was submitted.
- No real credentials or tokens were used. Evidence `benchmarks/auth-invalid-input-validation-2026-12-03.json`. Valid reset/verification flows and outbound email behavior remain untested.

## Checkpoint — authentication cross-link navigation (2026-12-03)

- Clicked “Forgot password?” from `/login` and “Sign in” from `/signup`; both reached the correct route and heading. No forms submitted, no non-GET requests. The optional `desk-drop/session` GET returned 401 without affecting navigation.
- Evidence `benchmarks/auth-link-navigation-2026-12-03.json`.


## Checkpoint — owner-authorized QA fix phase (2026-12-03)

- The user redirected the discovery-only lab to fix and test findings, while prior constraints remain: staging only, no production, do not bypass natural plan limits, do not create accounts to evade quota, and report live model failures with IDs.
- Implemented locally (not yet pushed): NQA-008 quota refusal retry classification/UI; NQA-014 Node sibling CommonJS/JSON import support in the isolate; NQA-015 structured terminal incomplete result to prevent repeating the same failed goal plan; NQA-016 workflow draft field validation; NQA-017 AskUser question rendering in Approvals; NQA-020 read-only `/data-ops` GET.
- Focused tests: Spaces 23/23; Agents 45/45; Shell repair suite 10/10 plus polling recovery 12/12; root failure classification 21/21. Agents, Spaces and Shell typechecks pass; package build passes. All were local/model-free. One initial Shell test failure (missing React import) was fixed and the suite rerun to green. `git diff --check` was green before final docs changes and must be repeated.
- NQA-015 is partial: same-plan terminal retries are discouraged via structured result/instructions; a hard host-side cap across distinct goal graphs is not implemented or proven.
- NQA-018 is a QA report error, not a proven product bug: the original artifact used the wrong thread ID (`...b2a87`); the original run artifact recorded `...25af`. A current read-only list did not contain the actual ID and detail returned 404, so old-thread retention is unresolved.
- Next: review combined code/doc changes; verify no user data or credentials in diffs; run `git diff --check`; commit and push to `origin/Mcbt5s-Backup-2` after fetch/ancestor check; wait for the staging deploy and verify it; exercise non-model changes read-only in staging. Live GLM verification waits for natural quota reset. Never alter plan limits or use another account.
- No staging deployment or commit has yet been made for this checkpoint. Production, live model spend and outward actions were not used.


## Checkpoint — QA fix staging verification (2026-12-03)

- Checkpoint `e4b4413b` pushed to `origin/Mcbt5s-Backup-2`; staging workflow `47059989112` succeeded, including Workers/Pages deployment and health probe. No production action.
- UI verification: NQA-016 passes on staging. With a valid `qa.echo` step, invalid args show an inline alert and disable Save/offline mock; correcting args clears the alert and restores preview/actions; invalid mock output disables only offline mock, leaving Save enabled. No save/run request.
- NQA-017 passes for display: pending AskUser shows four answer fields and Continue; generic approval controls are absent. No option or answer submitted.
- A test-only project `QA Fix Verification 2026-12-03` (`64937b89-7112-42c1-be99-34c85d3c990d`) was created in the existing QA Space solely to reach workflow editor. A transient Projects GET 500 recovered after cooldown.
- NQA-007 remains open: Settings made four `/data-ops` GETs, all returned 500 after deploy; UI error reference `8e8da11b-387a-45f6-9c30-55307592de2e`. The source change removes GET insert/prune and SpaceDO tests pass, but the failing live endpoint prevents verifying persisted database state. NQA-020 is locally tested but live persistence verification is blocked by this response.
- Staging browser evidence is `benchmarks/qa-fix-live-verification-2026-12-03.json`; all interactions were model-free, no workflow saved, no answer submitted, no quota changes, no external messages.
- Next: push a docs-only verification checkpoint; inspect NQA-007 request evidence/root cause without remote DB writes; continue only safe reachable checks. Live GLM tests for NQA-008/014/015 wait for natural quota headroom; do not create accounts or change limits.


## Checkpoint — NQA-007 safe diagnostic preparation (2026-12-03)

- Added `.github/workflows/qa-space-do-errors-staging.yml`, available only through manual dispatch with an exact confirmation on `Mcbt5s-Backup-2`. It tails the staging Spaces Worker for 90 seconds, uses `CF_API_TOKEN` only in the job environment, and uploads only counts plus whitelisted error categories. Raw logs stay in ephemeral runner temp storage and are never printed/uploaded; no Cloudflare writes, production access, customer data, or secrets are included.
- Validation: PyYAML parse passes; synthetic `space_do_error` with a missing-table message classifies to `missing_table:space_archive_records`; a synthetic request ID, email and secret are absent from the output. `git diff --check` passes. The workflow has not been pushed or run yet.
- Pushed as `6cd6ae1f`; staging workflow `47063509376` deployed successfully (Workers, Pages and health probe). Diagnostic dispatch `47064653729` failed before the capture completed and uploaded no artifact. Its raw stderr was withheld as designed, but that hid the failure category. A fresh Settings visit with the existing QA account returned four `/data-ops` HTTP 500s. No controls or records were changed.
- Capture `47066415527` emitted only `worker_not_found`, zero matching SpaceDO events and no writes. Review found the script was named explicitly as the staging alias while `--env staging` was also supplied. The workflow now relies on the staging `wrangler.toml` target. It still needs another deploy/capture to reach the actual Spaces Worker.
- Added NQA-015 host-side protection: exact plan repeats are denied and at most two distinct plans can dispatch per assistant turn. The new regression covers duplicate, recovery and third-plan cases; Agents `batch04-kernel.test.ts` passes 19/19 and Agents typecheck passes. No live model call was made.
- **Next:** commit/push the Wrangler target correction and visible-label fixes; wait for staging deployment; redispatch the sanitized capture and trigger one read-only Settings visit during its capture. Inspect only the resulting sanitized output; keep NQA-007 open if no cause is captured.

## Checkpoint — NQA-015 repeated-plan guard (2026-12-03)

- Added per-assistant-turn tracking in `ScriptToolSurface`: exact repeat DAGs are rejected, and no more than two distinct goal plans may dispatch in a turn. Rejections return a specific zero-token result and do not reach the orchestration host.
- Added regression coverage for a repeated plan, one distinct recovery plan, and a third plan. `batch04-kernel.test.ts` passes 19/19. Agents `tsc --noEmit -p .` passes. No model call was made.
- **Status:** committed and pushed in `2703635b`; staging deploy `47065288911` and the first rerun `47066415527` completed. Live GLM verification remains blocked by the account's natural plan quota and spend ceiling.

## Checkpoint — NQA-019/NQA-021 visible-label repairs (2026-12-03)

- Added persistent associated labels and IDs across password login, signup, password recovery, email verification and WhatsApp login. Added a React-unique ID and visible label for the auto-approved-action editor; placeholders remain examples and no policy values are changed.
- Apps Shell TypeScript check passes. Staging deploy `47066965993` succeeded. Browser verification confirmed visible associated labels on all visible inputs at `/login`, `/signup`, `/forgot-password`, `/reset-password`, and `/verify-email`; each route returned 200 and no non-GET requests occurred. The dashboard `Auto-approved action` label was also visible and associated; the verification made no non-GET requests. No form or policy update was submitted.
- Settings again issued four `/data-ops` GETs, all 500, during corrected log capture `47068381281`. The target Worker and bounded 90-second window were correct, but the sanitizer found zero matching events. No writes or raw data were uploaded. The search filter is changed locally from `space_do_error` to `Error` to match the serialized `console.error` payload; this needs another deploy and capture.
- **Next:** commit/push the search-filter correction and docs; deploy to staging; repeat the bounded capture and one Settings GET. Keep NQA-007 open if the sanitized log stream still has no matching event.

## Checkpoint — NQA-007 diagnostic and archive empty-state fix (2026-12-03)

- Error-text filter correction `664ab69e` deployed successfully to staging in workflow `47069096000` (Workers, Pages and health probe).
- Read-only capture `47070591907` ran the full 90-second staging window. Sanitized summary: exit 124 (expected bounded timeout), zero matching `space_do_error` events, no raw messages/identifiers, no writes. During the window, a read-only Settings visit returned three `/data-ops` HTTP 500s. Root cause remains unknown; do not infer a migration/SQL cause.
- Local NQA-007 UI correction now shows a loading state and suppresses “No verified archives are available” when the list request fails; fetch errors have their own alert. This does not fix the backend 500.
- Focused `ArchiveKeyRotationPanel.test.tsx`: 3/3 pass. Shell TypeScript check passes. `git diff --check` remains to be run before the checkpoint.
- **Next:** continue model-free QA and other independently fixable defects; NQA-007 UI verification is complete, but the backend 500 remains open. Continue only bounded sanitized diagnostics if a safe way to capture the Durable Object exception is identified. Live GLM remains blocked absent natural quota headroom; do not create accounts or change limits.


## Checkpoint — NQA-007 archive loading state staging verification (2026-12-03)

- Fix and docs pushed in `25c33105`; staging deploy `47071324615` completed successfully.
- On `/settings`, four `/data-ops` requests again returned 500. The panel cleared its loading state, did not display “No verified archives are available,” and displayed a request error alert. Evidence: `benchmarks/archive-load-state-staging-2026-12-03.json`.
- One idempotent `POST /space-bot` occurred during page bootstrap; no archive, rotation, or policy action was submitted.
- This verifies only the UI false-empty fix; the server-side failure is still unresolved. Bounded log capture `47070591907` had zero matching events.
- **Next:** continue safe, model-free QA and independently fixable defects; keep NQA-007 backend root cause open unless useful sanitized diagnostics become available.


## Checkpoint — NQA-004 persisted run-status hydration (2026-12-03)

- Source now uses the last assistant message's persisted `metadata.run_id` to fetch the terminal run status when no active run exists; the Stats panel receives `lastRun` after reload. This is a read-only GET and does not alter answer history.
- Shell TypeScript check is pending. No live inference or new test data is needed; after deployment, open existing T02 and verify “Last run” no longer shows `—`.
- **Verification:** Shell typecheck passed; the full Shell suite passed (65 files, 210 tests). Source/docs pushed in `326243a2`; staging workflow `47073517942` completed successfully. Existing T02 reloaded from `/threads/03fd72c7-8fc3-402a-9d73-3d65d22e155d`; Stats showed `Last run: completed`, the answer remained visible, and there were no failed thread/session/run requests. No new inference or message was sent. Evidence: `benchmarks/persisted-last-run-staging-2026-12-03.json`.


## Checkpoint — NQA-004 staging verification (2026-12-03)

- Existing T02 thread reload after deploy `47073517942` showed `Last run: completed`; its answer remained visible. No failed thread/session/run requests and no new inference. One idempotent `/space-bot` bootstrap POST occurred; no message was sent. Evidence: `benchmarks/persisted-last-run-staging-2026-12-03.json`.
- Full Shell suite: 65 files / 210 tests passed. Shell TypeScript check passed.
- NQA-004 is fixed and staging-verified. **Next:** continue remaining safe/model-free QA and independently fixable findings.


## Checkpoint — quota meter scope and reservation copy (2026-12-03)

- The plan meter now identifies itself as shared and explains that usage is shared across members and Spaces on the organization account. It also says the displayed value reflects settled tokens while active run reservations may temporarily reduce quota available to a new run.
- This is a copy-only clarification; quota behavior, limits and accounting were not changed. NQA-001's choice between shared and per-end-user quota remains a product decision; NQA-002's historical T04 reservation contribution remains unverified.
- **Verification:** Shell suite passed 65 files / 210 tests and the Shell typecheck passed. Source/docs were pushed as `98407ebe`; staging deployment `47075566103` passed its health probe. Browser verification of the Stats-panel copy is pending because the selected Cloud workspace is offline and no authenticated browser session is available. No quota behavior or limits changed. **Next:** restore the workspace/browser connection and inspect the existing QA thread's Stats panel without making a model call.


## Checkpoint — P7.3.2 staging board acceptance (2026-12-04)

- `01318ed5` is deployed to staging by workflow `47371189566`; schema gate, Workers, Pages and the health probe pass. Exact scoped host/guest bot-chat paths return HTTP 200.
- The host created “QA board persistence check”; a later board read showed its title/details. The guest invitation was accepted at read-only; the guest bot saw the task and the read-only explanation, with only Refresh available. Evidence screenshots: `benchmarks/evidence/groups-board-host-2026-12-04.png` and `groups-board-guest-readonly-2026-12-04.png`. No LLM calls, agent runs, or external messages.
- Middleware tests 4/4, all Shell Vitest 72 files/225 tests, Shell typecheck and `git diff --check` pass. CI lint/typecheck pass; broad existing test, contract, package/worker, native Node and generated inventory failures remain.
- NQA-010 recurred: authenticated Space GETs intermittently returned generic HTTP 500 `internal_error` while `/bots` displayed “Loading bots…”, then later reads recovered. Request `153ce9e5-1609-499f-8af6-32bac2718f6f`; root cause unresolved pending authorized runtime logs.
- **Next:** implement P7.2.3 using trusted signed-mention dispatch and server-derived group authority; keep context unavailable to owner/customer workflows. Keep the usage-overuse attribution investigation queued; do not modify quotas or usage rows.
