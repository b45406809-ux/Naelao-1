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
- **Evidence:** T04 run `eeb2260a-8dd9-4a54-83b6-9aa8291e1004`, session `ee641289-963b-49be-90a5-5d72661faa25`; T02 run `b305c590-afef-4356-9cca-cfa1d19b5d49`, session `1aeb0f02-a583-4a26-a6bb-0c272bf60891`; T07 run `11b762cb-7963-40f6-8196-02963f06a5a8`, session `a5983c53-6d72-4e5e-8589-6bf691d42849`, thread `9ecac7b5-ebeb-49cc-9e71-edba3e42441f` (answer/provider usage persisted; reloaded Stats showed `Last run —`); screenshot `benchmarks/evidence/t04-post-refresh.png`.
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
- **Additional reproduction:** A later read-only keyboard/form smoke on 2026-12-03 triggered two additional HTTP 500 responses from the same `/data-ops` endpoint during a 2.5-second Settings-page settle. No controls were changed.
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
- **Status:** Confirmed; exact project-detail auth routing fix is staged and verified in two deployments. The first fix (`7fb05c96`, deployed in `d22b361b`) cleared the original four 401s. The second fix (`93b446dc`, staging workflow `47009503622`) cleared seven additional 401s. Three global computer/provider endpoints remain JWT-only and are tracked separately as NQA-012. Official Router/Shell tests remain blocked because the local dependency shim is missing.
- **Expected:** Project detail panels should either load with the signed-in product session or show a clear, intentional unsupported/permission state. Raw JWT parser errors should not be shown to users.
- **Actual:** On `/p/naelao/projects/24c5d0ce-eac3-4956-af43-ab098bbd2a87`, the page itself returned 200 and project details loaded, while product-session-authenticated calls to `/projects/{id}/usage`, `/projects/{id}/space-shared-channel-knowledge`, `/projects/{id}/learnings`, and `/projects/{id}/main-runtime-profile` returned 401 `{"error_code":"unauthorized","message":"Malformed JWT"}`. Other APIs on the same page succeeded. Visible page text displayed `Malformed JWT` under Managed Runtime State. No write action was taken.
- **Evidence:** Post-cooldown single-route navigation on 2026-12-03, 8-second settle; request IDs: `/projects/{id}/usage` `1cbe37d0-d112-4f23-b145-1151d8c0e5c0`, `/space-shared-channel-knowledge` `afa850dd-8d40-402e-9970-d2e0f741c8c7`, `/external-publications` `8d0cff4b-0738-4b19-8e8d-2c1c9c5db0a4`; another project detail subroute `/learnings` also returned 401 in the first retest (no response-body request reference captured). Capture: `/dev/shm/naelao-qa-lab/project-detail-retest.json`. Response body includes a request reference. Auth header is present as Bearer, but its token has one dot-separated segment (opaque product session, not a JWT); it remains within its stated expiry and other allowed product-session routes succeed.
- **Root cause:** `PRODUCT_END_USER_PATH_PATTERNS` admitted project summary paths but not these detail routes. Unmatched product sessions fell through to ordinary JWT verification, which rejects the opaque session as `Malformed JWT`. Source review confirmed downstream ACLs: project usage is Space admin-only; shared-channel knowledge is Space admin-only; learnings and knowledge-publication reads check current project membership; runtime-profile reads check project access and writes separately require approval authority.
- **Change:** Added exact patterns for project usage, main runtime profile, shared-channel knowledge/grants, learnings/read decisions, external-publication list/source routes, owner/admin runtime panels, compute-admission reads, and website-crawl capability. Positive/negative tests reject private-state backup restore, modal-operation delete, compute-admission cancel and crawl preview. No catch-all project wildcard was added; `/connections`, `/providers`, `/computers`, crawl preview/start remain excluded.
- **Verification:** `git diff --check` passes. Node source smoke parsed all 122 allowlist patterns and verified 7 exact additions plus 10 exclusions. Router Vitest cannot start because its wrapper points to missing `workers/router/node_modules/vitest/vitest.mjs`; no install attempted. Staging workflow `47006989623` passed the first fix; workflow `47009503622` passed the second. Post-deploy Playwright navigation returned 200; all 11 intended project-detail routes returned 200; the T05 session messages GET returned 200. A second read-only diagnosis isolated the remaining visible parser message to the separate JWT-only Computer/Provider panel (NQA-012). This is a targeted browser verification, not complete project-page acceptance.
- **Regression tests:** Product sessions to every intended project-detail read resolve to claims and pass downstream ACL checks; excluded routes reject safely with a clear UI state; ordinary invalid JWTs remain rejected; page render sends no privileged writes.

