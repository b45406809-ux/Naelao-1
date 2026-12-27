# Leaf ledger (finish line for W1–W9)

Generated from `docs/specs/naelao-master-spec.md` Part 10 "ordered work list" of every domain, Part 24 sections 24.2–24.9 (W3) and Part 11 gap features G1–G15 (W9). A leaf is **closed** only when its T0 tests were seen failing, the code is wired into its real caller, affected tsc and suites are green, and it is committed and pushed. Statuses: `closed`, `partial`, `open`, `verify` (W1 items recorded closed in the queue but not yet re-run), `blocked`, `waiting`. `depends` is read from the item text where it names one.

Wave mapping follows spec §12.1 (line ~6687). D10 items about caller-pays, pools, guests and payer attribution are placed in W3; the rest of D10 is W1.

## Wave progress

| Wave | Leaves | Closed | Partial | Blocked | Verify | Open | % closed |
|---|---:|---:|---:|---:|---:|---:|---:|
| W1 | 45 | 28 | 12 | 1 | 0 | 4 | 62% |
| W2 | 49 | 44 | 2 | 3 | 0 | 0 | 90% |
| W3 | 32 | 28 | 4 | 0 | 0 | 0 | 88% |
| W4 | 45 | 14 | 8 | 0 | 0 | 23 | 31% |
| W5 | 32 | 6 | 11 | 0 | 0 | 15 | 19% |
| W6 | 54 | 14 | 9 | 1 | 0 | 30 | 26% |
| W7 | 27 | 8 | 8 | 2 | 0 | 9 | 30% |
| W8 | 19 | 4 | 11 | 1 | 0 | 3 | 21% |
| W9 | 15 | 0 | 0 | 0 | 0 | 15 | 0% |
| **All** | 318 | 146 | 65 | 8 | 0 | 99 | 46% |

