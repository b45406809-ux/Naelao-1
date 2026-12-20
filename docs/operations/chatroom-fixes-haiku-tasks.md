# Chat room fixes — Haiku 5.5 task file

Owner request, 2026-12-20. Say **"run the chat room Haiku tasks"** in this repo, or paste
everything below the line into a fresh session whose model is Haiku 5.5. The lead runs the
tasks and delegates H1–H4 to Haiku 5.5 subagents.

Rules, git, commands, the subagent brief template, and how to verify and land a subagent's
work all come from [the W1 Haiku prompt](w1-haiku-master-prompt.md) §0, §2, §3 and §5. Read
those sections first and follow them. This file adds only the tasks.

Findings came from a live staging check on 2026-12-20 (`naelao-shell-staging.pages.dev`,
synthetic account `qa+chatroom-look-20261220T142948Z-1@example.com`, Space "QA chatroom look"
`b3898739-ee76-48e2-acac-290bff2e733d`). The reply itself worked ("hello" from GLM 5.3 Flash).
The faults are in layout, first-run flow and wiring.

---

## 0. Before you start

1. `git fetch origin Mcbt5s-Backup-2`, merge, `pnpm install --frozen-lockfile`,
   `pnpm --filter "./packages/*" build`.
2. **Reproduce first.** Each task below lists a reproduction. Run it on staging (or locally
   where noted) and save the "before" evidence (screenshot path or log lines) in
   `docs/quality/evidence/chatroom-2026-12-20/` (lead creates the folder). If a task no longer
   reproduces because another session already fixed it, record that in the queue and skip it.
3. **Staging account.** If `.qa-storage-state/` has no account, create one:
   `node scripts/qa/browser/signup.mjs --suite chatroom-fix --count 1`. A new account has no
   Space; create one in the UI (Discover › Spaces › New Space), wait until its status reads
   `active` (about 30 s), and the shell switches to it. Load Playwright with
   `createRequire(...)("playwright")`; never run `playwright install`. Screenshots for your own
   checks at deviceScaleFactor 1.
4. Staging check scripts are throwaway: keep them in the session's scratchpad, not the repo,
   unless the task says to add a test to the repo.
5. Live model spend: only H1's and H2's staging checks send a message (one tiny message each,
   GLM 5.3 Flash). The lead logs each in `docs/quality/spend-ledger.jsonl` (reservation, then
   settlement). Nobody else sends messages.
6. Write the ownership table (§1) into the queue checkpoint before starting subagents.

## 1. File ownership (no path appears twice)

| Agent | Task | May change |
|---|---|---|
| H1 | Full-height chat room | `apps/shell/src/app/live-canvas.css` (or a new `apps/shell/src/app/live-workspace.css` imported where the other `live-*.css` files are imported), the `className` strings in `apps/shell/src/components/ProjectCanvas.tsx` lines with `bot-workspace` **only**, composer placeholder text in the composer component, phone chat-header CSS, new shell test files |
| H2 | Browser-live polling | `apps/shell/src/components/live/LiveBrowserView.tsx`, browser-live helpers in `apps/shell/src/lib/api/chats.ts` (around lines 660–675 only), new test files next to them. The `sessionKey` prop line in `ProjectCanvas.tsx` (lines ~98 and ~182) is **lead-only**: H2 reports the exact change and the lead applies it after H1 lands |
| H3 | Skills directory 401 and archetypes 404 | The router/worker route files that serve `/v1/skills/directory` and `/v1/spaces/:id/archetypes` (find them first; list them in the queue before editing), their tests |
| H4 | First-run Space and root-Space requests | `apps/shell/src/app/p/[slug]/(shell)/layout.tsx`, Discover data loaders that call `shared-extension-catalog`, `shared-extension-apps`, `workflow-templates`, `projects`, `archetypes` (find them with grep), the Spaces empty-state component, new tests. If the fix is server-side provisioning at signup, H4 stops and reports; the lead decides (see H4 step 4) |
| Lead | L1–L4 (§3), applying cross-file changes, deploys, spend ledger, queue, ledger, defects | everything shared |

Run H1, H3 and H4 at once. Start H2 at the same time; the lead applies its one-line
`ProjectCanvas.tsx` change after H1 is landed (the only shared file).

## 2. Subagent tasks

Copy each block into the brief template from [W1 prompt](w1-haiku-master-prompt.md) §5.3.
Every task: write a failing test or a failing check first, then fix, then show it passing.

### H1 — The chat room fills only half the screen (highest priority)

- **Symptom:** on a bot chat (`/p/naelao/bots/<botId>/chats/<chatId>`) the canvas and chat card
  end about 530 px from the top at both 1440×900 and 1440×1200; the rest of the page is empty.
  On a phone (iPhone 13 profile) the composer floats mid-screen. The chat card measured
  ~404 × 376 px.
