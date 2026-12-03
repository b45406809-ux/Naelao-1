# Bug tracker

Updated 2026-12-03. QA findings and fix status are tracked below. The owner has now authorized narrow fixes and checkpoint commits; live deployment/verification remains subject to staging health and passing checks.

## NQA-001 — Product end-user accounts share tenant-level plan usage

- **Severity:** Medium; potential quota fairness/product-contract issue.
- **Status:** Confirmed by code inspection; live cross-account attribution not directly queried.
- **Expected:** A newly created customer/test account should have the quota scope promised by the product. If plan quotas are shared at product-tenant scope, the UI should explain this.
- **Actual:** Signup creates a `product_end_user` session carrying the owning product's tenant ID. The context usage endpoint queries billing by that tenant ID. Billing aggregates `usage_events` and reservations by `org_id`, not by product end-user ID. Thus product end-users under the same tenant share the plan meter/admission budget. A new email/password account does not create a new tenant quota.
- **Evidence:** Account created 2026-12-02 22:49:37Z. First successful run T01 used 11,550 input / 4 output tokens, yet the UI showed 925.5K / 1M daily usage. T02 used 11,572 / 39 and the UI showed 937.1K / 1M. Context endpoint later returned `daily_used=948667`, `daily_limit=1000000`. Code: `workers/spaces/src/product-end-user-routes.ts:275-295`; `workers/agents/src/index.ts:4719-4727`; `workers/billing/src/quota.ts:76-80, 300-319`; `workers/billing/src/index.ts:818-821`; reservation call `workers/agents/src/do/NaelaoAgentDO.ts:9091-9101`.
- **Root cause:** Usage is keyed by owning `org_id`/tenant. This is not evidence that another user's messages or private workspace data were exposed; only the shared aggregate allowance is visible/consumed.
- **Follow-up:** Confirm intended per-product vs per-user quota contract. Obtain sanitized read-only D1 aggregates for `usage_events`, held `llm_token_reservations`, and `decision_call_reservations` for the owning tenant; do not retrieve message content. Compare with all other product users only through aggregate counts. Decide whether quota should be tenant-wide, customer-account-wide, or separately provisioned.
- **Regression tests:** Two product end-users under one product; assert the intended allowance scope and meter display. Verify no transcript/content data is returned across accounts.

## NQA-002 — Visible usage meter omits held quota reservations

- **Severity:** Medium (confusing admission/remaining-quota UX).
- **Status:** Confirmed by code inspection and live refusal; exact held-reservation amounts unverified.
- **Expected:** The plan meter should communicate how much capacity a new run can actually reserve, or clearly distinguish settled usage from reserved usage.
- **Actual:** UI/API summary reports settled usage events. Quota admission also adds live held LLM reservations and decision-call reservations. T04 was denied at displayed 948.7K / 1M while the API reported 948,667; the trace says no inference was sent. A new request can be rejected if estimated input/output reservation plus existing holds exceeds a window even while the displayed settled-use bar is below 100%.
- **Root cause:** `workers/billing/src/quota.ts:76-80` includes held reservations in admission predicates; `getUsageSummary` reads usage events only (`:300-319`). T04 run `eeb2260a-8dd9-4a54-83b6-9aa8291e1004`, session `ee641289-963b-49be-90a5-5d72661faa25`, trace detail `plan_token_quota_reached ... no inference was sent`.
- **Follow-up:** Sanitized aggregate query for the three usage components, plus request estimate/reservation size. Determine whether the gap is valid headroom reserved by concurrent calls or a stale/stranded reservation. No quota bypass attempted.
- **Regression tests:** When settled usage + active holds exceed a window, the request is refused before provider inference; UI presents an actionable, accurate explanation. When holds settle/release, capacity returns.

## NQA-003 — Intermittent session creation returns generic 500