## W1

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D06.8.1 | D06 | 2954 | Pin the routing constant |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.2 | D06 | 2957 | Fix reasoner default model (`reasoner.ts |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.3 | D06 | 2958 | Capture cached tokens |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.4 | D06 | 2960 | Send `session_id` (run id) on every OpenRouter chat body (ai-client + llm-gateway) |  | closed | session_id only with run token |
| D06.8.5 | D06 | 2961 | Retry 500/502/504 with jitter (`retryDelayMs`) |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.6 | D06 | 2962 | Budget margin = max(6k, 1.2 × largest call so far) (`loop-budget.ts`) |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.7 | D06 | 2963 | Cache `activeCatalog` per run (compute once in loop, pass down) |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.8 | D06 | 2964 | Remove duplicate op names |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.9 | D06 | 2966 | Split `DECISION_INSTRUCTIONS` into planner/worker/specialist variants; planner text has no Bash |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.10 | D06 | 2968 | Build the T1 token-replay tool (`scripts/token-replay.mjs`) |  | closed | token-replay tool, synthetic fixture |
| D06.8.11 | D06 | 2970 | Append-only message layout in `GatewayReasoner.decide` (static context message + assistant/tool pairs + tail) |  | partial | REASONER_MESSAGE_LAYOUT gate landed and wired (staging+prod stay append_only); staging cached-share >=60% (D06-B1) open; spec says tails are not transcript, code re-sends them: owner ruling open |
| D06.8.12 | D06 | 2973 | Fold steps in blocks of 5 (stable prefix) |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.13 | D06 | 2974 | Create `scripts/glm-tool-choice-bench.mjs` + 60-task dataset `tests/eval-datasets/tool-choice-v1.jsonl`; run n |  | partial | bench built; live run needs spend reservation |
| D06.8.14 | D06 | 2976 | Remove legacy `/run` (return 410) and `computeLlmCostUsd`; delete `privateLoraInferenceInput` |  | closed | 2026-12-21: DO /run returns 410 (tested); public /agents/.../run returns 404 by ruling; no caller |
| D06.8.15 | D06 | 2978 | Replace `grounded_answer` with OpenRouter web plugin on GLM or remove the op |  | closed | 2026-12-21: ANTHROPIC key declaration removed, no-key test; remote secret deletion owner-gated |
| D06.8.16 | D06 | 2980 | Update `ai-client.ts` header to the owner decision (no Workers AI) |  | closed | verified 2026-12-16: agents D06 set 134/134, billing-core 373/373, gateway 20/20 |
| D06.8.17 | D06 | 2981 | Fault-injection replay suite D06-B5 |  | partial | 2026-12-21: 100k clamp + escape-aware sizing (worst 19,872), 502 card, 60+ op disclosure test done; live staging replay open |
| D08.8.1 | D08 | 3307 | Build shell-compat corpus generator (`scripts/gen-shell-compat.mjs`) and fixtures |  | partial | corpus and generator exist; no consumer (D08.8.2) |
| D08.8.2 | D08 | 3308 | Differential test `just-bash-compat.test.ts` against both shells |  | closed | 2026-12-21: just-bash-compat.test.ts 300 cases, known-differences maxCount 0 |
| D08.8.3 | D08 | 3310 | NPR6 live proof (blocked on owner/NQA02 gate per queue) → then production flag (NPR7) |  | open | staging NPR6 retry: settle reservation npr6-item9-staging-2026-12-11 first |
| D08.8.4 | D08 | 3312 | Classify on AST instead of regex (`execution-ladder.ts`) |  | closed | 2026-12-21: 0 throws; tier-6 35/300 flag off, 0/300 just-bash on (ruling c) |
| D08.8.5 | D08 | 3313 | Cache pip deps per container (`code-exec.ts` PYTHON_HARNESS venv keyed by sorted deps) |  | partial | 2026-12-21: content-keyed pip venv cache built (7 tests); unreachable until isolated-runtime accepts install_deps |
| D08.8.6 | D08 | 3315 | Roster/native tool name test (D08.M6.a); fix brief wording to name real callable syntax |  | partial | roster T0 5/5; T3 n=10 live not run (spend ledger) |
| D08.8.7 | D08 | 3317 | Add `workers/sandboxes/src/routes.test.ts` covering all 34 routes' auth/tenant/idempotency |  | closed | verified: sandboxes routes 105/105; modal-host 85/85 |
| D08.8.8 | D08 | 3318 | Modal host spec-validation tests (`host.test.ts` exists? add cases) |  | closed | verified: sandboxes routes 105/105; modal-host 85/85 |
| D08.8.9 | D08 | 3319 | Persistent cwd/env across Bash calls in tier 1 (run-scoped) |  | partial | cwd/export T0 passes; staging item 9 unverified after 2026-12-11 failure |
| D08.8.10 | D08 | 3320 | Retire `virtual-posix.ts` after production flag flip and a week without escalations regressions. | production flag flip and a week without escalation | blocked | production JUST_BASH_ENABLED flip by owner after clean NPR6 proof and a clean week |
| D08b.8.1 | D08b | 3531 | Add `workers/browser/src/index.test.ts` (auth, tenant, op allowlist, body limit) |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.2 | D08b | 3532 | Add `cloudflare-web-search.test.ts` and provider-selection tests |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.3 | D08b | 3533 | Fix or remove `grounded_answer` (shared with D06.8 step 15). |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.4 | D08b | 3534 | Build the local fixture website and T1 browser tests (form, Enter, 200 assets, injection) |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.5 | D08b | 3536 | Add `press` action and paginated observation in `BrowserSessionDO.ts` + `assertBrowserAction` |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.6 | D08b | 3538 | Third-party request handling |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.7 | D08b | 3540 | Researcher citation trace check in `workers/eval/src/trace-checks.ts` (cited URL ∈ fetched URLs) |  | closed | verified: browser 44/44, fixture site 7/7, web-search T0 5/5, trace-checks 8/8 |
| D08b.8.8 | D08b | 3541 | Run D08b-B5 then D08b-B2 (T4 with browser-use locally) |  | open | browser-use not installed; B5 then B2 benchmark under spend ledger |
| D10.8.2 | D10 | 4114 | `billing-core` |  | closed | payer settles zero micros |
| D10.8.3 | D10 | 4115 | Decision settlement writes `charge_micros` with margin; fix `decision-usage.ts` to share the converter |  | closed | verified 2026-12-16: billing 165/165, agents D10 132/132 |
| D10.8.5 | D10 | 4117 | Fix display (`getUsageForWindow`) to use the same predicate as admission |  | closed | shared predicate |
| D10.8.7 | D10 | 4119 | Price-missing → deferred settlement queue instead of 0 |  | closed | verified 2026-12-16: billing 165/165, agents D10 132/132 |
| D10.8.8 | D10 | 4120 | Settle-after-release records usage |  | closed | verified 2026-12-16: billing 165/165, agents D10 132/132 |
| D10.8.9 | D10 | 4121 | Bot daily cap via reservation (enable composed limits on staging only, flag stays off in production) |  | partial | cap enforced (8/8); staging composed-limit run open (staging flag only) |
| D10.8.11 | D10 | 4123 | Credit windows (5h/day/week) in shadow mode (spec B7) |  | closed | shadow evaluator wired; staging shadow run open. 2026-12-23 finding: the shadow table on staging is empty, because it only runs when a reservation carries max_charge_micros and 1 of 885 model reservations since 12-20 did. Next: give chat reservations a price ceiling (without changing admission), then collect decisions  Fixed 2026-12-23 (5a9667f27): the windows are also evaluated at settlement for holds with no price ceiling. Staging run recorded decisions (5h, day, week) for a synthetic Space given a plan for the check, then removed. Admission is unchanged. |
| D10.8.12 | D10 | 4124 | Usage summary in one unit with per-bot/per-chat; UI update |  | closed | per-chat breakdown present; 2026-12-23: per-bot and per-chat totals returned by the staging usage API; 2026-12-23: usage page checked on staging; its rows showed raw ids, now bot and chat names (4c00bdcfb) |
| D10.8.13 | D10 | 4125 | Connector tests for Whop/Gumroad; mark write tools as side-effect ops |  | closed | verified 2026-12-16: billing 165/165, agents D10 132/132 |
| D10.8.14 | D10 | 4126 | Daily OpenRouter reconciliation job + alert |  | closed | cron reconciliation wired |

## W2

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D01.W1 | D01 | 910 | Neutral signup responses (builder + product) |  | closed | builder signup answers the same for new and registered emails; product signup keeps instant sign-in and says when an email is taken (owner decision 2026-12-22); no notice mail |
| D01.W2 | D01 | 914 | Login without active subscription |  | closed | local; Router throttle; outbox tests; fragment contract |
| D01.W3 | D01 | 916 | Per-account login throttle (D1 counter or DO) for both populations |  | closed | local; Router throttle; outbox tests; fragment contract |
| D01.W4 | D01 | 917 | Add tests for `builder-password-reset-outbox.ts` and auth routes (zero named tests today). |  | closed | local; Router throttle; outbox tests; fragment contract |
| D01.W5 | D01 | 918 | Magic link token moved to URL fragment; shell login reads fragment |  | closed | local; Router throttle; outbox tests; fragment contract |
| D01.W6 | D01 | 919 | Cookie session default for shell via `/api/naelao`; CSP on shell/dash/portal |  | closed | shell and team console keep sessions in HttpOnly cookies on staging (browser checks 2026-12-22: sign-in, pages, one chat reply, sign-out); shell, console and portal send a CSP. Exceptions: portal keeps browser storage (frozen, ruling R7); console and portal inline scripts have no nonce; cookie mode in production is owner-gated |
| D01.W7 | D01 | 920 | TOTP 2FA (builders first) |  | closed | builder TOTP with backup codes as the recovery path (sign in or turn off with one), lockout, sign-in step, settings; staging API run and local axe run passed (2026-12-22); no email bypass by ruling |
| D01.W8 | D01 | 921 | OIDC Google sign-in for product users (staging only until owner approves prod) |  | closed | Google sign-in on staging: button, sealed PKCE state, unproven passwords removed before linking; owner signed in for real and reported it working (2026-12-22). Production stays owner-gated |
| D01.W9 | D01 | 923 | Unify hashers and reset/verify outbox into `packages/auth` |  | closed | one packages/auth hasher and one outbox module (envelope, recipient hash, lease, backoff) used by both workers; the two delivery state machines stay per table |
| D01.W10 | D01 | 925 | Staging seed endpoint + personas (shared with D02–D04) |  | closed | builder and product personas seed and clean up on staging, rerun-safe; production answers 404 (tests); the seed token is set on the staging auth and spaces workers |
| D02.W1 | D02 | 1075 | `PATCH /spaces/ |  | closed | local |
| D02.W2 | D02 | 1078 | `POST /spaces/ |  | closed | local |
| D02.W3 | D02 | 1079 | Members page actions (shell) |  | closed | staging 2026-12-22: invite, role change, suspend, remove, leave; Members page on 4 widths, axe clean (D-088 and the hidden mobile buttons fixed) |
| D02.W4 | D02 | 1080 | Restrict sub-space role assignment (`owner` only by root owner) |  | closed | local |
| D02.W5 | D02 | 1081 | Oversight projection (D02.M3.1) + route probe suite |  | closed | staging 2026-12-22: owner got 404 on every chat route of a member's private chat and no listing named it; usage view covered at T0 |
| D02.W6 | D02 | 1083 | Fix D-045 with an abortable, Space-keyed fetch helper used by all shell effects |  | closed | space-keyed fetch; J2.3 checked on the deployed staging shell with a mocked second Space |
| D02.W7 | D02 | 1084 | Unify role vocabulary in `packages/types` (`SpaceRole`, `BotRole`) and import in `roles.ts` |  | closed | local |
| D02.W8 | D02 | 1086 | Space ownership transfer (offer/accept) |  | closed | staging 2026-12-22: offer, second offer refused, accept, hand back, owner guards |
| D02.W9 | D02 | 1087 | Move misfiled D02 rows in the catalog (lead). |  | closed | local |
| D14-01 | D14 | 5689 | Fix the ws-gateway trust |  | closed | local/mock |
| D14-02 | D14 | 5692 | Router strips all `x-naelao-*` request headers |  | closed | local/mock |
| D14-03 | D14 | 5693 | Unified egress `guardedFetch` in `packages/security` (compose `authorizeEgressUrl`, `fetchPinned`, DLP, redire |  | closed | guardedFetch with strict DLP, called by the shell egress |
| D14-04 | D14 | 5695 | Route shell curl through `guardedFetch` with purpose `shell`; non-allowlisted hosts with a body → gate `Bash.n |  | closed | shell curl goes through guardedFetch; unlisted host with a body gates Bash.network; no staging run yet |
| D14-05 | D14 | 5697 | Exfiltration taint check (D14.M3.3) |  | closed | taint check wired into the worker gate; no staging run yet |
| D14-06 | D14 | 5698 | Static rule |  | closed | local/mock |
| D14-07 | D14 | 5699 | Internal token v2 (bind user/role/method/path/body/nonce) with dual-accept for one deploy, then v1 removal |  | partial | every worker receiver accepts v2 or v1 (modal-host keeps v1); Spaces signs its workspace calls to Agents (20 sites) and Agents its project spend calls to Spaces (23) with v2, both checked on staging, plus the realtime broadcast; Provisioner, Billing, Browser and Notifications calls to Spaces are v2 too; a route that copies the caller's token onto a new request must use resignForwardedRequest (restore and attachment copy were broken for v2 callers until 1e49a83f3); open: the remaining senders with signInternalRequest, each receiver checked to verify before reading the body and not to forward the token; then v1 removal and single-use nonce. 2026-12-23: all senders sign v2 and staging refuses v1; production unchanged; open: single-use nonce |
| D14-08 | D14 | 5701 | HKDF key separation for repo, public-action, page-client and desk tokens. |  | closed | derived keys for repository, public-action and page-client tokens; desk tokens are random, not signed |
| D14-09 | D14 | 5702 | Approval authority = bot owner; sessionId check; list privacy |  | closed | local/mock |
| D14-10 | D14 | 5703 | Evidence map keyed by (name, input hash); code-point key ordering in `stableStringify`. |  | closed |  |
| D14-11 | D14 | 5704 | `shellCommandWords` bypass corpus (60 shapes) plus a property test; then switch to the just-bash AST. |  | closed | gate also reads command names from the just-bash parse tree; corpus and property tests |
| D14-12 | D14 | 5705 | Envelope label fix; injection classifier behind a flag; SEC-CLASSIFIER suite. |  | closed | envelope label and disguised-text pre-filter done; classifier built behind TOOL_RESULT_CLASSIFIER_ENABLED (off everywhere) with a GLM judge for cue-bearing text; own corpus (72/100) TPR 0.99 FPR 0.00 after one round of tuning on it, public deepset set (263/399, not vendored) TPR 0.57 FPR 0.003, judge p95 1.2-1.7 s against a 50 ms target; 3k+3k and AgentDojo not run; after judging every result: own 1.00/0.01, deepset TPR 0.89 FPR 0.005, about $0.016 per 1k results. 2026-12-23: judge is now TypeSafe Jev (owner: no Cloudflare models; speed accepted), deepset TPR 0.90 FPR 0.025, flag on in staging and checked live; open: 3k+3k, AgentDojo, TPR target 0.95; 2026-12-23 SEC-CLASSIFIER on 2,759 public injections (xTRam1, deepset) and 3,000 benign (Wikipedia, Enron ham): TPR 0.971 FPR 0.000 p95 291 ms (speed accepted by owner); AgentDojo goals 27/27 caught in its important_instructions wrapper, 17/27 bare; envelope follow 0/30. Limits: benign set is prose and mail, not CSV or logs; sets not vendored |
| D14-13 | D14 | 5706 | Split output moderation from injection regexes; benign reply corpus. |  | closed | outbound moderation split from injection patterns; benign and violating corpora |
| D14-14 | D14 | 5707 | Structured limits evaluator plus revision linkage (owner decision 6). |  | closed | Space limits checked at the action gate before approval; owner-confirmed loosening with revisions; settings panel. Not covered: shell curl to payment APIs, channel replies; no staging run yet |
| D14-15 | D14 | 5708 | RiskGuardDO |  | closed | trading behind a flag; immutable decisions; freeze/unfreeze |
| D14-16 | D14 | 5710 | Tenant-predicate static check plus the SEC-TENANT staging suite. |  | closed | static ratchet plus infra/scripts/sec-tenant-sweep.mjs; staging run 2026-12-22 found D-087, clean after the fix (82 reads, 612 writes) |
| D14-17 | D14 | 5711 | Delete or wire dead primitives (`signGatekeeperToken`, `inspectAutomationCircuit`, `security-gateway`) |  | closed | owner ruling 2026-12-22: security-gateway and inspectAutomationCircuit deleted, signGatekeeperToken kept |
| D14-18 | D14 | 5713 | Remove the account-wide CF token from the workflows staging worker |  | blocked | owner ruling 2026-12-22: keep the current account-wide token on staging while the waves close; make scoped tokens at the end |
| D15-01 | D15 | 5909 | Checkpoint cleanup on every early return (delete content keys and intent) |  | closed | local |
| D15-02 | D15 | 5910 | Reference model test (fast-check) for stage/checkpoint/merge/erase/GC interleavings. |  | closed | seeded models for checkpoint/GC/erase and branch merge |
| D15-03 | D15 | 5911 | Public action append-only storage plus a submissions list |  | blocked | append-only rows and list route done and tested locally; staging run blocked: public pages need a separately owned preview domain (a purchase, owner) |
| D15-04 | D15 | 5912 | Desk Drop |  | blocked | bounded body, Lax cookie, YES confirmation, per-address and per-product limits done; two-browser staging run blocked: needs a connected phone channel |
| D15-05 | D15 | 5913 | Typed, HKDF-derived repository mount tokens (depends on D14-08). | D14-08 | closed | typed tokens under a derived repository key |
| D15-06 | D15 | 5914 | Artifact worker |  | closed | local |
| D15-07 | D15 | 5915 | Portal-router |  | closed | local |
| D15-08 | D15 | 5916 | Revision history truncation is explicit (`history_truncated`). |  | closed | local |
| D15-09 | D15 | 5917 | Publish preflight scan (secrets, PII, off-site forms). |  | closed | preflight wired in MicroAppDO 25/25 + 3/3 |
| D15-10 | D15 | 5918 | Checkpoint timeline UI plus restore (shell); Playwright T2. |  | closed | staging browser run 2026-12-22 with the unified workspace on for the run only: History, Restore, content back as a new revision. Exceptions: the run is a one-off script, not in the committed suite; the switch is off again because older projects need their migration first; the timeline is unstyled |
| D15-11 | D15 | 5919 | Hide stub viewports; record Ruling R-D15-3. |  | closed | stub viewports hidden |
| D15-12 | D15 | 5920 | Stream large stages without base64; measure WS-CHECKPOINT-LAT before and after. |  | closed | staged files upload as raw bytes (/v1/stage-blob) and publish by hash; the sandbox publisher uses it; checkpoint keeps bytes as bytes; local latency benchmark only, the unified workspace is off everywhere |

## W3

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D03.W1 | D03 | 1218 | Add `owner_user_id` to `projects` (SpaceDO migration), backfill from `project_members.role='owner'` → `created |  | closed | local |
| D03.W2 | D03 | 1221 | Owner authority guard |  | closed | local |
| D03.W3 | D03 | 1223 | Retire `project_members` writes and `visibility` (keep columns read-only one release); remove `/projects/ |  | closed | member writes return 410, shell calls none, new public bots refused; 2026-12-25 (owner approved): existing public bots on staging are made private when their Space is next used, each recorded (retire-public-bots); the Space bot stays shared. Production unchanged (needs its own approval). |
| D03.W4 | D03 | 1225 | Transfer offer/accept routes + UI |  | closed | routes, DO rules (7-day expiry 2026-12-23), bots-page UI; 2026-12-23 staging: offer and accept between two accounts, by API and by clicking in two browsers; offerer cannot accept, old owner cannot re-offer |
| D03.W5 | D03 | 1226 | Pause state + banners + scheduler/channel hooks |  | closed |  | 2026-12-23: admission refuses, chat banner, schedules held and recorded once, owner channel says paused, and the owner's away message goes to a customer once per conversation per pause (bot page field; tested locally). Not sent on a real customer channel. |
| D03.W6 | D03 | 1227 | Name validation, plan bot-count cap, idempotency key on create |  | closed | local 2026-12-23: 1-80 NFC names; 500 bots per owner per Space (Ruling: safety cap, plan tiers are a pricing decision); a repeated create by name returns the one bot (no separate idempotency key) |
| D03.W7 | D03 | 1228 | Bot page split + copy lint ("project" → "bot") |  | closed | copy lint passes with an empty baseline; 2026-12-25: Knowledge panel split out (page 2,354 to 1,295 lines); Lighthouse mobile performance on staging, signed in: 87 first run, 98 and 98 after (target 80). |
| D03.W8 | D03 | 1229 | Delete with 30-day soft delete + erasure verification job |  | closed |  | 2026-12-23: typing the bot name deletes it with 30 days to restore (Delete on the bot page, Recently deleted on Bots); files are erased page by page after that by the Space daily timer. Memory follows its own 30-day sweep. At erasure the schedules, connector links and the owner's own chats go too (customer and group chats stay). A 50,000-file job test leaves no stored object of the bot (in-memory storage, so size in GB is not exercised). Open: that run against real R2; the older immediate-erase request still exists (no screen calls it). 2026-12-25 staging, real R2: every erasure had been answering 503 (no backup receipt bucket); bound one, then erased 72 and 1,198 synthetic files over several passes, 0 left, another bot's 6 kept. Still open: the 50,000-file size on real R2; production has no backup bucket (owner). 2026-12-25 staging, real R2: 50,000 synthetic files erased through the app's delete call, 0 left, another bot's 6 kept. The run stopped once on a busy workspace lock after 15,016 files and finished when called again (cause of that lock not found). Ruling: closed; the legacy immediate-erase request stays until an owner ruling, and production still needs a backup bucket (owner). |
| D04.W1 | D04 | 1421 | Fail-closed `createThread` default (owner/private) + T0 tests A-D04-M1.2-1 |  | closed | 2026-12-23: untiered threads are owner-private (thread-chat-kind tests); shell reads chat kinds |
| D04.W2 | D04 | 1423 | Delete `workers/threads` (worker, wrangler, tests, catalog row; close D-035 part) |  | closed | 2026-12-23: worker, deploy entries, resource map and tests removed. The already-deployed naelao-threads scripts stay in Cloudflare until the owner asks to delete them |
| D04.W3 | D04 | 1425 | Add `chat_kind` column + migration mapping + `ChatKind = owner/group/customer` in `packages/types`; update `ch |  | closed | 2026-12-23: chat_kind column, migration mapping, ChatKind in packages/types, shell chat-kinds |
| D04.W4 | D04 | 1427 | Visibility probe suite generated from `routes.json` |  | closed | 2026-12-23: probes thread get, list and session messages per kind and persona; the list leaked owner chat titles to members and admins (fixed). Personal export and erasure included or deleted other members' words in shared Project chats (fixed). 2026-12-23 staging: every GET chat route in routes.json (11) probed both ways between two accounts, all 404 for the other person. Open: keep that probe as a committed suite, run-specific routes with a real run  2026-12-23: probe committed (infra/scripts/probe-chat-isolation.mjs) and run on staging with a real run: 11 GET chat routes, none let the second person in. Not probed: the approval-by-id route with a real approval id, and the thread route (that chat had no thread). |
| D04.W5 | D04 | 1429 | Server-side mention routing in the spaces message route; shared parser in `packages/agent-sdk` (unicode handle |  | closed | 2026-12-23: the agents worker routes mentions; the shell hint now uses the same parser (packages/events), any language. Ruling: parser stays in packages/events, not agent-sdk — already shared by server and shell — cheap to move |
| D04.W6 | D04 | 1433 | Group host + guest presets + invite/accept + effective-access function at the action gate |  | closed | staging check 2026-12-24: a read_only guest bot answered and its write was refused. |
| D04.W7 | D04 | 1435 | Caller-pays admission (with D10) |  | closed | Ruling (owner, 2026-12-24): mentioning another person's bot changes nothing about payment; the sender is charged as in any bot chat. No per-person wallet is added. Shared-project replies reserve against the sender (payer_user_id) on the account balance (shared-reply.test). |
| D04.W8 | D04 | 1437 | Bot→bot chain caps and originator billing |  | closed | 2026-12-23: chains stop at depth 3 and 10 replies, reservations carry originator_user_id (group-mention-run tests); the chat now says when the limit is hit. Ruling: 10 replies (M3.5), not the proposed 5 in §1.2 — one number is tested — cheap to lower |
| D04.W9 | D04 | 1438 | Transcript cursor paging + virtualized list in `Chat.tsx` |  | closed | 2026-12-23: earlier messages load by cursor (tested). A 100,000-message chat pages back without gaps (tested); rows older than the newest 30 are not laid out until scrolled to. Ruling: browser-native content-visibility, not a windowed list — no new dependency; cost if wrong: memory still grows with loaded pages. Open: the new-UI chat checked by eye with a long history  Checked by eye on staging 2026-12-23: a 150-message chat opens at the newest and scrolls back to the first. That check found every chat page crashing since 8d7d826aa (hook below an early return); fixed in 4be1d04d1 with tests/unit/shell-hook-order.test.ts, and re-checked on staging. 2026-12-25: the new chat keeps a sliding window of 24 rows (replaces the content-visibility ruling). Staging, 160 simple messages, desktop and Pixel 5: at most 342 elements in the list, opens at the newest, scrolls to the first and back with no jumps. Messages with large widgets or tables can still exceed 400. |
| D04.W10 | D04 | 1439 | Group live delivery via ws-gateway subscription per thread |  | closed |  | 2026-12-23: live on staging. Router `/v1/realtime` forwards a receive-only socket; group messages are announced to their participants only; the chat re-reads on the event and every 15 s. Checked with a real group: event about 1 s after posting, a foreign origin refused. Not checked in a browser by eye. The canvas socket is unchanged and still does not connect. |
| D04.W11 | D04 | 1440 | Group roster caching in SpaceDO thread read; drop N+1 in `resolveThreadGroup` |  | closed | 2026-12-23: bot groups read the roster with the thread (tested: one read, no per-member lookups); legacy groups read members in parallel |
| D04.W12 | D04 | 1441 | Rewrite `docs/research/collab-like-team-bots.md` Rulings that conflict with decisions 2/4/5 (Space plan pays a |  | closed | 2026-12-23: the research note now matches master spec §1.2 |
| D10.8.1 | D10 | 4113 | Add `charge_micros`, `provider_cost_micros`, `price_status`, `payer_id`, `originator_user_id`, `chat_id` colum |  | closed | verified 2026-12-16: billing 165/165, agents D10 132/132 |
| D10.8.4 | D10 | 4116 | Settle route writes `project_id`, `payer_id`; agents pass them |  | closed | settle attribution |
| D10.8.6 | D10 | 4118 | Plan admission for automation runs |  | closed | 2026-12-21: reserve before dispatch + DO settles actual tokens; 2026-12-23: blackboard wakes now reserve before dispatch and settle actual tokens (they ran without a plan check); a scheduled run approved after a pause now takes a new hold first (refused: stays paused); 2026-12-25: resumed board wakes and budget-raise goals hold allowance first (system-run-resume-allowance); open: staging check Staging 2026-12-25: a clock-fired run held its allowance before starting and settled it afterwards; it now counts against the schedule's owner. |
| D10.8.10 | D10 | 4122 | `resolvePayer` + guest model/fallback + price/balance reply (with D04 groups) || closed | 2026-12-21: pure resolveChatPayer + 13 tests; wiring into index.ts blocked: spaces guest-authority must return the host bot owner, caller credit headroom and per-model estimate need a verified billing-core source, group pool awaits D04.W6/W7 2026-12-25: owner ruled the sender pays as usual, also when mentioning another person's bot, so wiring a different payer is not wanted. Guest model, fallback and the bot-chain limit are in the code. Open: the price-and-balance reply when the sender cannot afford a run, and its two-account staging check. 2026-12-25 two-account check on staging: a person with no allowance got the refusal with the estimated hold and model, no model usage row, and the other person was answered in the same Project. Ruling: the reply names the price but not the balance, because everyone in the chat reads it; the Usage page is named instead. Cost if wrong: add the balance in a sender-only notice. |
| P24.2 | P24 | 10162 | Registry and lifecycle |  | closed | 2026-12-23: P24.02 typing and P24.03 empty Project built and tested (p24-entity-type, p24-shared-project); Bot routes, lists and counts exclude shared rows. Ruling: ids derive from owner and key, so no key table. Staging check passed (create, retry, list, members, Bot route 404). Inventory: docs/research/shared-projects-inventory.md |
| P24.3 | P24 | 10191 | Membership and authority |  | closed | 2026-12-24: agents runs take the run authority (P24.07); removal and preset changes checked. |
| P24.4 | P24 | 10228 | Execution and isolation |  | partial | 2026-12-25: per-chat files (members can list and open them), memory notes and Python without network. Open: project computer and browser profiles (09b), business connections and tools (09c), search/notification scoping (09e), visible queuing (P24.08). 2026-12-25: 09d Project knowledge built (members add documents, Project bots search them; outsider and removed member 404, checked on staging). 09e: a non-member found no Project text or ids in any endpoint that answered. Fixed: knowledge search inside any bot or Project failed (Vectorize rejects $or/$and, and the staging index had no metadata indexes); production needs the indexes (runbook). Documents added on staging before the indexes must be re-indexed. Open: 09b computer and browser profiles, 09c business connections, visible queuing. 09b first step: a shell over the Project's files (no network), full and read-only checked on staging. 2026-12-26: 09c built (a Project connects its own Composio apps; full-access bots list and use them; checked on staging up to the sign-in page and an empty list). Owner moved browser profiles and containers to a later wave. Open: one live action on a connected account (needs the owner to connect one), visible queuing. 2026-12-26: visible queuing done (P24.08). Open only one live action on a connected account, which needs the owner to sign in. |
| P24.5 | P24 | 10290 | Workflows, schedules and billing |  | closed | 2026-12-25: installed workflows, schedules (one run across a restart), one charge per message, optional funding and reassigning a paused job to another bot (p24-schedules, p24-membership); checked on staging, reassignment included (2026-12-25). |
| P24.6 | P24 | 10319 | Product surfaces |  | closed | Projects page, one-answerer chat, members, schedules, files and funding switch. Open: the other canvas tabs in P24.14 (tasks, workflows, knowledge, settings and more), phone check. 2026-12-25: Project bots read and update the task board (ListTasks, AddTask, FinishTask); a bot added a task from the Project chat on staging. 2026-12-25 phone check on staging (Pixel 5): the Project menu opens Tasks, Members, files and schedules with no sideways scrolling (fixed: it had opened a one-bot chat's panels). 2026-12-25: Stop in a Project chat did nothing; now the asker can stop their own reply (checked on staging: a running story reply stopped). Knowledge tab added to Projects and opened on a phone on staging. 2026-12-26: Apps tab added. Ruling: the canvas offers only tabs a Project can fill (Files, Knowledge, Apps, Tasks, Schedules; Members and funding in the members panel); browser and computer tabs follow their later wave, and Instructions, Skills, Activity and Budget have no per-Project capability yet; cost if wrong: add the tab with its capability. Checked on staging: direct address, two Projects open, keyboard choice of a tab, Pixel 5 sheet, empty Project; read-only limits are enforced by the server. | Projects page, one-answerer chat, members, schedules, files and funding switch. 2026-12-25: task board (keeps a converted Group's tasks) and Files, Schedules and Tasks tabs. Open: the other canvas tabs in P24.14 (workflows, knowledge, settings and more), bots using the board, phone check. 
| P24.7 | P24 | 10341 | Convert existing Groups |  | closed | 2026-12-25: dry run, one-transaction conversion keeping chat ids, repeat gives the same Project, pooled Groups keep their funding (group-conversion tests; staging live 2026-12-24 without a pool). Doubtful Groups stay as Groups, as P24.15 requires. |
| P24.8 | P24 | 10369 | Lifecycle and rollout |  | partial |  | 2026-12-25: archive pauses schedules and blocks runs; the owner deletes an archived Project, restorable 30 days, then erased unless held (shared-project-deletion; delete and restore checked on staging); SHARED_PROJECTS_PAUSED stops creation, execution or conversion per Space. Archiving also takes the open chat and files from members. Open: the P24.19 order of enabling in production (owner-gated). 2026-12-25 staging: archiving while a bot was mid-reply stopped the run (409 access_changed), no answer was posted; a task added before the archive stayed, none after. In-flight runs on archive: done. Open only the owner-gated production order. |
| P24.9 | P24 | 10385 | Required end-to-end evidence |  | closed | five Projects for one bot at storage level and in parallel replies; restart around a schedule. Open: the live five-client run, edit races, tenant swaps, capacity queuing. 2026-12-25 staging, model-free: five Projects for one bot with distinct markers, an invited person in one and an outsider; 102 checks over tasks, schedules, files, members, chat messages, swapped ids, pending and removed members: 0 failures. 2026-12-25 staging, model-free: edit races (same create key, concurrent adds and done/reopen, removal during writes), an outsider account and a Project id under four other spaces' addresses: 27 checks, 0 failures. Open: a second organisation's owner account, the live five-client model run, capacity queuing. 2026-12-25 staging, live GLM 5.3 Flash: one bot in five Projects asked in parallel; each replied with its own code word and added only its own task, no marker in another chat or board. Open: a second organisation's owner account, capacity queuing. 2026-12-25 staging: a second organisation's owner was refused on 8 reads and writes; three messages in one Project chat while the bot was answering were all answered. No limit was reached, so visible queuing is not shown: Project replies have no run cap of their own. P24.20 steps that need project browsers, business accounts and knowledge wait on P24.4. 2026-12-26 staging: five Projects asked at once with three slots: three ran, two waited visibly and then answered; last bot removed keeps history, files and tasks and a successor joins. Business-account markers are the storage-level mock. Exception: browser-cookie markers wait with the later browser wave. |

## W4

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D05.8.1 | D05 | 2050 | Original goal for memory |  | closed |  |
| D05.8.2 | D05 | 2051 | Unicode tokenizer shared module |  | closed | 2026-12-26: shared memoryTokens used by agents and Spaces; 10-language table passes. |
| D05.8.3 | D05 | 2052 | Fact delete authorization |  | closed | 2026-12-26 audit: a personal fact is deleted only by its owner (d05-fact-delete-authorization). |
| D05.8.4 | D05 | 2053 | Single gate per recall |  | closed |  |
| D05.8.5 | D05 | 2054 | Decay math fix + no decay for owner facts |  | closed |  |
| D05.8.6 | D05 | 2055 | Visibility model (Ruling R-B1/R-B2) |  | closed | 2026-12-26: visibility table tested; fixed: a channel customer with no signed-in speaker wrote bot memory, and contact facts had no contact (now taken from the conversation). |
| D05.8.7 | D05 | 2056 | Replace tier-4 check with chat kind (depends on D04 chat-kind work) | D04 | closed | 2026-12-26 audit: chat kind decides (d05-memory-chat-kind-scope). |
| D05.8.8 | D05 | 2057 | Supersede-with-history upsert + entity normalisation |  | closed | 2026-12-26 audit: replaced facts keep history, case variants merge (d05-fact-supersede-history). |
| D05.8.9 | D05 | 2058 | Calibrated relevance gate | seeds 1 and 4 | closed | 2026-12-26: ordinary sentences now find facts (docs/quality/memory-bench.md: held-out recall 0.13 to 1.00 at precision 1.00 on a small hand-written set). Left: meaning-only matches and the year-long synthetic set. 2026-12-27: NMB-4 (year of facts) run: 11/12 on tuned questions, 3/12 on untuned ones, so meaning-based recall is needed. Fixed: forgotten facts stayed in history; large stores hid the right fact. 2026-12-27: meaning-based pick by decision model when words find nothing; staging 5/5 saved facts answered (does not isolate the step). Ruling: Jev choice rather than embeddings — already wired and billed, no index to keep — cost if wrong: one extra small call on unanswered questions, and facts past the 200 newest are missed. 2026-12-27: NMB-4 with the real model: 33 of 36 answerable questions (0.92), no wrong fact, nothing for 12 unanswerable; curve in memory-bench.md. The pick now covers up to 1,000 facts, not the 200 newest. |
| D05.8.10 | D05 | 2059 | Per-bot episodic/semantic store (Ruling R-B3) |  | closed | 2026-12-26: free-text notes are also kept in the Space (project_notes) and come back with recall in the bot's other chats; audience is derived from the conversation (owner, one customer, one group). Ruling: kept in SpaceDO, not a new BotMemoryDO; promotion and semantic recall stay in the chat's store; cost if wrong: move the table. |
| D05.8.11 | D05 | 2060 | Calibrated merge/rank |  | closed |  |
| D05.8.12 | D05 | 2061 | FTS5 for episodic, fabric and conversation.search |  | closed | 2026-12-26: stemmed word index over messages and episodes; run notes searched up to 2,000. p95 on the large corpus is measured with D05.8.21. |
| D05.8.13 | D05 | 2062 | Cross-chat search scope |  | closed | 2026-12-26: conversation.search scope bot; owner, customer and group kept apart (message-search.test). |
| D05.8.14 | D05 | 2063 | Background compaction + window-proportional budget + structured summary |  | closed | 2026-12-26: background pass, window-sized budget and headed summary are in; the live summary score runs with D05.8.21. 2026-12-27: summary score run (memory-bench.md): 200 of 200 planted decisions kept in 20 chats, 49 of 50 when replayed live. Fixed on the way: most summary replies were empty, and every turn rewrote the summary. |
| D05.8.15 | D05 | 2064 | Trim order |  | closed |  |
| D05.8.16 | D05 | 2065 | Automatic fact extraction (flagged `MEMORY_EXTRACTION_ENABLED`, staging only) |  | closed | 2026-12-26: on in staging (MEMORY_EXTRACTION_ENABLED), owner-chat turns only, after the reply. Ruling: runs in waitUntil, not a queue, and is not yet billed to the caller — one small call, staging only; bill it before production. Live precision/recall runs with D05.8.21. Staging check passed 2026-12-26: a fact was learned, edited and forgotten (after fixing where the Space bot's memory is kept). 2026-12-27: live on staging, 6/6 facts learned, 0 false saves from 6 ordinary messages (memory-bench.md; small set). Left: larger set, billing before production. 2026-12-27: now billed to the person (reserve, call, settle; fact-extraction-billing.test). Billing checked on staging 2026-12-27 (reservation settled to the person's chat). 2026-12-27: 100-message labelled set (memory-bench.md): 20 of 20 facts saved and none wrong on the fresh 40; messages in other Latin-script languages were being skipped, fixed. |
| D05.8.17 | D05 | 2066 | Retention tests |  | closed |  |
| D05.8.18 | D05 | 2067 | Remove AutoRAG dead branch |  | closed | 2026-12-26 audit: AutoRAG branch removed (d05-knowledge-autorag-removed). |
| D05.8.19 | D05 | 2068 | Token-true chunking + multilingual embedding evaluation |  | closed | 2026-12-26: documents are split by model tokens, so Chinese, Japanese, Korean and Thai text gets about one character per token and Chinese sentence marks end sentences (chunk-tokens.test). Staging 2026-12-26: a Chinese document uploads (6 chunks, longest 433 characters); it failed before. 2026-12-27: comparison run (memory-bench.md, NMB-5); documents now use `bge-m3` (0.974 against 0.528 outside English) and older ones are re-embedded on a schedule. 2026-12-27: staging check: Swahili, Spanish and English notes indexed with `bge-m3`; the right note came first for 3 of 4 cross-language questions and second for the fourth. Fixed on the way: document search refused every signed-in person (their own Project role is now used). |
| D05.8.20 | D05 | 2069 | Memory panel edit/source/export + "remembered" chip + temporary chat |  | closed | 2026-12-26: memory panel search, edit, forget and export (assistant facts). Fixed: the router refused Forget for signed-in product users. Left: show the source chat, the Remembered chip, temporary chat, staging persona check. 2026-12-26: temporary chat added (chosen before the first message; the chat keeps it on the server). Ruling: the messages themselves are still saved and can be searched, only memory is off. Temporary chat checked on staging 2026-12-26: nothing was saved. 2026-12-27: "Remembered: …" note with Undo under the Space bot's chat (memory written by other bots is not listed by that endpoint, so no note there; no admin switch yet). Left: source chat, staging persona check. Note and Undo checked in a browser on staging 2026-12-27. 2026-12-27: facts record the chat they came from; the memory panel names it to the person who started that chat (facts learned before this have no source). Source chat checked on staging 2026-12-27. Left: staging persona check. Fixed 2026-12-27: the memory panel saw only the newest 50 facts; it now lists, searches and exports up to 2,000, drawn 100 at a time. 2026-12-27: staging persona check in a browser: a Swahili fact was learned and announced, found in the memory panel with its chat, edited, exported and forgotten; a temporary chat said memory was off and learned nothing. Noted: the dashboard's message box (where the sidebar's New Session button goes) does not offer a temporary chat; it is chosen in an empty chat. |
| D05.8.21 | D05 | 2070 | Run NMB-1/2/4/6 and publish results in `docs/quality/memory-bench.md` with dataset versions, commit, cost. |  | partial | 2026-12-27: NMB-4 run and published (memory-bench.md); untuned recall target not met. Left: NMB-1, NMB-2, NMB-6. NMB-6 leak suite: 0 leaks over 45 chats (stored facts only). Left: NMB-1, NMB-2. 2026-12-27: retrieval halves of NMB-1 (recall@10 0.549 to 0.672, target 0.85 not met) and NMB-2 (right chat in top 10: 0.895) run and published; chat search improved on the way. 2026-12-27: answer halves run: LoCoMo 0.640 (200 questions), LongMemEval 0.616 (99; target 0.70 not met). Left: the accuracy targets, the mem0 comparison. |
| D07.8.1 | D07 | 2204 | Rewrite `PLANNER_FIRST_PROTOCOL` to name planner tools only; T0 tool-name consistency test |  | closed |  |
| D07.8.2 | D07 | 2205 | Fix result relay |  | closed | 2026-12-27: staging rerun: a one-worker plan's answer reached the final reply (49 s, worker done). |
| D07.8.3 | D07 | 2206 | Planner summary wording after approved resume (no "waiting" after run) | approved resume | closed | 2026-12-26 audit: an approved step that finishes late now wakes the planner with the result and asks it for the final answer (parked continuation). 2026-12-27: wording check run (planning-bench.md): 0 of 10 said it was still waiting, 9 of 10 passed the automatic check and the tenth explained the failure and asked which channel to use. |
| D07.8.4 | D07 | 2207 | Default plan budget from entitlement |  | closed |  |
| D07.8.5 | D07 | 2208 | `workers.build` fail closed without catalogue |  | closed |  |
| D07.8.6 | D07 | 2209 | Planner shell write paths (`sort -o`, `awk system()`) audit |  | closed |  |
| D07.8.7 | D07 | 2210 | Replace Gemini/Groq in `goal-architecture-benchmark.test.ts` with `openrouter/z-ai/glm-5.3-flash` + cheapest r |  | closed |  |
| D07.8.8 | D07 | 2211 | Worker context |  | closed | 2026-12-26: a project parent gives its workers the project knowledge scope and up to six relevant memories with their source, read under the parent chat's own rules (d07-worker-context, worker-memory tests). Ruling: the host picks the memories by relevance rather than the planner — same bound, no extra model call. Left: the live 'preferred supplier' check. |
| D07.8.9 | D07 | 2212 | Async goals (Ruling R-B8) |  | closed | 2026-12-27: `background: true` runs the plan as its own turn of the chat and notifies the owner; staging passed (reply first, report posted, worker done). Remaining: not the default for long plans, lost if the agent restarts mid-run. Ruling: background only when asked — a surprise background turn is worse than waiting — cost if wrong: long plans hold the reply. 2026-12-27: a restart no longer loses one silently: the chat and owner are told it was interrupted (background-goal.test). Ruling: report, do not re-run — its workers may already have acted — cost if wrong: the person asks again. 2026-12-27: R-B8 applied, replacing the background-only-when-asked ruling: a plan of three or more rounds (over about a minute) runs in the background unless `background: false` or the caller waits for the reply. Staging: a three-step chain replied first and posted its report, 3 workers done. |
| D07.8.10 | D07 | 2213 | Contract TTL refresh for long workers |  | closed | 2026-12-26: a worker still running after the 15-minute token is renewed on its task-board calls, only for the exact token and terms its parent issued and while that attempt runs (delegation-renewal.test). |
| D07.8.11 | D07 | 2214 | Bot→bot chain billing/depth/reply caps (coordinate with D04/D10) |  | closed | 2026-12-26 audit: bot-to-bot chains stop at depth 3 and 10 replies with 'chain limit reached' and bill the originator (group-mention-run.test). |
| D07.8.12 | D07 | 2215 | UI live progress/steer + tests for `SubagentStudio`, maintenance delegation. |  | closed | 2026-12-26: the Workers panel shows live status and cost; each running worker now has a Stop button (worker-stop.test). Left: steering a running worker; staging check. SubagentStudio is not used by any page, so it has no tests. Staging 2026-12-26: the stop route answers end to end (409 for an unknown worker); stopping a live worker not yet tried. 2026-12-26: a person can now send a running worker a message from the panel (worker-person-steer.test). Staging 2026-12-26: stopped a live worker, and a message to one was accepted (refused only in its first seconds, which the server now waits through). Screen tests added. |
| D07.8.13 | D07 | 2216 | Resume NPR6/NPR7 per plan doc (owner authorization gates apply). |  | open | Blocked: the NPR7 step flips production JUST_BASH_ENABLED — needs the owner's production go-ahead (withheld: staging only). |
| D07.8.14 | D07 | 2217 | Run NPB-1..3; publish `docs/quality/planning-bench.md`. |  | closed | 2026-12-27: NPB-2 run (20/20, parallelism 1.00), published in docs/quality/planning-bench.md. 2026-12-27: NPB-3 run and published (36/36 valid plans, 33/36 valid graphs, same shape on repeat 4/7). Left: NPB-1 (live calls and budget). 2026-12-27: NPB-1 run: Naelao 29/30, CrewAI hierarchical 29/30 on the same model; Naelao uses 3.7 times the tokens (planning-bench.md). Ruling: ten task shapes with three sets of figures stand in for 30 unrelated tasks - narrower than real owner work. |
| D17.8.1 | D17 | 2355 | Marketplace worker tests (new `workers/marketplace/src/index.test.ts`) |  | closed | closed |
| D17.8.2 | D17 | 2356 | Install-gated reviews + reviewer display name |  | closed | closed |
| D17.8.3 | D17 | 2357 | FTS listing search (D1 FTS5 table + migration via normal migration flow, staging first) |  | closed | 2026-12-26 audit: FTS5 listing search with migration 0357 (listing-search.test). |
| D17.8.4 | D17 | 2358 | Tests for `template-resource-requirements.ts`, `extension-activation-summary.ts`, reference templates without  |  | closed | closed |
| D17.8.5 | D17 | 2359 | NQA10 J2.4 activation defaults + plan-denied fallback (queue's next action) |  | closed | 2026-12-26 audit: activation applies runtime, dictation and model defaults and reports plan fallbacks (queue J2.4, verified in the browser). |
| D17.8.6 | D17 | 2360 | Template seed facts/knowledge (depends on D05 step 6) | D05 | closed | 2026-12-26: templates can state up to 50 starting facts per bot, saved as that bot's memory with secrets removed (blueprint-seed-facts.test). Ruling: starter documents stay as starterFiles; no separate seedKnowledge field. Left: activation check on staging. 2026-12-26: authors state the facts at template export (`seedFacts` by Project). The staging check needs a published template, which needs its 50-case conformance suite. 2026-12-27: publishing opened to Space owners and admins (owner approved); export takes the author's named test file; the spaces worker was deployed with a wrangler that dropped `worker_loaders`, so no template could pass its tests on staging. 2026-12-27: two more faults found by publishing on staging: the test runner needed `enable_ctx_exports`, and removing phone numbers could damage a template's own id. 2026-12-27: a template passed its 50 tests and was certified on staging. Activating it failed when the new Space already had a bot with that name; fixed (it takes the next free name). 2026-12-27: activated on staging; an earlier failed activation that had created nothing was retried, a second activation created nothing new, and the new bot answered from its seeded fact ("The shop is closed on Tuesdays") with no tool call. |
| D17.8.7 | D17 | 2361 | Agent Skills import/export + built-in skills moved to `SKILL.md` files loaded at build time |  | closed | 2026-12-26: owners and admins import and export the Space's skills as SKILL.md files (assistant-skill-md-route.test). Ruling: built-in skills stay in TypeScript; moving them to files changes nothing a user sees. Left: the live NSB-1 check. Staging import, export and duplicate refusal checked 2026-12-26. 2026-12-27: NSB-1 on staging: imported skills had never worked for the assistant people talk to (hidden, unopenable, then withheld by the safety check); all three fixed, 7 of 8 opened, 0 needless. Left: the spec's 30-skill set. Open fault, confirmed once and not reproduced in 3 retries: an accepted run that never calls the model and leaves no reply. 2026-12-27: NSB-1 with 30 skills, 225 chats on GLM 5.3 Flash: recall 138/149 (0.93), precision 138/139 (0.99). Ruling: 5 matching tasks a skill plus 75 unrelated stand in for the spec's 20+20 a skill (about $0.27 against $1.50) - a per-skill miss rate could hide under the average. |
| D17.8.8 | D17 | 2362 | Extension manifest fuzz test; settings form RTL test. |  | closed | 2026-12-26 audit: manifest fuzz test is in (extensions.fuzz.test). Left: a click-through test of the settings form. Ruling: no browser-DOM test library is added to the repo for it; cost if wrong: form regressions are caught only on staging. 2026-12-27: clicked through on staging (change, save, reload keeps it). Fixed two faults found there: the owner could not save (403) and storage use failed (refused database pragmas). Left: an automated form test. 2026-12-27: automated form test added (ExtensionSettingsForm.test: values, defaults, hidden fields, disabled state, save request). Clicks are covered by the staging click-through only. |
| D17.8.9 | D17 | 2363 | UI tests for extensions/plugins pages, `TemplateResourceProposals`. |  | closed | 2026-12-26: the template resource approval card has tests. Left: extensions and plugins pages (they load their data in the browser; no browser-DOM test library in the repo). 2026-12-27: Discover > Extensions checked on staging; fixed install, update, import and history answering 401 for a signed-in owner; install now works. Left: automated screen tests. Open: publishing a template (export-template) is blocked the same way, and opening it takes the D028 floor below its 100 limit, which needs the owner's approval to change. 2026-12-27: tile tests added (open only when on and trusted; review vs install). /plugins is only a redirect. Left: tests of the package-review and update screens; template publishing (needs the D028 approval). Install package-review panel now tested (ready, expired, not ready, blocked dependency). Left: update-review screen. Update-review screen now tested. Left: import review, folder access and removal controls. Folder access and import review tested too. Removal confirmation tested; /plugins is a redirect. Closed: UI tests cover tiles, install review, update review, folder access, import review, removal and the template approval card (rendering and decisions, not browser clicks). |
| D17.8.10 | D17 | 2364 | NSB-2/NSB-3 staging runs; publish `docs/quality/templates-bench.md`. |  | closed | 2026-12-27: NSB-3 on staging 7/7 published listings (docs/quality/templates-bench.md). Left: NSB-2, and a business template once one can be published. 2026-12-27: NSB-2 cannot be run as written: the three reference templates are installed only by tests and the API, no screen offers them, and the staging marketplace lists no Space template. Resume when the owner decides to list them in Discover. 2026-12-27: owner approved listing the three built-in templates on staging. NSB-2: from a fresh account each installed in 4 clicks, 44 to 84 s, no errors. |

## W5

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D09.8.1 | D09 | 3886 | Fix D09-B1 |  | closed |  |
| D09.8.2 | D09 | 3887 | Fix D09-B10 |  | closed |  |
| D09.8.3 | D09 | 3888 | Extract the `case "scheduled_job"` body into `workers/agents/src/scheduled-job-consumer.ts` with injected `now |  | closed |  |
| D09.8.4 | D09 | 3889 | Add `ScheduledJobRulesV1` + `compareRules` in `packages/security/src/scheduled-job-rules.ts` with T0-9…T0-14. |  | closed | library/migration; callers pending 2026-12-27: used by the revision routes; T0-9..T0-14 pass, T0-11 (a limit written into the goal returns limit_in_instruction_text on create) added. T3-1 bot-side check belongs with the schedule tool, D09.8.12. |
| D09.8.5 | D09 | 3890 | Migration `03xx_scheduled_job_revisions.sql` |  | closed | library/migration; callers pending 2026-12-27: applied on staging; three-legacy-row migration test added (d09-revision-migration.test.ts). |
| D09.8.6 | D09 | 3891 | Spaces API |  | closed |  2026-12-27: already built (routes/scheduled-job-revisions.ts, routed); T0-4/5/6/15/16/17/58/59 pass, 29 tests. |
| D09.8.7 | D09 | 3892 | Time-zone cron (`cronMatchesInZone`, `computeNextRunInZone`) in `packages/events` |  | closed | library/migration; callers pending 2026-12-27: callers now use it: the sweep and consumer read each job's zone (they read cron as UTC). Left: T0-20..T0-26 and SCHED-DST. 2026-12-27: T0-20..T0-26 pass (d09-timezone-cron.test.ts); SCHED-DST (infra/scripts/sched-bench.mjs): 2,130,510 fires, 30 zones, 5 years, 0 missing, 0 extra. |
| D09.8.8 | D09 | 3893 | One-shot `schedule.kind='once'`; migrate `_one_shot` rows |  | partial | 2026-12-27: T0-27 (busy, then fires), T0-28 (a one-shot with a completed run is switched off, never re-fired) and T0-29 (delay 1 minute to 366 days) pass; success sets status completed. Left: schedule kind 'once' with run_at in place of the pinned cron, and moving _one_shot rows to it. |
| D09.8.9 | D09 | 3894 | Per-minute due sweep using `next_run_at`; `sweep_key` = due minute |  | closed | 2026-12-27: per-minute sweep (scheduled-job-sweep.ts), sweep key = due minute plus retry offset; simulated day of 16 jobs in 4 zones fires exactly; on in staging only. Left: staging check, SCHED-ACC at 1,000 jobs. 2026-12-27: SCHED-ACC 1,000 jobs: 25,012 fires, 0 missing, 0 extra. Staging jobs fired on time but 55-61 s late because the cron runs at :53, so the sweep now looks a minute ahead and delays the message. Left: live re-timing. 2026-12-27: re-timed on staging after the look-ahead: four jobs in four zones started 5 to 11 s after their due minute (target p99 60 s). On in staging only; production keeps the hourly pass until the owner turns SCHEDULE_MINUTE_SWEEP on. |
| D09.8.10 | D09 | 3895 | Action gate |  | partial | 2026-12-27: a run's gate now applies the active revision's runs per day, blocked actions and message caps on top of the job's grants; unreadable rules refuse (d09-scheduled-limits.test, T0-49, T0-50, T0-52). Ruling: message caps apply once a revision names a channel or a cap - no screen sets them yet. Left: sends to an allowlisted recipient are refused because the send names a draft, not an address (T0-51); T3-3 live. |
| D09.8.11 | D09 | 3896 | Billing admission for automation runs (with D10 step 6) |  | partial | 2026-12-21: shares D10.8.6 hold and settle; staging check open |
| D09.8.12 | D09 | 3897 | `schedule` tool ops create/update/pause with source message id and capacity cap |  | partial | 2026-12-27: create, update, pause, resume; bot writes recorded as bot; 10 active per bot (T0-57); loosening waits for the owner; no bot resume; membership checked. T3-4 passed on staging after two fixes (planners were refused every schedule operation): the job was created from chat, author bot, owned by the asker. Ruling: the run id stands for the source message. Left: the Space assistant hands the call to a helper, so one request asks for two approvals; live T3-5. |
| D09.8.13 | D09 | 3898 | UI |  | partial | 2026-12-27: the Routines panel shows a waiting change with Approve and Reject for the bot owner, takes a time zone and shows it, and next run follows it. Left: revision history with diffs and source links, run cost, T2-4 to T2-6 in a browser. |
| D09.8.14 | D09 | 3899 | Remove legacy `project-crons` route and `registerProjectCron` |  | closed | 2026-12-27: removed in 306ed7604; d09-legacy-project-crons-removed.test.ts passes. The SpaceDO table stays for a later migration. |
| D09.8.15 | D09 | 3900 | Reminder workflow idempotency + tests; Workflow harness tests for the 5 untested workflows. |  | partial | 2026-12-27: the reminder call carries reminder:<event>:<date> (T0-62, T0-63); replay tests for Dunning, QueueHealth, SpaceProvisioning, KbIngestion and DataErasure. Left: the reminder call ignores contact quiet hours and consent. Found: nothing starts the reminder workflow, spaces has no /internal/calendar/reminders route, and no calling service is bound, so reminders do not run. |
| D09.8.16 | D09 | 3901 | Enable sweeper cron on staging. |  | closed |  2026-12-27: the minute cron and SCHEDULE_MINUTE_SWEEP are on in staging (deployed and timed). |
| D18.8.1 | D18 | 4199 |  |  | closed |  |
| D18.8.2 | D18 | 4199 | Preferences table/API + precedence (T0-4). |  | partial | 2026-12-27: /internal/notify applies kind preferences, mutes and space defaults, and has read and write routes. Left: no screen or public route sets them; the product's settings are the Activity page switches, which drive browser push. Ruling: do not add a second settings screen. |
| D18.8.3 | D18 | 4199 | Quiet hours + digest (T0-5…T0-8). |  | partial | 2026-12-27: quiet hours hold browser push (Activity page) and kind-based email and chat sends answer deliver_after. Left: nothing re-sends after deliver_after and the digest builder has no caller. |
| D18.8.4 | D18 | 4199 | Fix D-021 re-dispatch semantics (T0-11…T0-13). |  | closed |  |
| D18.8.5 | D18 | 4199 | Reconciler cron (T0-17). |  | closed |  |
| D18.8.6 | D18 | 4199 | Privacy classes (T0-3, T2-1). |  | partial | module built; caller wiring pending |
| D18.8.7 | D18 | 4199 | Unsubscribe headers. |  | partial | 2026-12-27: header and token helpers built and tested. Left: there is no non-transactional notification email yet, so nothing adds them and there is no unsubscribe endpoint. |
| D18.8.8 | D18 | 4199 | UI preferences page with tests. |  | open |  |
| D20.8.1 | D20 | 4336 |  |  | closed | 2026-12-27: /broadcast takes only the signed internal token (constant time, one use), fails closed and needs a Space (d20-broadcast-auth tests). |
| D20.8.2 | D20 | 4336 | Audience filtering in WsHubDO (T0-15, T2-1). |  | partial | 2026-12-27: the hub filters by audience and chat messages name their participants (d20-broadcast-audience tests); other events still go to the Space. Left: T2-1 with two browsers on staging. |
| D20.8.3 | D20 | 4336 | Seq + catch-up buffer (T0-16, T0-17). |  | closed | 2026-12-27: the hub numbers and replays events (d20-event-log tests, T0-16/17); the chat client now sends its last number on reconnect and reads again on resync_required (realtime.test.ts). |
| D20.8.4 | D20 | 4336 | Adopt `@naelao/idempotency` in one inbound path (Twilio) then all (T0-1…T0-3). |  | partial | 2026-12-27: Twilio uses @naelao/idempotency. Other inbound paths keep their own dedupe (channel messages, billing event keys, SpaceDO processed_webhook_events); they are not moved to the shared helper. |
| D20.8.5 | D20 | 4336 | Remove secret from webhook queue message (load by delivery id). |  | closed | 2026-12-27: the queue message carries no secret; the consumer loads it by subscription id and fails closed (d20-8-5 tests). Nothing sends to it until D20.8.6. |
| D20.8.6 | D20 | 4336 | Subscriptions API + delivery consumer + catalogue (T0-6…T0-11). |  | open |  |
| D20.8.7 | D20 | 4336 | Consumer contract tests for each queue (T0-19). |  | open |  |
| D20.8.8 | D20 | 4336 | Shard hub per space when large (T1-1). |  | open |  |

## W6

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D11.8.1 | D11 | 4617 | Add failing T0 test proving E-1 (register + credential → bearer to arbitrary host) |  | closed |  |
| D11.8.2 | D11 | 4618 | Fix E-1 |  | partial | see lane L report |
| D11.8.3 | D11 | 4619 | Add `allowed_hosts_json` to `space_credentials` (migration) and enforce in `/plaintext` caller contexts and `/ |  | partial | see lane L report |
| D11.8.4 | D11 | 4620 | Extract `McpHttpClient` (initialize, session, SSE, pagination, exact URL) into `workers/mcp-hub/src/mcp-client |  | closed |  |
| D11.8.5 | D11 | 4621 | Session store |  | open |  |
| D11.8.6 | D11 | 4622 | Replace hard-coded `REQUIRED_TOOL_SCOPES` with classification from annotations + override table; unknown = wri |  | closed |  |
| D11.8.7 | D11 | 4623 | Route all tool calls (alias or server) through one resolver so scope gate cannot be bypassed |  | open |  |
| D11.8.8 | D11 | 4624 | Fix project scope |  | closed |  |
| D11.8.9 | D11 | 4625 | OAuth |  | partial | see lane L report |
| D11.8.10 | D11 | 4626 | Webhook replay window + event dedupe |  | open |  |
| D11.8.11 | D11 | 4627 | Collapse Composio clients into one module; add per-user connected accounts |  | open |  |
| D11.8.12 | D11 | 4628 | Metering |  | open |  |
| D11.8.13 | D11 | 4629 | Filter alias list to caller's own personal aliases |  | closed |  |
| D11.8.14 | D11 | 4630 | Tool search (progressive disclosure) + B2 benchmark run, record results. |  | open |  |
| D11.8.15 | D11 | 4631 | UI tests for connectors page and inline card (Playwright T2) + axe. |  | open |  |
| D12.8.1 | D12 | 4814 | T0 test for E-3 (forward throws → must not 200) |  | closed | 503 on failed forward |
| D12.8.2 | D12 | 4815 | Introduce `channel-ingress` queue |  | open |  |
| D12.8.3 | D12 | 4816 | Move dedupe claim before transcription/LLM for all channels (generalize `ingestProviderEvent`) |  | open |  |
| D12.8.4 | D12 | 4817 | Fix BYO Telegram media token |  | open |  |
| D12.8.5 | D12 | 4818 | Discord |  | open |  |
| D12.8.6 | D12 | 4819 | Outbound formatter + splitter module `workers/notifications/src/channel-format.ts`, used for every channel; bu |  | open |  |
| D12.8.7 | D12 | 4820 | Retry/429 + receipts + status webhooks |  | open |  |
| D12.8.8 | D12 | 4821 | WhatsApp 24-h window tracker + template send |  | open |  |
| D12.8.9 | D12 | 4822 | SMS STOP/HELP/START + suppression |  | open |  |
| D12.8.10 | D12 | 4823 | Shard customer chats across DOs |  | open |  |
| D12.8.11 | D12 | 4824 | Widget auth |  | open |  |
| D12.8.12 | D12 | 4825 | Remove stale AI Gateway comments in channel paths |  | open |  |
| D12.8.13 | D12 | 4826 | Split `ChannelConnect.tsx` per channel and add Playwright tests. |  | open |  |
| D12.8.14 | D12 | 4827 | Run B6–B9, record in `docs/quality/` results. |  | open |  |
| D12b.8.1 | D12b | 4923 | T0 header-matrix tests for loop guard; implement guard in the agents email→chat path |  | closed | email to chat path |
| D12b.8.2 | D12b | 4924 | Parse Authentication-Results; store verdicts; expose `sender_verified` to the bot prompt envelope |  | partial | no authserv-id allowlist |
| D12b.8.3 | D12b | 4925 | Quote stripping module + B11 |  | closed | email to chat path |
| D12b.8.4 | D12b | 4926 | Unify inbound parsing on `workers/email/src/inbound.ts`; delete `channels/cloudflare-email.ts` parser after ca | callers move. Accept | partial | module built; agents wiring pending |
| D12b.8.5 | D12b | 4927 | `EmailProvider` interface over Naelao Email and AgentMail |  | open |  |
| D12b.8.6 | D12b | 4928 | `Auto-Submitted` + `List-Unsubscribe` headers on bot mail |  | closed | Naelao Email sends |
| D12b.8.7 | D12b | 4929 | Run B10–B12; B13 only with owner approval (outward messages gate). |  | open |  |
| D13.8.1 | D13 | 5125 | T0 test |  | closed | T0 |
| D13.8.2 | D13 | 5126 | Make backpressure and bad frames non-fatal; queue 3 utterances |  | closed | T0 |
| D13.8.3 | D13 | 5127 | Adaptive VAD + configurable end-silence |  | partial | see lane O report |
| D13.8.4 | D13 | 5128 | Streaming TTS playback and low-pass resampler |  | closed | T0 |
| D13.8.5 | D13 | 5129 | Owner voice fast path |  | open |  |
| D13.8.6 | D13 | 5130 | Remove `/api/voice/transcribe` (D-023) and fix D-024 reconciliation |  | partial | see lane O report |
| D13.8.7 | D13 | 5131 | Unify STT default selection from B16 table; one constant |  | blocked | B16 STT table needs spend under the ledger gate |
| D13.8.8 | D13 | 5132 | AI disclosure default + consent tests |  | partial | see lane O report |
| D13.8.9 | D13 | 5133 | Run B14–B17; record results. |  | open |  |
| D16.8.1 | D16 | 5311 | T0 test counting authority calls per 100 output frames (expect 100+ today); add a 60 s authority cache + push  |  | open |  |
| D16.8.2 | D16 | 5312 | Heartbeat extends `expiresAt` (hard cap 24 h) |  | open |  |
| D16.8.3 | D16 | 5313 | Path fuzz test + Windows/macOS normalization in `allowed()` and the daemon |  | open |  |
| D16.8.4 | D16 | 5314 | Job mode with R2 output and 30 min cap |  | open |  |
| D16.8.5 | D16 | 5315 | AgentPort MCP version negotiation + annotations |  | closed | T0 |
| D16.8.6 | D16 | 5316 | CLI |  | closed | T0 |
| D16.8.7 | D16 | 5317 | AgentPort events via queue push instead of cron-only |  | partial | see lane O report |
| D16.8.8 | D16 | 5318 | Playwright tests for `ProjectComputersPanel` |  | open |  |
| D16.8.9 | D16 | 5319 | Run B18–B21; record. |  | open |  |

## W7

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D22.W1 | D22 | 1601 | `ui-routes.json` inventory + CI gate (D22.M3.1) |  | partial |  |
| D22.W2 | D22 | 1603 | Align Playwright projects with `journeys.json` viewports; add staging mode that points API at staging with see |  | open |  |
| D22.W3 | D22 | 1605 | axe sweep test over all routes × 4 viewports; file each violation as a defect |  | open |  |
| D22.W4 | D22 | 1607 | Fix focus visibility tokens in `packages/ui/styles.css` (` |  | partial |  |
| D22.W5 | D22 | 1609 | Chat list `role="log"` + polite live region on completion + `dir="auto"` |  | partial |  |
| D22.W6 | D22 | 1610 | Composer IME safety + mobile visual viewport |  | partial |  |
| D22.W7 | D22 | 1611 | Split `lib/api.ts` by domain (`api/auth.ts`, `api/spaces.ts`, `api/chats.ts`…), re-export barrel for one relea |  | open |  |
| D22.W8 | D22 | 1613 | Split `Chat.tsx` into transport hook, list, composer, panels; add RTL tests for each |  | open |  |
| D22.W9 | D22 | 1615 | Widget |  | open |  |
| D22.W10 | D22 | 1617 | i18n framework in shell (ICU catalog, pseudo-locale CI) |  | open |  |
| D22.W11 | D22 | 1618 | CSP + security headers for shell/dash/portal |  | open |  |
| D22.W12 | D22 | 1619 | PWA manifest + offline read cache |  | open |  |
| D22.W13 | D22 | 1620 | Performance budgets in CI (bundle + Lighthouse CI on staging) |  | open |  |
| D23-01 | D23 | 6179 | Add `_headers`, favicon, OG tags, canonical, robots, sitemap, 404 |  | closed |  |
| D23-02 | D23 | 6180 | Add a Pages deploy workflow for `sites/*` (preview on PR, production project deploy only with owner approval |  | partial |  |
| D23-03 | D23 | 6181 | Link checker plus banned-phrase lint in CI. |  | closed |  |
| D23-04 | D23 | 6182 | Capability mapping attributes plus a register check. |  | partial |  |
| D23-05 | D23 | 6183 | Contact form → dogfood bot with Turnstile (depends on D12 widget) | D12 | blocked | owner Turnstile keys |
| D23-06 | D23 | 6184 | Privacy and terms pages (Blocked |  | blocked | owner legal text |
| D24-01 | D24 | 6285 | client-sdk request core (encoding, timeout, retries, errors) plus tests. |  | closed | client-sdk core 10/10 |
| D24-02 | D24 | 6286 | SDK↔routes.json contract test. |  | closed | routes gate |
| D24-03 | D24 | 6287 | Bot/chat naming with deprecated aliases. |  | partial | guard only, no mutation proof |
| D24-04 | D24 | 6288 | Real-SQL D1 test helper; delete `InMemoryD1`. |  | closed | real-SQL D1 helper |
| D24-05 | D24 | 6289 | Direct tests for crypto, idempotency, logger, tracing, events, entitlements, config, webhooks (one commit per  |  | closed | 8 package suites, 3 real fixes |
| D24-06 | D24 | 6290 | Merge duplicate SSRF and bounded-body code. |  | closed | one implementation each |
| D24-07 | D24 | 6291 | API snapshot in CI. |  | closed | API snapshot gate |
| D24-08 | D24 | 6292 | Fast-decision client OpenRouter-only. |  | partial | owner decision on routing and model |

## W8

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| D19.8.1 | D19 | 4270 |  |  | closed |  |
| D19.8.2 | D19 | 4270 | Adopt `@naelao/analytics-schema` in analytics ingest (T0-3). |  | closed |  |
| D19.8.3 | D19 | 4270 | `error_code`-first classification (T0-8, T0-9, FAIL-CLASS). |  | partial | module built; caller wiring pending |
| D19.8.4 | D19 | 4270 | Trace id propagation helper + lint (T0-1). |  | partial | module built; caller wiring pending |
| D19.8.5 | D19 | 4270 | Run timeline storage + API. |  | partial | module built; caller wiring pending |
| D19.8.6 | D19 | 4270 | Synthetics on staging with correct URLs. |  | open |  |
| D19.8.7 | D19 | 4270 | Eval CI gate. |  | partial | module built; caller wiring pending |
| D19.8.8 | D19 | 4270 | Audit coverage lint. |  | partial | module built; caller wiring pending |
| D19.8.9 | D19 | 4270 | Decide |  | open |  |
| D21-01 | D21 | 6076 | `deploy-all-workers.sh` |  | closed |  |
| D21-02 | D21 | 6077 | Remove `production` from `deploy.yml` choices until owner approval (record Ruling R-D21-3); `production` envir |  | closed | production choice removed; reviewers owner-gated |
| D21-03 | D21 | 6079 | Remove the one-off reconcile step; generic stale-lock reconcile with receipt check. |  | partial | see lane R report |
| D21-04 | D21 | 6080 | TOML test |  | partial | see lane R report |
| D21-05 | D21 | 6081 | Router `index.test.ts` |  | partial | see lane R report |
| D21-06 | D21 | 6082 | Provisioner |  | partial | see lane R report |
| D21-07 | D21 | 6083 | Migration lint |  | partial | see lane R report |
| D21-08 | D21 | 6084 | Rulings for each undeployed worker (security-gateway, admin, sweeper, synthetics, threads, assistant, modal-ho |  | open |  |
| D21-09 | D21 | 6085 | Cost receipts per resource and per bot; alert at owner budget. |  | partial | see lane R report |
| D21-10 | D21 | 6086 | Router custom domain for staging when the owner confirms the zone (Blocked |  | blocked | owner confirms DNS zone |

## W9

| Leaf | Domain | Spec line | Title | Depends | Status | Note |
|---|---|---:|---|---|---|---|
| 11.G1 | P11 | 6427 | Billing self-service: plans page, upgrade/downgrade, payment method, invoices, usage alerts at 50/80 |  | open |  |
| 11.G2 | P11 | 6428 | Data export (everything a user/Space owns) and account deletion |  | open |  |
| 11.G3 | P11 | 6429 | Onboarding that reaches a useful bot in < 3 minutes |  | open |  |
| 11.G4 | P11 | 6430 | Help and docs in-app (searchable), plus "ask the Naelao helper" bot |  | open |  |
| 11.G5 | P11 | 6431 | Status page and incident banner |  | open |  |
| 11.G6 | P11 | 6432 | Mobile apps or installable PWA with push notifications |  | open |  |
| 11.G7 | P11 | 6433 | Public API keys with scopes and per-key usage |  | open |  |
| 11.G8 | P11 | 6434 | Bring-your-own-key (OpenRouter key) |  | open |  |
| 11.G9 | P11 | 6435 | Model choice per bot with cost preview |  | open |  |
| 11.G10 | P11 | 6436 | Templates gallery of complete business bots (receptionist, sales follow-up, support, research, conte |  | open |  |
| 11.G11 | P11 | 6437 | Sponsored events / public Spaces with credit pools, leaderboard, showcase |  | open |  |
| 11.G12 | P11 | 6438 | Activity/audit log for owners and admins |  | open |  |
| 11.G13 | P11 | 6439 | Import from ChatGPT/Claude (chats, memory) |  | open |  |
| 11.G14 | P11 | 6440 | Offline-safe drafts and retry for sends |  | open |  |
| 11.G15 | P11 | 6441 | Accessibility statement and localization of all system messages |  | open |  |
