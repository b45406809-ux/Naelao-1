# Naelao live UI and agent review

**Date:** 2026-12-01  
**Code baseline:** `Mcbt5s-Backup-2` at `f2c08406`  
**Scope:** A first-user pass through `app.naelao.com`, followed by read-only source tracing of the chat/agent paths. This is a defect note, not a release-readiness claim. No code was changed and no tests were run for this review.

## Executive summary

The test account could sign up, create a Space, open a Project Bot thread, select GLM 5.3 Flash, and submit a simple workspace-file request. The run was accepted by the API but did not produce a visible assistant reply. Follow-up API reads showed the run as `running`, while the active-run endpoint said no run was active and cancellation returned 404. Source tracing found two concrete chat reliability gaps that can explain silent/stuck experiences: an SSE disconnect after partial text makes the UI look idle without polling, and the ordinary chat Stop path only cancels a run already registered in the Agent DO, not a durable task still waiting to enter it.

## Findings

### R1 — Agent request did not yield a reply in the first-user run

- **Evidence:** The user message POST succeeded; run creation returned 202; the SSE endpoint returned 200. The UI showed “Thinking…” and, after reload, only the user message was visible.
- **API evidence:** The run-status endpoint returned `status: running`; `/agent/active-run` returned `active: false`; the cancel endpoint returned 404 `Run not found`.
- **Impact:** A user can submit a normal task and receive no answer or useful failure state. We could not establish whether the underlying task later completed; the available run and UI evidence did not show a final answer.
- **Status:** Confirmed live observation; root cause not established. Investigate the task workflow and its run/session identity and persistence first.

### R2 — SSE disconnect after partial output drops the answer from the UI

- **Evidence:** In `apps/shell/src/components/Chat.tsx:1176-1184`, `es.onerror` falls back to polling only when `accumulated` is empty. If any partial answer has arrived, it clears `streamingContent` and sets `isLoading` false, without polling, reconnecting, or showing the background-work notice. It also does not clear the active run ID in this branch.
- **Related server behavior:** `workers/agents/src/index.ts:4185` bounds a stream poll to two minutes. A stream that closes at that bound can reach the same client error handler.
- **Impact:** The response disappears and the composer becomes available while the server run may still be active. The user may resend and create duplicate work.
- **Status:** Confirmed source-path defect; not separately forced in production during the first-user run.

### R3 — Chat Stop cannot reliably cancel queued durable runs

- **Evidence:** Chat calls `POST .../agent/runs/:runId/cancel` (`apps/shell/src/components/Chat.tsx:1471-1484`). The route delegates to `cancelRunInAgentDO` (`workers/agents/src/index.ts:4019-4028`), which tries the session Agent DO and voice-control fallback. Script cancellation succeeds only after `requestCancel` finds a `run_state` row or live entry (`workers/agents/src/do/NaelaoAgentDO.ts:7745-7758`).
- **Why this matters:** Ordinary chat dispatch is durable by default: `/agent/run` first creates a TaskDO task and Workflow, returning 202 (`workers/agents/src/index.ts:2567-2667`). During the interval before the workflow calls `handleScriptRun` and opens its `run_state` row, the chat cancel route has nothing to cancel and can return 404. The separate Project task-stop route (`workers/agents/src/index.ts:4600-4653`) checks TaskDO state and writes a control receipt, but the ordinary Chat UI does not call it.
- **Live match:** The first-user run’s cancel request returned 404 while its task status was still reported as running.
- **Impact:** Stop can fail exactly when the user most needs it: a run that is queued or between durable dispatch and Agent DO registration.
- **Status:** Confirmed route design gap and matching live symptom. The exact workflow timing for that run remains unknown.

### R4 — The run-status and active-run APIs can disagree, and a crashed run can look active forever

- **Evidence:** Durable chat tasks are created in TaskDO/Workflow before `handleScriptRun` creates an Agent DO `run_state` row (`workers/agents/src/index.ts:2567-2667`; `workers/agents/src/do/NaelaoAgentDO.ts:7611-7628`). `/active-run` queries only that Agent DO state (`workers/agents/src/index.ts:3997-4013`; `workers/agents/src/do/NaelaoAgentDO.ts:2505-2517`), while `GET /runs/:id` can fall back to TaskDO (`workers/agents/src/index.ts:3879-3910`). This creates a queue/dispatch window where task status says running but active-run says false, matching the live observation.
- **Second half of the mismatch:** If the Agent DO has a durable `run_state` row but stops updating it, `findActiveRunForSession` suppresses it after five minutes (`workers/agents/src/do/NaelaoAgentDO.ts:7689-7707`). Yet `handleGetRun` returns `status: "running"` for any nonterminal durable row without checking freshness (`:15111-15123`). The run endpoint then returns that 200 response and does not fall through to TaskDO, so a crashed/stuck run can appear permanently running while the recovery endpoint says inactive.
- **Impact:** A user may lose cross-device reattachment during dispatch; a stale run may show contradictory status indefinitely and never surface the TaskDO's terminal result.
- **Status:** Confirmed source-level inconsistency plus matching live observation for the queue-window symptom. Crash recovery still needs a deterministic reproduction.