- **Cause (verified by walking computed styles from the composer up):** `ProjectCanvas.tsx`
  lines ~136 and ~171 wrap `ChatCanvas` in
  `<div className="bot-workspace bot-workspace-flat" data-testid="project-workspace">`.
  No CSS rule exists for `bot-workspace` or `bot-workspace-flat` (`grep -rn "bot-workspace" apps/shell/src --include=*.css`
  returns nothing), so it is `display:block; flex:0 1 auto` inside a 100 %-height flex parent
  and shrinks to content. Its child `.lp-cv` has `flex:1`, which does nothing in a block
  parent. Introduced in `348668c6d` (2026-12-17, "WIP checkpoint").
- **Fix:** give the wrapper a rule, e.g.
  `.bot-workspace-flat { display:flex; flex-direction:column; flex:1 1 auto; min-height:0; }`
  (and the same for `.bot-workspace` if used elsewhere; check with grep). Check the pause
  banner (`.lp-bs-paused`) still sits above the canvas without being squeezed. Check the group
  chat branch (line ~136) as well as the bot branch.
- **Also in H1 (same files, small):**
  - Composer placeholder while a run is going is cut off ("Type your next message. It sends").
    Shorten it so it fits at 400 px card width (e.g. "Message — sends after this reply"). Find
    the string with `grep -rn "Type your next message" apps/shell/src`.
  - Phone chat header truncates the title ("Reply with one word: h"). Ellipsis is acceptable;
    the bug is a hard cut without an ellipsis. Add `text-overflow: ellipsis` + `overflow:hidden`
    + `white-space:nowrap` + `min-width:0` on the title element.
- **Test (repo):** a shell unit/render test is not enough for layout. Add a Playwright check
  script `scripts/qa/browser/chatroom-layout.mjs` that opens a chat URL (passed as an argument)
  with a given storage state, and asserts at 1440×900, 1440×1200 and `devices["iPhone 13"]`:
  the composer's bottom edge is within 48 px of the viewport bottom, and the chat card height
  is ≥ 60 % of the viewport height. It exits non-zero on failure. Run it against staging
  **before** the fix (must fail) and save the output line.
- **After the fix:** the lead deploys to staging (push triggers `deploy.yml`; note the Pages step
  has a pre-existing `ELSPROBLEMS` failure — if the Shell does not deploy, the lead records it and
  verifies H1 locally with `pnpm --filter shell dev` against the staging API, labelled `local`).
  Rerun the check: must pass. Before/after screenshots at deviceScaleFactor 1 into the evidence
  folder.
- **Done when:** the check fails before and passes after on staging (or locally, labelled), the
  shell typecheck (`cd apps/shell && pnpm exec tsc --noEmit`) and shell tests pass, screenshots
  saved.

### H2 — Browser-live panel polls the wrong id every ~3 s forever

- **Symptom:** on a chat with no browser session, the network log shows
  `GET /v1/spaces/<space>/sessions/<chatId>/agent/browser-live` six times in 20 s, every one
  `404 {"error_code":"session_unavailable"}`, plus a console error each time. The id in the
  URL is the **chat id** (`a7197a1b…`); messages and runs for that chat go to a different
  **session id** (`1d09835d…`).
- **Cause:** `ProjectCanvas.tsx` passes `sessionKey={thread.session_id ?? thread.id}` to
  `LiveBrowserView`. The thread object has no `session_id`, so it falls back to the chat id.
  `LiveBrowserView.tsx` (~line 57–63) keeps polling with `setTimeout(poll, POLL_MS)` regardless
  of a 404. Introduced with `7a9f8a373` (2026-12-20, live browser view).
- **Fix:**
  1. Find where the chat's real session id is available in the shell (grep how the composer
     posts to `/sessions/<id>/messages`; that id is the right one). Report to the lead the exact
     `ProjectCanvas.tsx` change (which variable to pass) — the lead applies it.
  2. In `LiveBrowserView`: no session id → render nothing and make no request. A 404
     `session_unavailable` → stop polling (or back off to ≥ 60 s) and render the empty state
     quietly; resume normal polling only when a run starts (if the component already gets a
     "run active" signal, use it; otherwise stop and record the resume trigger as Open).
  3. Do not log expected 404s as console errors.
- **Test:** unit tests with a mocked fetch: (a) missing session id → zero requests;
  (b) first response 404 `session_unavailable` → no second request within 3 × `POLL_MS`;
  (c) 200 with a session → keeps polling. See them fail first.
