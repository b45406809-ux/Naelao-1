# Staging claims ledger

Updated 2026-12-03. Target `https://naelao-shell-staging.pages.dev`; baseline local checkout reported by prior checkpoint as `a53a7d3a14d10c34beedd2dc4fd0927e741e1dac`. Live model: `openrouter/z-ai/glm-5.3-flash`.

| Claim | Test/evidence | Status | Notes |
|---|---|---|---|
| Simple chat answers directly | T01 run `0df291bb-9b92-4f0c-bf18-218f8cc746e8`; trace phases observe/find/gate/reason/answer | PASS | Exact `Ready.`; no tool/worker calls; 28.161s |
| Arithmetic is correct | T02 run `b305c590-afef-4356-9cca-cfa1d19b5d49`; persisted messages GET; reloaded UI | PASS | 17 × 23 − 41 = $350; 22.478s |
| Ambiguous task invokes AskUser | T03 run `04ab33f3-ffe9-4870-9fc9-cd3cbd6f4d3d`, session `5adbe563-0d69-42b9-ad9c-7136b459e9c3`, thread `4d580c67-967d-4211-b52d-db098bbd2a87` | PASS | GLM 5.3 Flash asked four focused questions and paused at `awaiting_question_answer`; no facts invented. The harness false-negative is tracked as harness work. An earlier session-create 500 remains NQA-003.
| Quoted CSV edits preserve data | T05 run `8ec4d0aa-2069-4d4f-822f-bb8f2fbaf4dc`; session `6efda963-7ac2-4123-b887-e11a48a88699` | PARTIAL PASS | Independent file read verified quoted commas and unchanged original rows. Run trace endpoint returned 500 and UI first showed generic error while Last run stayed running; reload restored the answer during broad staging API failures (NQA-010). Rerun after recovery. |
| Workspace file write/read succeeds | T04 CSV run `8e356a14-997d-4b42-8ec7-aef4ce831449`; session `0fd90de0-8b63-4218-b929-30714428f538` | PASS | Delegate wrote file; planner `Read` returned exact content; independent workspace list/read APIs returned 200 and exact CSV. One initial file GET 500 recovered on immediate retry. A different earlier `.txt` smoke was quota-blocked (`eeb2260a-8dd9-4a54-83b6-9aa8291e1004`).
| New account receives an independent plan meter | Signup timestamp + usage meter + code paths to billing | FAIL / PRODUCT DECISION NEEDED | Product end users share owning tenant's org quota; this is shared usage, not evidence of private transcript leak |
| Usage meter reflects request-admission capacity | T04 refusal at 948.7K/1M + billing code | FAIL / UX GAP | Admission counts held reservations; summary displays settled usage only; exact held amount not read |
| Session creation is reliable | T03 HTTP 500, then direct retry 201 | INTERMITTENT | Root cause requires sanitized staging logs |
| Last-run state survives reload | T02 success and T04 quota refusal after reload | OBSERVED GAP | T02 answer/usage persisted but Last run is —; T04 error disappeared; status/error lives in client state; product persistence contract unconfirmed |
| Space analytics counts real runs | Staging `/spaces` page and GET `/agent-analytics?window=30d` after T01/T02 | FAIL | API reports 0 runs/credits/tokens while thread list contains T01/T02 and four test threads; see NQA-005 |
| Space list opens active Space home | Playwright navigation from Spaces list to selected Space | PASS WITH NOTE | `/new` loaded with recent threads/quick actions; one uncorrelated console 404 remains unclassified |
| Mobile Space home has no page-level horizontal overflow | 390 × 844 Playwright viewport | PASS WITH NOTE | Composer dock has 14px internal horizontal overflow and scrolls; touch targets/accessibility not verified |
| Private chat is inaccessible without authentication | Unauthenticated GET messages + direct thread navigation | PASS | API 401; UI redirected to `/login`; authenticated cross-user isolation remains untested |
| Projects list renders and session list is understood | Post-cooldown page loads | PASS WITH NOTE | Project list shows one bot project; Sessions empty because chats are thread-linked and shown under Project threads |
| Archive inventory loads for an owner/admin | Repeated staging UI GETs from `/settings`; 9 distinct request IDs, HTTP 500 | FAIL | NQA-007; four failures observed in an 8-second visit; UI eventually shows generic error but first reports no verified archives |
| Product pages are reachable and responsive | Read-only navigation of settings, analytics, extensions, workflows, notifications, usage, plan, assistant settings, bots, workers; six pages at three viewport sizes | PARTIAL PASS | HTTP 200 and no page errors; representative page geometry had no document overflow. Does not prove functional correctness, accessibility, or full visual coverage |
| Space usage page shows the two successful assistant runs | Usage page reads `/v1/spaces/:id/usage` and reported no usage; product tenant plan meter showed near-limit use | UNRESOLVED SCOPE | The page uses Space `usage_events`; LLM quota/billing uses tenant-level plan accounting. Confirm expected relationship before logging as defect |
| Streaming is responsive | T01/T02 total duration only | NOT VERIFIED | Need timestamped first-token/DOM test |
| Cost and usage settlement are accurate | T03/T04 provider usage and context-usage meter | PARTIAL | T04 daily meter increased from 0 to 68,932; per-run provider inputs/outputs visible. T03 was pending at first meter read and settled usage still showed 0 then. Exact USD cost and payer attribution unavailable; aggregate includes platform tenant usage. |
| Approvals, workers, web, charts, integrations, tenant isolation | No remaining quota for model-backed suite | NOT TESTED | Resume after natural quota reset; the daily window reset on 2026-12-03, but remaining cases are still pending. |