### R5 — Polling fallback can mistake continuing tool work for a stalled run

- **Evidence:** In the polling fallback, the UI defines progress as only `live_steps.length` plus answer length (`apps/shell/src/components/Chat.tsx:997-1010`). The server caps the live step list at 60 entries and shifts older steps when full (`workers/agents/src/do/NaelaoAgentDO.ts:7546, 7588-7590`). After the list reaches 60, later tool-step changes do not change that signature; with no partial answer, the 120-second stall timer is not extended.
- **Impact:** After an SSE failure that falls back to polling, a legitimate long tool-heavy run can be labeled stalled/background even while new steps are arriving.
- **Status:** Confirmed source-level defect for the polling fallback; not separately forced in the production UI.

### R6 — Long-running agent calls can age out of active-run detection

- **Evidence:** `findActiveRunForSession` stops returning a nonterminal `run_state` row after five minutes without `updated_at` changes (`workers/agents/src/do/NaelaoAgentDO.ts:7689-7707`). A run opens its durable row before the main work (`:7611-7628`), but freshness is refreshed by progress persistence, not an independent heartbeat (`:7629-7667`).
- **Impact:** A slow provider/tool call that produces no progress for over five minutes can be reported as inactive even if execution is still alive. This can break reload recovery and scheduled-run overlap protection.
- **Status:** Plausible timeout/race defect; needs a blocked-provider reproduction to establish whether the current loop emits heartbeats during long waits.

### R7 — Project page showed intermittent raw auth errors

- **Evidence:** During the live pass, project requests intermittently showed `Malformed JWT`/401; later some project content loaded. The Project page’s main refresh catches errors and shows a generic “Couldn’t load project” toast (`apps/shell/src/app/p/[slug]/(shell)/projects/[projectId]/page.tsx:277-314`), while several secondary panels convert failures into generic “couldn’t load” messages.
- **Impact:** This can look like a broken Project even if the auth/session is transiently stale; the user gets little guidance to re-authenticate. This may be an auth race or environment issue rather than a persistent product bug.
- **Status:** Confirmed live symptom; cause and reproducibility unknown. Do not expose raw JWT parser errors to users.

### R8 — Usage counters looked inconsistent during the test

- **Evidence:** The usage sidebar showed `Today 0/20M`, `This week 39.7K/70M`, and `This month 0/200M`, while provider usage was unavailable. The attempted agent run’s attributable token/cost total was not established.
- **Impact:** Users cannot tell whether a failed/unfinished run consumed credits or understand why weekly usage is nonzero while the daily and monthly totals are zero.
- **Status:** Live observation only. Check timezone/window boundaries, distinct usage sources, and refresh timing before calling this a data bug.

### R9 — Model picker and model disclosure did not line up cleanly

- **Evidence:** GLM 5.3 Flash was selectable and the request used `openrouter/z-ai/glm-5.3-flash`; the separate model disclosure/benchmark list showed related GLM variants (including FlashX Legal) but did not clearly identify plain Flash. The full public model catalog and the curated plan list are different sources by design, so this may be disclosure placement rather than a missing model.
- **Impact:** A user may not know the exact model, provider, billing behavior, or benchmark evidence attached to the selected option.
- **Status:** Needs UI comparison against the live catalog payload; not yet a confirmed catalog defect.

### R10 — Assistant transcript persistence failures are silently ignored

- **Evidence:** The normal script-run path awaits `writeAgentAnswerToSession` after generating the answer (`workers/agents/src/do/NaelaoAgentDO.ts:9460-9474`). The helper awaits a Spaces Worker `fetch`, but never checks `response.ok` and catches all thrown errors without logging or returning an outcome (`:14819-14848`). An HTTP 401/500 therefore looks like a successful write to the caller.
- **Recovery gap:** The completed result remains in TaskDO, but the chat transcript loader reads session messages (`apps/shell/src/lib/api.ts:878-885`) and does not recover a missing assistant message from the task result. A completed answer whose transcript write failed can disappear after reload.
- **Impact:** The UI can show a successful answer for the current tab, while later reloads show only the user's prompt. The failure is hard to diagnose because it does not fail the task or emit an observable persistence error.
- **Status:** Confirmed source-level failure-handling gap. Whether a non-2xx write occurred in the live test is unknown.