- **Severity:** Medium.
- **Status:** Intermittent / unconfirmed root cause.
- **Expected:** Opening a new chat should create its session and allow message submission, or return a clear retryable error.
- **Actual:** T03 thread creation succeeded, then POST `/sessions` returned 500; UI displayed “An unexpected error occurred” with reference `e9c87b1a-f52b-47e1-8bb4-a19522029f56`. No session/run ID was returned. A direct retry on the same thread returned 201 with session `20eb0e90-f23b-4791-b778-4f066c7d7aab`.
- **Evidence:** Thread `3dc4d781-8ee2-4095-b5f3-599fe65fd032`; `/dev/shm/naelao-qa-lab/t03.json` (private runtime evidence). No model inference was sent by T03.
- **Root cause:** Unknown. The deployed code includes logic to inject space/tenant/end-user scope into session creation, but the one failure cannot be attributed to that path without Worker logs.
- **Follow-up:** Correlate the reference ID with sanitized staging worker logs. Determine whether this was a transient Durable Object / D1 fault, deploy mismatch, or input-path issue. Add bounded retry only if safe/idempotent.
- **Regression tests:** Session-create failure is surfaced as retryable, and retries remain idempotent with no duplicate sessions.

## NQA-004 — Last-run status disappears after thread reload

- **Severity:** Low to Medium.
- **Status:** Observed; intended persistence contract unconfirmed.
- **Expected:** A user returning to a thread should be able to see the last run state if the Stats panel's “Last run” field is intended to be historical; failed runs should also retain their reason if product requirements expect that.
- **Actual:** During T04 the live UI displayed the quota refusal. After reload, the thread showed the prompt only, `Messages 1`, and `Last run —`; the failure detail was no longer visible. On T02, the answer persisted and the provider usage remained visible after reload, but the Stats panel also showed `Last run —` despite the successful run.
- **Evidence:** T04 run `eeb2260a-8dd9-4a54-83b6-9aa8291e1004`, session `ee641289-963b-49be-90a5-5d72661faa25`; T02 run `b305c590-afef-4356-9cca-cfa1d19b5d49`, session `1aeb0f02-a583-4a26-a6bb-0c272bf60891`; screenshot `benchmarks/evidence/t04-post-refresh.png`.
- **Root cause:** `Chat.tsx` stores `lastRun`, error, and quota wall in client-local React state; terminal polling clears the active run ID. Reload therefore restores messages but not the terminal run state. This is confirmed by frontend code review; persistence contract remains a product decision.
- **Follow-up:** Clarify whether “Last run” should survive reload. If yes, hydrate it from durable run history and retain a quota refusal card linked to the trace.
- **Regression tests:** Complete and fail a run, reload, and verify the agreed persistence behavior without starting a duplicate run.

## NQA-005 — Space activity analytics reports zero after successful assistant runs

- **Severity:** Medium (usage/observability dashboard is materially inaccurate).
- **Status:** Confirmed in staging; underlying write-path cause unconfirmed.
- **Expected:** The Space dashboard should count completed runs for the Space assistant/project and show activity matching the actual run history.
- **Actual:** `/spaces` showed `0 runs · 0 credits`; authenticated `GET /v1/spaces/{space}/agent-analytics?window=30d` returned HTTP 200 with `runs.total=0`, `completed=0`, `tokens_used=0`. The project thread list simultaneously returned four threads, including the two successful T01/T02 chats.
- **Evidence:** Space `5ba7f270-001e-4e73-9f8c-d67a6c50bcf4`; runs `0df291bb-9b92-4f0c-bf18-218f8cc746e8` and `b305c590-afef-4356-9cca-cfa1d19b5d49`; API capture `benchmarks/space-analytics-2026-12-02.json`; screenshot `benchmarks/evidence/spaces-list.png`.
- **Root cause:** Not yet established. `NaelaoAgentDO` invokes best-effort `logAgentActivity` for completed runs (`workers/agents/src/do/NaelaoAgentDO.ts:9652-9677`), which posts to Spaces' internal agent-activity route (`:11515-11570`). `SpaceDO.computeAgentAnalytics` aggregates `agent_activity_log` (`workers/spaces/src/do/SpaceDO.ts:12847-12878`). The gap may be in the logging request/acceptance path or product-end-user scope; logs are swallowed on writer failure, so inspect sanitized staging logs and the activity read endpoint before fixing.
- **Impact:** Owners/users may believe their agents have not run, and dashboards can underreport tokens and spend. This is separate from the tenant-shared plan usage issue.
- **Regression tests:** Run one successful Space assistant task and one failed task; assert analytics counts and token/cost aggregates update within a bounded delay, including for product-end-user runs.

## NQA-007 — Space archive and key-rotation data endpoint repeatedly returns 500