The suite contains 26 tasks. T01–T04 have passed their stated criteria; T05 file content is correct but its end-to-end result is partial because staging APIs returned 500s. One earlier T03 setup attempt failed intermittently. A separate `.txt` smoke was quota-blocked; see T04 notes. See `TEST_MATRIX.md`, `BUG_TRACKER.md`, and `QA_TODO.md`; do not infer full coverage from this ledger.

| JSON workspace file creation/readback | T06 run `d2f3eb1e-4e22-4d85-a13e-a8e61bdc0b32`, session `d3a52ad1-0739-4915-a5f2-d9232b7c69d8`; trace Delegate/Read succeeded and UI completed | PASS | `totals.json` matched requested object; visible completion 54.976s. Meter +106,590 to 268,218 daily. Exact USD cost unavailable.

| Markdown file creation delegates and verifies output | T07 run `11b762cb-7963-40f6-8196-02963f06a5a8`; Delegate(coder) and Read succeeded; independent workspace GET exact | PASS | Exact title, headings, bullet and next-step text. Completion 46.068s. Reload retained answer but not Last run state (NQA-004).

| Python create-and-test workflow runs fallback command when pytest is absent | T08 run `6e83e3c8-cc51-414f-ad92-32725ca89e41`, session `bc56ac10-ad5e-456c-bb4e-ebd8582bbeb1`; Delegate result records pytest ImportError then `python3 test_is_even.py`, trace output `1/2/3 passed`; file GETs 200 | PASS | Module and assertions match 0→true, 2→true, 3→false. Total completion 89.288s; first-visible latency unmeasured.

| Node local module execution and planner recovery | T09 run `f8fbf32a-5606-41b4-ba6a-24f85f96ec57`; trace failure, readback files, local Node replay | FAIL | App could not resolve `./clamp.js` or complete workspace sync; planner used 8 steps and exhausted its budget. Local replay passed 10 tests; app execution did not. NQA-014/015.

| Existing-account usage scope and delayed T09 settlement | T09 usage GET (675,260/1M early), later read-only context-usage GET (935,520/1M); code review finds product-tenant aggregation | UNRESOLVED / NO LEAKAGE EVIDENCE | Usage increased by 260,260 after the early run capture; could include delayed worker/run settlement or shared-tenant activity. No other user's transcript or D1 usage rows accessed. T10 not submitted because only 64,480 tokens remain.

| Workflow editor explains invalid JSON | Unsaved `/workflows` draft; DOM evidence and screenshot, NQA-016 | FAIL | Invalid arguments silently remove preview and disable Save/Offline mock; alert is empty. No session/run; no app save or execution.