## NQA-010 — Staging API entered broad 500/timeout state during live QA

- **Severity:** High for the staging QA environment; release impact cannot be assessed from staging failure alone.
- **Status:** Intermittent staging degradation confirmed on 2026-12-03; root cause unknown. A later isolated retry recovered.
- **Expected:** Authenticated read-only requests and health checks remain available while a chat run is completing, or return a bounded and actionable service-unavailable response.
- **Actual:** Reloading the T05 thread showed the saved final answer, but the browser recorded 61 HTTP 500 responses across 6 seconds from product-user profile, project/thread data, session messages, context usage, approval inbox, agent definitions, Space Bot ensure, and run trace. The browser then rendered previously saved chat content with `Last run —`. A subsequent single read-only messages GET after a 15-second cooldown still returned HTTP 500 `internal_error`. Anonymous router `/health` and `/health/dependencies` each timed out at 5 seconds. A separate `/new` visit recovered Space Bot ensure to 200, showing intermittent behavior rather than a consistent auth failure. Later, reopening the T08 thread briefly produced 21 HTTP 500 responses across product-user, project, session-messages, model-catalog and context-usage reads; a subsequent reload produced no 5xx, and health plus a direct read-only session messages GET returned 200. On 2026-12-03, a `/plugins` navigation redirected to `/extensions`; its document returned 200, but repeated read-only `threads`, `shared-extension-apps` and `shared-extension-update-receipts` GETs returned 500 and the page remained stuck loading. After a 12-second cooldown, an isolated `/extensions` retry rendered all extension cards and the import form, with no failed requests. A separate session-detail visit rendered the saved T07 answer but had 15 `internal_error` 500s across thread, active/interrupted run, agent-definition, connector-status, pull-request-card and trace reads. The page displayed `Last run —`; route details and sanitized refs are in the session-detail artifact below. Current usage read also agrees between UI (935.5K/1M) and API (935,520). Treat these as intermittent staging degradation, not as evidence of durable data loss or cross-account leakage.
- **Evidence:** T05 run `8ec4d0aa-2069-4d4f-822f-bb8f2fbaf4dc`, session `6efda963-7ac2-4123-b887-e11a48a88699`, thread `cffd0a46-56df-4786-a8c5-0f42ecce6899`; UI error ref `8b0ca5c0-9029-4b7f-aabf-bfe04d198c75`; trace request ref `486bdfd4-bdd2-4aff-870c-9e11970bc8bd`; post-cooldown messages GET ref `a8e2fc50-ccf4-42f8-96de-96d2327acc46`; reload API sample IDs include `a63e76a3e8d7ba44-ORD` and `a63e76c3ed37ba44-ORD`. Sanitized captures: `benchmarks/extensions-transient-readout-2026-12-03.json`, `benchmarks/session-detail-transient-errors-2026-12-03.json`; usage comparison is `/dev/shm/naelao-qa-lab/t09-usage-reload.json`. Health probes have no app request IDs because they timed out.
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


## NQA-012 — Product project page exposes a JWT-only computer/provider panel