- **Severity:** Medium (archive inventory and key-rotation job visibility are unavailable).
- **Status:** Confirmed in staging; server-side root cause unknown. UI error eventually appears, but only after a long delay.
- **Expected:** Opening the archive/key-rotation panel should load the policy, storage forecast, archive/restore list and rotation jobs, or display a clear error promptly.
- **Actual:** Each visit to `/settings` issued repeated GET requests to `/v1/spaces/{space}/data-ops`; all returned HTTP 500 with generic `internal_error`. During an 8-second observation, four failures occurred. The panel initially showed “No verified archives are available” and no error; after 8 seconds it showed the generic request error. This empty-state display is misleading while the inventory request failed.
- **Evidence:** Space `5ba7f270-001e-4e73-9f8c-d67a6c50bcf4`; staging request IDs `bd806f48-de9d-4712-93db-741d5d4af8a3`, `35c70dd9-66ab-4906-85f8-f0f7c4349dcc`, `fd125b84-757e-443f-b5ba-eda2bb34b63b`, `b2179422-dd2c-45d9-98c5-9cf1ee7ad456`, `9a5ed0d2-bf40-4a44-a207-99aed6c3a790`, `c5e46a95-42ed-4389-97a5-9e2da6072ac3`, `768648e9-6ac9-4bff-9eff-ac876d424617`, `87395668-9941-42be-932d-4cb497db3485`, `f4179585-d0ab-42ea-affb-415ae7d86e0a`. Screenshot: `benchmarks/evidence/settings.png`; current response captures are private at `/dev/shm/naelao-qa-lab/settings-error.js` (not committed).
- **Root cause:** Unknown. The route checks owner/admin access, verifies the Space, then forwards to the SpaceDO. `SpaceDO.spaceDataOps` queries migration-73 retention tables, runs `PRAGMA page_count/page_size`, writes a storage measurement and lists archives/restores/rewrap jobs. Staging returns only a generic error, so sanitized Worker logs correlated with the request IDs are needed. Do not infer a missing migration until logs confirm it.
- **Additional observation:** This GET handler inserts a storage-measurement row and deletes measurements older than 365 days; it is not strictly read-only internally. The shell appears to issue the GET multiple times on a single visit, so repeated reads create repeated measurements when the handler succeeds. Confirm intended telemetry behavior and request deduplication in code review.
- **Proposed solution:** Correlate Worker logs with the IDs; identify the failing SQL/runtime operation; make page count handling robust to the deployed SQLite result shape; ensure migrations are applied to newly created SpaceDOs; separate an explicit telemetry write from a safe list/read endpoint if appropriate. Render loading/error state before any empty state, and retry only with a bounded policy.
- **Regression tests:** Fresh and migrated SpaceDOs return a valid empty archive inventory; storage page-count variants; endpoint errors render immediately and do not claim the archive list is empty; repeated GET request behavior is bounded and documented.

## NQA-008 — Hard plan-quota refusal enters a long automatic retry schedule

- **Severity:** Low to Medium (wasted user wait and repeated work; admission gate itself prevented inference).
- **Status:** Suspected behavior defect; reproduced for one live run, retry semantics and reservation release behavior need server evidence.
- **Expected:** A plan-window exhaustion should report the limit promptly and tell the user when capacity is expected to return. Brief retries may be reasonable for active reservations that are about to release, but day/week/month exhaustion should not silently consume about two minutes in retries.
- **Actual:** T04 trace classified the run as `plan_token_quota_reached ... no inference was sent`. The UI showed `Waiting for available capacity, then retrying automatically (attempt 4/4)…` before presenting the refusal. Source policy marks `quota_exhausted` as `clears_on_its_own: true`; Chat runs four backoffs `[5000, 15000, 30000, 60000]` ms. The browser harness took 121.3s because its terminal detector did not recognize the rendered error; this is harness time, not measured user response time. The trace timestamp places the quota `give_up` about 14.5s after the initial `/agent/run` request, before later retry/status interactions.
- **Evidence:** Session `ee641289-963b-49be-90a5-5d72661faa25`, run `eeb2260a-8dd9-4a54-83b6-9aa8291e1004`; private evidence `/dev/shm/naelao-qa-lab/t04.json`; UI text in `TEST_MATRIX.md`. Source review: `packages/events/src/failure-classification.ts` (`quota_exhausted`, plan-token pattern, clears-on-own) and `apps/shell/src/components/Chat.tsx` (`MAX_QUOTA_RETRY_ATTEMPTS`, `QUOTA_RETRY_DELAYS_MS`, `handleLiveFailure`).
- **Root cause:** The shared classification treats plan allowance exhaustion and transient provider limits as the same retryable class. T04's exact denial may also have been caused by active reservations, which could clear; the displayed error does not distinguish settled-window exhaustion from temporary held-capacity pressure. Correlate sanitized reservation/admission evidence before deciding whether all retries were wasteful.
- **Proposed solution:** Preserve the quota gate. Distinguish hard day/week/month usage exhaustion from short-lived reservation contention. Retry only the latter with a short bounded delay; for hard exhaustion, stop immediately and show the reset window. Correct the test harness to treat a rendered billing/quota wall plus failed terminal status as completion.
- **Regression tests:** Plan quota exhausted on day/week/month ends without long automatic retry; transient held-reservation contention retries at most the bounded short policy; no retry reaches the provider when quota admission denies inference; browser harness recognizes the terminal quota message and records user-visible latency separately from harness timeout.