- **Staging check (after the lead lands it):** open a chat for 20 s; zero `browser-live` 404s.
  Then, if spend allows, start one tiny browser task (e.g. "open example.com and tell me the
  title") and confirm the live view still appears — this proves the fix did not break the
  feature. That message is H2's one allowed live call.
- **Done when:** unit tests fail then pass; staging shows no repeated 404s; live view still
  works (or the live check is recorded as not run with the reason).

### H3 — Skills directory returns 401 "Malformed JWT"; archetypes returns 404

- **Symptom (staging):** `GET /v1/skills/directory?space_id=<any space>` →
  `401 {"error_code":"unauthorized","message":"Malformed JWT"}` for the user's own Space and for
  the product root. `GET /v1/spaces/<own space>/archetypes` → `404 Not Found` (plain text, not
  JSON, so likely no route at all).
- **Steps:**
  1. Find the route handlers: `grep -rn "skills/directory" workers apps/shell/src` and
     `grep -rn "archetypes" workers apps/shell/src`. Write down which worker serves each and how
     the router forwards it.
  2. Skills: the shell sends the product session (session token + end-user id), not a JWT.
     Find which auth check the directory route uses and why it expects a JWT. Compare with a
     route that works with the same session (e.g. `/v1/spaces/:id/sessions/:sid/messages`). The
     fix is to accept the product session the same way the working routes do — **not** to
     loosen auth. Write a T0 that calls the route with a product-session credential and
     expects 200, and one with no credential that expects 401. See the first fail.
  3. Archetypes: decide from the spec (`grep -n "archetype" docs/specs/naelao-master-spec.md`)
     whether this route should exist. If yes, add or wire it with a test. If the spec dropped
     archetypes, remove the shell call instead (report the shell file to the lead if it is
     outside H3's list) and record a Ruling.
- **Done when:** both T0s fail then pass; worker `tsc` and suite pass; after the lead's staging
  deploy, both URLs return 200 (or the archetypes call is gone) for the QA account.

### H4 — New account has no Space; every page bounces to Discover; root-Space 403s

- **Symptom:** right after signup, Dashboard / Bots / Sessions all redirect to
  `/discover?tab=spaces`. The empty state says "No additional spaces are connected to this
  account." with no next step. Meanwhile the shell calls
  `/v1/spaces/<product root 5e6dd7ed…>/projects`, `/workflow-templates`,
  `/shared-extension-catalog`, `/shared-extension-apps` → `403 "Not a member of this Space"`,
  and `/archetypes` → 404.
- **Cause:** `apps/shell/src/app/p/[slug]/(shell)/layout.tsx` (~line 215–226): when
  `listMySpaces` returns no active Space it redirects to the Spaces tab. No Space is created at
  signup. The Discover loaders fall back to the product root Space id when there is no active
  Space.
- **Steps:**
  1. Read the spec for first-run: `grep -n -i "first space\|personal space\|onboarding\|signup" docs/specs/naelao-master-spec.md`
     and follow what it says.
  2. Shell part (H4 owns it): when the user has no Space, show a clear first-run panel on the
     Spaces tab — heading "Create your first Space", one sentence, name field prefilled
     (e.g. "My Space"), one button — instead of "No additional spaces…". Keep the redirect but
     pass `needs_space` so the panel can say which page they were going to.
  3. Shell part: Discover loaders must not call Space-scoped endpoints for a Space the user is
     not a member of. With no active Space, skip those calls and show the panel. T0: render
     with zero Spaces → zero requests to the product root's member-only endpoints.
  4. If the spec says a Space is created automatically at signup, that is a server change:
     H4 stops after steps 2–3 and reports; the lead decides whether to do it in this run
     (it touches signup/provisioning; staging only).
- **Playwright check:** new signup → lands on the first-run panel → create → after `active`,
  home shows the composer; no 403/404 in the network log during the whole flow.
- **Done when:** T0s fail then pass; shell `tsc` and tests pass; staging flow passes after
  deploy (lead runs it; it creates one more synthetic account).

## 3. Lead tasks (do while subagents run)

- **L1 Step labels in the sidebar.** The run steps show internal words: "Chose approach: L4",
  "Searched for a matching capability", truncated without ellipsis. Find where the labels are
  produced (`grep -rn "Chose approach" workers apps`). Map them to plain words (e.g. "Picked
  how to do it", "Looked for a tool") or hide the L-level; keep the internal value in the
  trace. Add a test on the label mapping. Ellipsis on overflow.
- **L2 Bots page slow.** `/bots` still showed "Loading bots…" after 4 s. Measure: record
  each request on that page and its time. If one call is slow, file a defect with the
  timing and fix only if the cause is in the shell (e.g. serial requests that could run in
  parallel). Otherwise record and leave.
- **L3 Fonts blocked by CSP.** The console shows `fonts.googleapis.com` stylesheets (DM Sans,
  Inter, Space Grotesk) refused by the Content-Security-Policy. Decide: self-host the fonts
  (preferred: no third-party request; put the `woff2` files in `apps/shell/public/fonts/` and
  use `@font-face`) or add the two Google hosts to the CSP. Record a Ruling. Check the shell
  looks the same before/after with screenshots.
- **L4 Free plan has no live streaming.** the run-progress request `GET …/agent/runs/<run id>…` → 403
  `feature_not_available` ("progress updates by polling"). This is plan policy, not a bug.
  Check that the polling interval is short enough that steps appear within ~2 s of happening;
  if not, record a defect. Do not change plan entitlements.
- **Landing:** apply one subagent result at a time per W1 prompt §5.4; apply H2's
  `ProjectCanvas.tsx` line after H1; push; let `deploy.yml` deploy staging; run each task's
  staging check; write one queue entry per task (format in W1 prompt §3.5) and a defect line
  in `docs/quality/defects.jsonl` for each user-visible bug (H1–H4, L1, L3).

## 4. Finish

Done when H1–H4 and L1–L4 are each closed with evidence or recorded with a reason, the
evidence folder holds before/after screenshots for H1 and the network logs for H2–H4, and the
queue has a final checkpoint. Then return to the W1 prompt and continue W1.

## Status (2026-12-20)

| Task | State | Evidence / commits |
|---|---|---|
| H1 chat layout | Done, verified on staging | `chatroom-2026-12-20/H1-*`; commits 0c4a9fa9a..fedb50b90 |
| H2 live browser polling | Done for polling; live view not shown | `H2-*`; 93e41c631..5b666d27a |
| H3 skills and archetypes | Done; empty list on no template (owner decision) | `H3-*`; 1d824a51a, 6760abc59 |
| H4 first-run Space | Done, verified on staging | `H4-*`; 77d4d5870 |
| L1 step labels | Done locally, deployed; not yet checked on staging | c266dd2ec |
| L2 Bots loading | Partly: 5855/5623 ms before, 5416/3128 ms after | `L2-*`; c266dd2ec, dfaf3eb1d |
| L3 fonts | Done, verified on staging (38 faces load) | `L3-result.txt`; 1422f473c..40e208d22 |
| L4 step polling | Polling 1.5 s in code; end-to-end not measured | `L4-result.txt`; 40bcfb1f6 |

**Browser worker, example.com (owner asked to approve):** not approved. The first request queued a question ("Proceed with opening https://example.com?"). A typed answer returned "That run is no longer available", and the second request produced a planner question with placeholder text, not a browser-access approval. Defect D-077 records this. The planner question is not answered, because its text is missing.

**Spend:** reservations in `docs/quality/spend-ledger.jsonl`. Settled at cap: 0.05 (retry), 0.05 (approval attempt), 0.05 (resend, a late reservation, recorded as a process error). Total near $0.40 of $0.60 by rough sum.

**Defects added:** D-077 to D-084 in `docs/quality/defects.jsonl`.

**Next action:** fix the approval link so the browser worker's access request reaches Approvals with its real text, and carry D-077 forward. Then L1 and L2 need a staging look for the final check.

## Browser approval investigation (2026-12-20, not fixed)

Finding from code reading and the staging Approvals page:
- Approvals reads only `HITLApprovalDO` requests (`listApprovals` -> `/sessions/inbox/approvals`). The browser worker's access request never became a HITL request, so it cannot show there.
- The chat's "waiting on your review" text matches a goal-DAG task in `needs_review`. `NaelaoAgentDO.ts` (~line 5048) sets that state when the dispatch outcome is uncertain or the worker row was never created. It is a dispatch problem, not an access approval.
- The "Proceed with opening https://example.com?" card and the placeholder planner question ("[note: tool unavailable placeholder]") come from the planner model's own question. The model wrote them, and they are the only items in Approvals.

Not fixed. A real fix means (1) finding why the browser sub-agent dispatch reports `needs_review` (check the sub-agent row and its `goal_dispatch_failed_before_start` or uncertain event for the run), (2) having the planner stop inventing approval text when the tool is unavailable, and (3) filing a true browser-access approval through `hitlGateway.requestApproval` so it appears in Approvals. Step (1) needs a staging run to reproduce, which needs owner spend approval.

## Browser approval reproduction (2026-12-20, second pass)

- Reproduced: the worker reports it opened https://example.com and waits on approval. The planner's question "Do you want me to proceed with opening https://example.com and returning its <title> text?" now appears in Approvals with its real text (the earlier placeholder item is a separate stale question).
- Answered "Yes, proceed" on Approvals. The question was marked answered (2 decided), but the run did not resume within 2.5 minutes, and the worker's own browser action was never listed in Approvals.
- So the gap is narrower than before: the planner question reaches Approvals, but answering it does not resume the worker. The worker's browser action has no approval record of its own. Remaining fix: create the worker's action approval through the gateway, and resume the worker on answer (D-076 covers resume).
- Spend: two reservations at $0.05 each (`l4-browser-repro-2026-12-20`, `l4-browser-approve-answer-2026-12-20`), both settled at cap.