- **Severity:** Medium (misleading auth error and unusable provider controls in a customer-facing workspace).
- **Status:** Confirmed and fixed in `fcddd67d`; staging workflow `47011828612` succeeded and the UI guard is verified live. The underlying global APIs remain intentionally inaccessible to Product sessions.
- **Expected:** A product end-user should either have a supported, correctly scoped computer/provider API or receive a clear unavailable state. The page must not display raw auth parser errors or interactive controls that cannot work.
- **Actual:** Project detail mounts `ProjectComputersPanel`, whose `GET /v1/computers`, `/v1/providers`, and `/v1/connections` calls use an opaque product session against global routes that are JWT-only. Each returns 401 `Malformed JWT`; UI text shows `Malformed JWT` next to the computer configuration controls.
- **Evidence:** Staging run after workflow `47009503622`, 8-second post-load settle. Request refs: computers `bd1b7594-af61-4d64-a5cb-778776b24f93`, connections `8e3f6230-465a-4bfe-9d05-d4391273d31e`, providers `2971d988-5518-43ed-8564-c262fd980cf5`. Sanitized response/error context: `/dev/shm/naelao-qa-lab/detail-fix-diagnose.json`; screenshot and route statuses: `/dev/shm/naelao-qa-lab/detail-fix-verify.json` and `.png`.
- **Root cause:** Router product-session admission is deliberately scoped to explicit path patterns containing a Space/Product identity. These platform-global routes have no such scoped identity; permitting them broadly would cross the auth boundary. The Sandbox worker scopes rows by tenant and caller, but connection management's role checks intentionally exclude `product_end_user`; a supported customer-session API needs an explicit project/Space authority contract.
- **Change:** Added a narrow client-side guard for the exact `401 unauthorized / Malformed JWT` response. It clears any in-memory provider-key form values, removes unusable controls and shows “Computer and provider management is not available from this customer workspace yet.” Other failures remain visible through existing behavior. Added unit tests for exact classification and non-matching errors.
- **Verification:** Source review confirms `/computers` supports product role on create with membership checks, while connection create/verify/usage and other operations have separate role restrictions. The deploy workflow passed its build and health probe. Live Playwright confirmed the three global APIs still return 401, the panel shows the intentional unavailable message, raw JWT text is absent, and no password fields remain. Evidence: `/dev/shm/naelao-qa-lab/product-computer-unavailable.json`; committed sanitized panel screenshot: `benchmarks/evidence/product-computer-unavailable.png`. Unit execution remains blocked by absent local Vitest dependencies.
- **Proposed longer-term solution:** If customer-facing computer/provider management is intended, add Space/Project-scoped endpoints with explicit current membership/admin checks and row-level resource scope; do not add global paths to the product-session allowlist.
- **Regression tests:** Product session to global routes remains rejected; project page shows no raw JWT text or enabled global controls and does not retain entered key values after the authorization denial. Platform JWT owner flows continue to render and function.


## NQA-013 — Knowledge controls fail closed for the Space Bot Project identity

- **Severity:** Medium (knowledge publication/source panels are unavailable on the Project detail page).
- **Status:** Confirmed user-visible 404 response; root cause is likely an unsynchronized Knowledge `project_access` ACL, but no read-only D1 evidence was available to confirm the exact row state.
- **Expected:** An authorized Space/Project owner should see Knowledge controls for a Project they can open, or an intentional “not enabled for this Project” empty state.
- **Actual:** On the same Project detail page, `GET /kb/projects/:projectId/external-publications`, `GET /kb/documents?project_id=...`, and website-crawl `/capability` return 404 `Project not found`. The page reports “Couldn’t load published collections. Check project access and try again.” Other Project panels load.
- **Evidence:** Playwright after `fcddd67d` staging deployment; request refs `9b4d7398-c294-4c11-b0de-b2d91b9cd6ad` (publications) and `392d327b-ae9e-4192-885f-c325d72be4cc` (crawl capability); the documents request ref `4d359cd9-eac3-4e38-82dc-e17c6013debb`. Sanitized response evidence: `/dev/shm/naelao-qa-lab/detail-fix-diagnose.json`.
- **Root cause evidence:** Knowledge `requireProjectAccess` queries the exact `(tenant_id, space_id, project_id, user_id)` row from `project_access` and returns the same 404 for a missing row or DB error. Repo search found no application writer for `project_access`; an existing research checkpoint (`docs/research/template-business-roles-and-member-onboarding-progress.md`, TBR07) records the gap between SpaceDO project roles and Knowledge D1 ACLs. The live result is consistent with that gap, but does not establish which failure branch occurred.
- **Proposed solution:** First decide whether Space/Project owners should receive Knowledge access automatically or whether a separate Knowledge-specific grant is required. Then add a reviewed, auditable synchronization/authorization contract and tests for owner, member, viewer and revoked access. Do not write or backfill staging ACL rows during QA.
- **Regression tests:** A Project page owner can load the intended scoped Knowledge panel; users with no Knowledge grant stay isolated and receive a deliberate permission state; revoked grants immediately fail closed; database failure remains distinguishable from missing Project access in internal telemetry without exposing private scope data.


## NQA-014 — Node test cannot resolve a sibling workspace module in the isolated runtime