## NQA-009 — Product shell project detail shows raw `Malformed JWT` errors in unsupported panels

- **Severity:** Medium (multiple visible controls/panels fail on a core project page).
- **Status:** Confirmed in two staging visits, including a single-route post-cooldown retest. Narrow router allowlist fix and regression cases are implemented locally; automated and live verification are blocked pending restored dependencies/toolchain and staging health.
- **Expected:** Project detail panels should either load with the signed-in product session or show a clear, intentional unsupported/permission state. Raw JWT parser errors should not be shown to users.
- **Actual:** On `/p/naelao/projects/24c5d0ce-eac3-4956-af43-ab098bbd2a87`, the page itself returned 200 and project details loaded, while product-session-authenticated calls to `/projects/{id}/usage`, `/projects/{id}/space-shared-channel-knowledge`, `/projects/{id}/learnings`, and `/projects/{id}/main-runtime-profile` returned 401 `{"error_code":"unauthorized","message":"Malformed JWT"}`. Other APIs on the same page succeeded. Visible page text displayed `Malformed JWT` under Managed Runtime State. No write action was taken.
- **Evidence:** Post-cooldown single-route navigation on 2026-12-03, 8-second settle; request IDs: `/projects/{id}/usage` `1cbe37d0-d112-4f23-b145-1151d8c0e5c0`, `/space-shared-channel-knowledge` `afa850dd-8d40-402e-9970-d2e0f741c8c7`, `/external-publications` `8d0cff4b-0738-4b19-8e8d-2c1c9c5db0a4`; another project detail subroute `/learnings` also returned 401 in the first retest (no response-body request reference captured). Capture: `/dev/shm/naelao-qa-lab/project-detail-retest.json`. Response body includes a request reference. Auth header is present as Bearer, but its token has one dot-separated segment (opaque product session, not a JWT); it remains within its stated expiry and other allowed product-session routes succeed.
- **Root cause:** `PRODUCT_END_USER_PATH_PATTERNS` admitted project summary paths but not these detail routes. Unmatched product sessions fell through to ordinary JWT verification, which rejects the opaque session as `Malformed JWT`. Source review confirmed downstream ACLs: project usage is Space admin-only; shared-channel knowledge is Space admin-only; learnings and knowledge-publication reads check current project membership; runtime-profile reads check project access and writes separately require approval authority.
- **Change:** Added exact patterns only for the observed project usage, main runtime profile, shared-channel knowledge/grants, learnings/read decisions, and external-publication list/source routes, plus positive and negative pattern tests in `workers/router/src/extension-product-paths.test.ts`. No catch-all project wildcard was added.
- **Verification:** `git diff --check` passes. Router Vitest cannot start because its wrapper points to missing `workers/router/node_modules/vitest/vitest.mjs`; disk is full and the QA instruction forbids installing dependencies. Staging is currently returning broad 500s/timeouts, so live re-verification is pending.
- **Regression tests:** Product sessions to every intended project-detail read resolve to claims and pass downstream ACL checks; excluded routes reject safely with a clear UI state; ordinary invalid JWTs remain rejected; page render sends no privileged writes.

## NQA-010 — Staging API entered broad 500/timeout state during live QA