### R11 — Ambiguous run-start failures can leave an orphan prompt and duplicate work on retry

- **Evidence:** `sendMessage` persists the user message first with an idempotency key, then starts the run in a separate POST (`apps/shell/src/lib/api.ts:952-1000`). The run-start request has a 120-second timeout and zero automatic retries because its comment recognizes the server may still be running after a timeout, but it supplies no client idempotency key to the run endpoint. In `Chat.tsx`, any thrown start error removes only the optimistic UI message (`:1431-1443`); it cannot undo the already-persisted server message or discover whether the run was accepted.
- **Impact:** If the response is lost or the client times out after the server created the durable task, the user sees a send failure. Retrying manually creates another user-message row and another independent task, potentially repeating tools or external effects. If the request never reached the server, the first persisted prompt remains in history without an associated run.
- **Status:** Confirmed ambiguous-dispatch design gap; not reproduced in the earlier test, where run creation returned 202.

### R12 — Project-bound agent runs are monitored and cancelled through the wrong Agent DO

- **Evidence:** In Project chat, `refreshAgentBindings` automatically selects the Project default agent or first allowed agent (`apps/shell/src/components/Chat.tsx:538-552`), and `send()` sends it as `agent_definition_id` (`:1414-1418`). The run route then selects a composite Agent DO key when that field is present (`workers/agents/src/index.ts:2565`) and passes the key to the Workflow (`:2622-2626`); the Workflow correctly dispatches to that key (`workers/agents/src/workflows/AgentTaskWorkflow.ts:203-206`).
- **Mismatch:** Status polling (`workers/agents/src/index.ts:3879-3895`), active-run lookup (`:3997-4013`), and chat cancellation (`:4019-4028`) reconstruct the Agent DO using only `sessionId`. For a project-bound agent this is a different object. Status polling falls through to TaskDO, whose response contains terminal results but no live steps or partial answer.
- **Impact:** When a Project has a default/selected agent, the model may stream tokens internally, but the UI receives no partial text and waits for TaskDO completion before showing the answer. The same key mismatch explains `active: false` and cancel 404 for that path. This is a strong candidate for the “waits for the full message” behavior and may explain the earlier status/cancel symptoms.
- **Status:** Confirmed source-level routing mismatch. We no longer have the live test session to verify whether its Project sent `agent_definition_id`; if it did, this is the direct cause.

## Timing and visible streaming assessment

The code does not intentionally buffer all interactive model output. Interactive runs supply an `onDelta` callback; the reasoner requests a streaming provider response and parses partial answer/tool fields (`workers/agents/src/script-engine/reasoner.ts:1154-1159, 1320-1343`); the Agent DO records `answer_preview`; the SSE endpoint emits deltas; and the chat renders each delta as it arrives. The Project Agent DO mismatch in R12 breaks the observation/forwarding leg, so the user sees the final TaskDO result only.

No wall-clock durations were captured in the earlier live pass, so this review cannot state whether startup took 2 seconds or 20. The next measurement should timestamp: send click, user-message POST completion, run-start 202, stream-ticket completion, first SSE status, first activity event, first answer delta, and terminal result. Backend spans should separately record workflow queue delay, first Agent DO dispatch, first provider response byte, first user-visible model delta, tool/action duration, and final persistence. Compare one Space Assistant run with one Project run using a selected Project agent; this will verify both the R12 mismatch and any remaining genuine model/provider latency.

## Other first-user observations

- Signup succeeded without mandatory email verification, Space creation worked, and the UI displayed a “Verify your email” banner. Given the current product rule that verification is not required for this flow, this is not recorded as a defect.
- The bot UI labeled the selected model as `GLM 5.3 Flash · Low`; context usage confirmed the internal identifier `openrouter/z-ai/glm-5.3-flash`.
- The prompt was limited to creating `naelao-ui-smoke.txt` and reading it back. No real customer data, external messages, or external services were involved.
- Two synthetic `@example.com` accounts and one test Space were created during the earlier pass. Their credentials were not retained. They remain in the live service unless an authorized cleanup is performed; do not attempt to log in or delete them based on this note.
- The source has a curated plan model catalog and a separate public catalog. The research snapshot at `docs/research/openrouter-model-catalog-2026-11.md` is dated and explicitly flags some facts as unverified; it should not be treated as current proof of runtime model availability.

## Grok Bot comparison context from the earlier review

This is product context, not a controlled benchmark. Grok Bot's official product and onboarding pages present a cloud computer with browser, desktop, filesystem, terminal, and apps, and emphasize delegating a goal rather than configuring a harness. The official guide also describes shared computer credentials across a user's bots, which is a security/product tradeoff Naelao should assess carefully rather than copy by default:

- [Grok Bot product](https://grok.com/product/bot)
- [Grok Bot 101](https://grok.com/guides/bot/grok-bot-101)

The earlier scan of user posts found both positive reports about simple prompts automating small web tasks and negative reports about instruction drift, hangs, and support delays. These are individual anecdotes, not representative reliability data:

- [Positive: “Grok Bot is on another level”](https://www.reddit.com/r/GrokBot/comments/1xhf5jr/grok_bot_is_on_another_level/)
- [Negative: reports of missed instructions](https://www.reddit.com/r/GrokBot/comments/1y5y5rz/is_grokbot_getting_dumber_or_is_it_just_me/)
- [Negative: computer reliability complaint](https://www.reddit.com/r/GrokBot/comments/1xj0f50/grok_bots_computer_has_been_broken_for_days_and/)

The defensible comparison from this pass is about first-run experience: Grok Bot markets goal-first execution on its own computer; Naelao's tested Project Bot accepted a goal but did not return a visible answer in this run. This does not establish broad product superiority or inferential quality differences.

## Recommended follow-up order

1. Fix and regress the SSE error path: on any transport loss, preserve partial text and keep polling by run ID until terminal status or a clear timeout; show a truthful background state if polling cannot continue.
2. Make stop operate on the durable task as well as the Agent DO execution; return a receipt/status that distinguishes queued cancellation, active cooperative cancellation, already-terminal, and uncertain.
3. Include TaskDO/Workflow state in active-run recovery, or guarantee the Agent DO run record exists before reporting the durable task as running.
4. Add a durable heartbeat/lease policy so the active-run five-minute stale cutoff cannot mark a healthy long provider call idle. Treat a stale run as uncertain/recovery-needed rather than silently inactive.
5. Re-run one authenticated first-user chat journey and collect a correlation ID, TaskDO status history, Workflow status, Agent DO status, stream events, final persisted message, and billed usage. Only then assign the R1 root cause.
6. Make assistant-message persistence observable and recoverable: check the Spaces Worker response, emit a correlated persistence error, and provide a history recovery path from the durable task result without duplicating a message.
7. Give run-start dispatch an idempotency key and reconciliation endpoint; retain the persisted prompt and show an “checking whether this started” state after an ambiguous timeout instead of treating it as a definite failure.
8. Address R12 by carrying the authorized `agentDoKey` (or a durable task-to-agent mapping) into status, active-run, and cancellation routes; do not infer the target from only the session id.
9. Measure first visible token latency using the timing marks above, then optimize the stage that dominates instead of guessing from total response time.
10. Reproduce the JWT and usage discrepancies from a fresh test session and record whether they follow session refresh, Space switching, date boundary, or deployment drift.

## Follow-up implementation status — 2026-12-01

Working tree is based on `a16c5a80`. A local, not-yet-committed patch addresses the source paths for R2, R3, R4, R5, R6, R10 and R12:

- SSE failure now falls back to polling even after partial text, retaining the visible text; polling progress compares the latest step content rather than only a capped list length.
- Durable tasks record their selected Agent DO route. Status, active-run and cancellation use that route; queued runs can record a stop request, and dispatch checks that request before starting the agent.
- A terminal TaskDO result takes precedence over a stale `running` AgentDO record. Long agent loops refresh their durable run heartbeat while waiting on a provider or tool.
- Assistant transcript write failures now emit a correlated error log. Approval resume failures now log when the saved worker target is missing or unreachable.

R1 may be explained by R12's Project Agent routing mismatch, but that first-user run has no retained task/workflow trace to prove it. R7–R9 and R11 still need targeted investigation; R8 remains observational until usage windows and a current provider receipt can be compared. The root cause for the live worker's missing approval resume is not verified by this patch: the code already stores the suspending DO id, so the next staging run must inspect the approval's saved target and `resume_status` after approval. `yolo` does not override `requires_approval_for`; a profile that explicitly lists Bash will keep the approval gate. That is an explicit agent contract, not the space-level yolo default.

No test suite or live run completed in this workspace. pnpm attempted a workspace dependency install and reported `ERR_PNPM_ENOSPC`; the filesystem is at 100%, and the installed Vitest shim points to a missing package. The saved `s9.js` live-test driver is not present in the repository/workspace. The environment has no OpenRouter key, Cloudflare secret, or authenticated browser session. Production `JUST_BASH_ENABLED` remains false; the plan's NPR6 staging proof is still required before changing it or deploying.

## Limits

This review did not inspect provider internals, production Worker logs, TaskDO/Workflow history, billing ledger rows, or the exact terminal status of the live task. No provider quality claim or comparison with Grok Bot is made here. The Grok Bot sources and user reports summarized in the earlier conversation belong in a separate competitive-evidence note, not in this Naelao defect log.