- **Severity:** Medium.
- **Status:** Confirmed on staging; a local replay of the same files passes.
- **Expected:** Running `node clamp.test.js` from the project workspace resolves `require('./clamp.js')` and executes the test, or returns one clear unsupported-runtime error.
- **Actual:** T09 created valid files, but test execution failed with `Cannot find module '/workspace/clamp.js'` and a workspace sync error. A private local replay of the exact files passed all 10 assertions.
- **Evidence:** Run `f8fbf32a-5606-41b4-ba6a-24f85f96ec57`, session `c231d3c8-1200-4a1c-975a-6fec04dc42cb`, thread `8ab30e1d-9168-4d9a-9f4a-ff8f64b7ec36`; private trace/file capture `/dev/shm/naelao-qa-lab/t09-post.json`. Both workspace file GETs returned 200.
- **Root cause:** `workers/agents/src/script-engine/shell-extras/runtime-commands.ts` shows the JavaScript isolate's require shim serves only built-ins; the Node path lacks sibling-module gathering like `gatherPythonSupport`. The fallback/container could not resolve the virtual workspace dependency.
- **Proposed solution:** Resolve relative CommonJS imports against the virtual workspace and recursively include dependencies in the isolate map, or route the script plus dependencies to a supported container. Keep arbitrary host filesystem access blocked.
- **Regression tests:** Two-file CommonJS import succeeds in isolate and fallback; missing-module errors are actionable and do not cause repeated dispatch.
- **Status of fixes:** No code change made.

## NQA-015 — Planner repeats work after a failed coding worker until budget exhaustion

- **Severity:** Medium.
- **Status:** Confirmed in T09; ownership between planner prompt and platform retry policy remains unclear.
- **Expected:** On a terminal worker failure, retrieve its receipt, attempt at most one bounded recovery, and return a clear status before spending the remaining goal budget.
- **Actual:** The coder failed; planner re-read/re-listed files, delegated again, and continued for eight steps. The run ended with `goal_dag_incomplete` / almost-out-of-budget without a successful test execution. It took 196.6 seconds to return a final answer; the harness's 123.9-second limit expired while the run was still active.
- **Evidence:** Run `f8fbf32a-5606-41b4-ba6a-24f85f96ec57`, session `c231d3c8-1200-4a1c-975a-6fec04dc42cb`; trace and messages are in the private T09 capture.
- **Root cause:** Trace proves repeated attempts but not whether prompt, Delegate result contract, retry policy or remaining-token accounting owns the behavior.
- **Proposed solution:** Propagate terminal worker-failure receipts, cap retries per task, preserve written artifacts, and stop on repeated failures with the same root error.
- **Regression tests:** Inject workspace sync failure; assert one recovery maximum, no duplicate worker dispatch, bounded run time, and honest final failure.
- **Status of fixes:** No code change made.


## NQA-016 — Workflow editor silently disables actions for invalid JSON

- **Severity:** Low to Medium (blocks correcting a draft without explaining the problem).
- **Status:** Confirmed in staging through a local draft interaction; no workflow was saved or executed.
- **Expected:** Invalid JSON in the Arguments field should show a concise inline validation message and associate it with the field; Save and Offline mock may remain disabled until corrected.
- **Actual:** Entering `{bad json` removes the plan preview and disables both `Run offline mock` and `Validate and save draft`. The only `[role=alert]` is empty and no invalid-JSON message is rendered, so a user cannot tell why both actions are unavailable. The test did not click either disabled action.
- **Evidence:** Read-only workflow editor UI, 2026-12-03; no model session or run ID applies. Sanitized DOM evidence: `/dev/shm/naelao-qa-lab/offline-invalid-json.json`; screenshot `benchmarks/evidence/workflow-invalid-json.png`. Only the page's idempotent `POST /space-bot` ensure request occurred; there was no save/execute request.
- **Root cause:** `WorkflowPlanComposer.tsx` computes `preview` by calling `build()` and catching errors as `null`, silently discarding the thrown validation message. The buttons are disabled with `!preview`, while `error` is only set inside action handlers that the invalid preview prevents users from invoking.
- **Proposed solution:** Return a discriminated preview result containing either the compiled preview or a validation message; render the message next to the offending step/field with `role=alert` and `aria-describedby`. Keep both actions disabled until valid, but explain why. Avoid setting React state during render.
- **Regression tests:** Enter malformed step args and malformed mock output; assert precise field-level message, disabled buttons, no save/run network request. Correct the JSON and verify preview/actions recover; offline mock continues to use local simulation only.
- **Status of fixes:** No code change made.