- **Severity:** High for the staging QA environment; release impact cannot be assessed from staging failure alone.
- **Status:** Confirmed staging outage/degradation on 2026-12-03; root cause unknown.
- **Expected:** Authenticated read-only requests and health checks remain available while a chat run is completing, or return a bounded and actionable service-unavailable response.
- **Actual:** Reloading the T05 thread showed the saved final answer, but the browser recorded 61 HTTP 500 responses across 6 seconds from product-user profile, project/thread data, session messages, context usage, approval inbox, agent definitions, Space Bot ensure, and run trace. The browser then rendered previously saved chat content with `Last run —`. A subsequent single read-only messages GET after a 15-second cooldown still returned HTTP 500 `internal_error`. Anonymous router `/health` and `/health/dependencies` each timed out at 5 seconds. A separate `/new` visit recovered Space Bot ensure to 200, showing intermittent behavior rather than a consistent auth failure.
- **Evidence:** T05 run `8ec4d0aa-2069-4d4f-822f-bb8f2fbaf4dc`, session `6efda963-7ac2-4123-b887-e11a48a88699`, thread `cffd0a46-56df-4786-a8c5-0f42ecce6899`; UI error ref `8b0ca5c0-9029-4b7f-aabf-bfe04d198c75`; trace request ref `486bdfd4-bdd2-4aff-870c-9e11970bc8bd`; post-cooldown messages GET ref `a8e2fc50-ccf4-42f8-96de-96d2327acc46`; reload API sample IDs include `a63e76a3e8d7ba44-ORD` and `a63e76c3ed37ba44-ORD`. Sanitized captures are in `/dev/shm/naelao-qa-lab/t05.json` and `/dev/shm/naelao-qa-lab/t05-reload.png`. Health probes have no app request IDs because they timed out.
- **Root cause:** Not determined. Failures span router dependency paths and multiple worker-owned routes, so this cannot be attributed to T05 CSV logic. Staging service logs and dependency health are needed; do not infer an application-source defect solely from the outage.
- **Impact:** Live user actions may show generic failure while an operation completes or persists; thread history/status may be unavailable or stale. Further live tests could create duplicate operations if retried blindly.
- **Proposed solution:** Restore staging dependency health, correlate the listed request refs in sanitized Worker logs, and then resume with one read-only request before any new run. Keep idempotency guards when retrying, and reconcile persisted result/status before repeating a mutation.
- **Regression tests:** Inject one dependency 500/timeout; verify bounded retries, clear status, no duplicate run/file write, and correct rehydration of the saved answer. Health endpoints should respond within their documented bound and report aggregate dependency failure without timing out.

## NQA-011 — Polling outage can discard the local handle to a still-running durable run

- **Severity:** Medium (recovery and duplicate-work risk during a transient API outage).
- **Status:** Source behavior confirmed; staging correlation is suggestive only because the failure occurred during NQA-010's broad outage.
- **Expected:** A temporary network/5xx failure while reading a durable run must not make the UI imply that the run ended or discard its recovery identifier. The user should receive a calm status and be able to reattach without resubmitting work.
- **Actual:** `Chat.tsx`'s polling catch stopped the poll, cleared the stored active-run ID and displayed a generic error for all failures, including retry-exhausted network/5xx/429 errors. During T05 the run had persisted an edited file and UI/API polling then failed amid staging 500s; the saved final answer returned after reload, but automatic run status could not be verified.
- **Root cause:** Poll failure was treated as equivalent to terminal run failure. Durable active-run storage is cleared only when the normal terminal status path is reached, but the catch also cleared it on status-fetch errors.
- **Change:** Added `isTransientRunPollFailureStatus` and changed the polling catch to retain the active run ID and show a soft background-status notice for status 0, 408, 425, 429 and 5xx. Terminal/non-transient failures keep the existing error path.
- **Verification:** Added unit coverage for transient and non-transient status classification. `git diff --check` passes. Shell unit tests and staging reattach behavior remain unverified because dependencies are absent and staging APIs are unhealthy.
- **Regression tests:** Simulate an active run whose poll endpoint returns bounded 503s, then recovers; verify the active ID remains available, no duplicate run is submitted, the UI reports uncertain status, and the original run is reattached/finalized once. Confirm 401/403/404 follow the existing hard-error path.