## NQA-017 — Approvals page renders AskUser as a generic approval

- **Severity:** Medium (the user is shown decision controls that do not collect the requested information).
- **Status:** Confirmed in staging; no approval decision made.
- **Expected:** A pending AskUser questionnaire should show answer fields/options and a Continue action, or link directly to the conversation where the user can answer. Generic approval actions should be reserved for gated actions that can actually be approved or declined.
- **Actual:** `/p/naelao/approvals` showed the pending item as `AskUser`, displayed its questions/options as serialized text, and offered `Approve`, `Always approve`, and `Decline`; it displayed no answer input or link to the originating thread. No action was clicked.
- **Evidence:** T03 run `04ab33f3-ffe9-4870-9fc9-cd3cbd6f4d3d`, session `5adbe563-0d69-42b9-ad9c-7136b459e9c3`, thread `4d580c67-967d-4211-b52f-db098bbd2a87`; read-only Playwright capture `/dev/shm/naelao-qa-lab/approvals-readonly.json`; sanitized combined evidence `benchmarks/askuser-approval-thread-navigation-2026-12-03.json`.
- **Root cause:** Source review shows `listAllApprovals` returns all pending records without filtering by kind, and `approvals/page.tsx` renders every item with generic approve/always-approve/decline controls. The chat already has a distinct `InlineQuestionCard` and `answerQuestion` endpoint, but the global page does not use them.
- **Impact:** A person looking in the centralized Approvals page cannot answer the clarification there; the generic controls can misleadingly suggest the question itself should be approved.
- **Proposed solution:** Render question-kind entries with the shared question-answer component, including options and a Continue action, or link to the owning thread. Keep always-approve restricted to eligible tool approvals. Add a contract test that question records never render generic approval controls.
- **Regression tests:** Seed one pending question and one gated tool approval; assert the question renders answer input/options and Continue, while only the tool approval exposes Approve/Always approve/Decline. Confirm no decision is written before the user selects Continue.
- **Status of fixes:** No code change made.

## NQA-018 — Thread list links lead to a 404 detail page for the pending AskUser thread

- **Severity:** Medium (blocks return navigation to a saved conversation and compounds the unanswered-question issue).
- **Status:** Confirmed in staging for the T03 thread; backend reason is unknown.
- **Expected:** A thread returned in the Space thread list should open from its generated link and display the saved transcript and any pending question form.
- **Actual:** T03's thread appeared in `/threads`; opening `/p/naelao/threads/:threadId` called `GET /v1/spaces/:spaceId/threads/:threadId`, returned 404, and displayed “Couldn't load this thread. Try again from Sessions.” The project-scoped thread URL called the same GET and also returned 404 with “Try again from the project.” Neither page displayed an answer input. No approval/question action or model request was made.
- **Evidence:** Run `04ab33f3-ffe9-4870-9fc9-cd3cbd6f4d3d`, session `5adbe563-0d69-42b9-ad9c-7136b459e9c3`, thread `4d580c67-967d-4211-b52f-db098bbd2a87`; sanitized route captures `benchmarks/askuser-approval-thread-navigation-2026-12-03.json` and private `/dev/shm/naelao-qa-lab/t03-project-thread-readonly.json`.
- **Root cause:** Unconfirmed. Source review shows `/threads` links use each list row's ID, while both detail pages call the same `getThread` endpoint. The endpoint returns 404 for absent rows and for rows hidden by its visibility checks. The list/detail discrepancy needs sanitized SpaceDO evidence before assigning a precise cause.
- **Impact:** Users may be unable to reopen a listed conversation or answer the pending AskUser request through chat.
- **Proposed solution:** Reconcile list/read authorization and persistence for the exact thread ID, then ensure links route to the canonical project/session detail. Preserve 404 for genuinely unauthorized private threads.
- **Regression tests:** Create a thread with a linked session and pending question; assert list, direct thread URL and project/session route return the same thread for an authorized user, render the transcript/question card, and reject unauthorized reads without leaking metadata.
- **Status of fixes:** No code change made.
