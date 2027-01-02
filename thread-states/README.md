# Naelao thread states (2027-01-02)

Start here. **Handing this to Codex or another agent? Read `CODEX-HANDOFF.md` first.** The naelao Claude project ran out of usage at about 10:09 UTC on 2027-01-02. This folder records where each of its 32 threads, and one separate Claude Code session, stood, so a new project can carry on.

## The short version

- Repository: https://github.com/b45406809-ux/Naelao-1, default branch `Mcbt5s-Backup-2` (pushing to it redeploys staging). Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.
- The 11 failed threads all stopped on the usage limit. Their last reported commits are all on the remote. The coordinator's 10:09 request to push to `wip/*` branches and write `docs/handoff/*.md` never ran.
- The next staging push is ready on `claude/project-thread-vivk39` (= `wip/bot-files`). It already contains `2afee62f` (search) and `6caa60328` (schedule notes, migrations 0394 and 0395). It still needs `d24b23410` (manifest; merges cleanly), then the partner program's redone send-rule work.
- Likely lost: "Design partner program for experts" was testing an uncommitted change (send rule for code modules, workflows and app drafts) when it stopped. It has to be redone.
- Project rules and decisions: see `project-memory.md` in this folder.
- Files that live only in the naelao project's Library: see `library-files.md`. The one patch that wasn't applied anywhere is now saved in `patches/unread-shell-unasked.patch`.

## Threads (failed first)

| Thread | Status | Next step |
|---|---|---|
| [Build cloud desktop for bots](build-cloud-desktop-for-bots.md) | failed (usage limit) | Recheck on staging that the harmless shell click no longer asks (7ff9c0e0 is live, the recheck was never run). |
| [Find missing SDK pieces for templates](find-missing-sdk-pieces-for-templates.md) | failed (usage limit) | Live-check approved sends and reinstall after removal (was in progress when stopped). |
| [Build Naelao plans and credits](build-naelao-plans-and-credits.md) | failed (usage limit) | Live-check one Free, one Growth and one Business test account on staging (never run). |
| [Choose cheap models for each plan](choose-cheap-models-for-each-plan.md) | failed (usage limit) | Live-check the two late fixes on staging: the voice privacy page shows, and Free can no longer save a model it can't run. |
| [Save everything for new project](save-everything-for-new-project.md) | failed (usage limit) | Nothing further; use `thread-states/README.md` as the start-here file. |
| [Finish older master spec items](finish-older-master-spec-items.md) | failed (usage limit) | Live checks on staging (in progress when stopped): Terminal, approve a command and see it run; App preview, a bot shows a small app and its link opens; strangers and a changed link are refused. |
| [Let people edit bot files](let-people-edit-bot-files.md) | failed (usage limit) | Merge the manifest fix `d24b23410` (from `claude/project-thread-vdtkz6`). |
| [Build course business with Naelao extensions](build-course-business-with-naelao-extensions.md) | failed (usage limit) | Live-check the course business and Whop's sandbox on staging (never run). |
| [Build nightly bot learning](build-nightly-bot-learning.md) | failed (usage limit) | Wait for the bot files push to go live, then a live check with a test account, under 5 cents. |
| [Design budgeted deep problem-solving mode](design-budgeted-deep-problem-solving-mode.md) | failed (usage limit) | Rerun the computer table task with all fixes live (in progress when stopped). |
| [Design partner program for experts](design-partner-program-for-experts.md) | failed (usage limit) | Finish testing the code-module / workflow / app-draft send rule, commit, push, and hand it to the next staging push. |
| [Fix scheduled workflow session error](fix-scheduled-workflow-session-error.md) | review_ready | After it's live: measure again with two or three note size limits. |
| [Run and improve agent benchmarks](run-and-improve-agent-benchmarks.md) | review_ready | After it's live: repeat the live check and count answers, words only vs meaning. |
| [Finish wave 7 of the spec](finish-wave-7-of-the-spec.md) | review_ready | Remaining wave 7 items that need the user (below). |
| [Map business tools onto Naelao's SDK](map-business-tools-onto-naelaos-sdk.md) | completed | Nothing; gaps handed to "Find missing SDK pieces for templates". |
| [Finish wave 9 of the spec](finish-wave-9-of-the-spec.md) | completed | G11 left for later; the other 7 items wait on the user. |
| [Let admins connect model providers](let-admins-connect-model-providers.md) | completed | Nothing open. |
| [Design shared Spaces and connected accounts](design-shared-spaces-and-connected-accounts.md) | completed | Pins (P28.14), Project placement and the lead bot are not built. |
| [Check bots can't leak private data](check-bots-cant-leak-private-data.md) | completed (resolved) | Nothing open. |
| [Run wave 6 live checks on staging](run-wave-6-live-checks-on-staging.md) | completed | Fix the staging `BUILDER_DASHBOARD_URL` (not done). |
| [Design voice bot that plans calls](design-voice-bot-that-plans-calls.md) | completed | Nothing open. |
| [Add replay and audit log](add-replay-and-audit-log.md) | completed | Switch on automatic deletion after the user has seen replay working. |
| [Finish wave 8 of the spec](finish-wave-8-of-the-spec.md) | completed | Two wave 8 items left. |
| [Cut bot token usage](cut-bot-token-usage.md) | completed | A held patch lets unreadable app scripts run unasked in the held shell. Keep it until the leak thread closes the search/fetch gap. It is saved in the naelao project Library as patches/unread-shell-unasked.patch (not in git). |
| [Finish wave 6 of the spec](finish-wave-6-of-the-spec.md) | completed | Website chat retest and two phone items. |
| [Fix live reply after reopening chat](fix-live-reply-after-reopening-chat.md) | completed | Nothing open. |
| [Add X accounts to spec](add-x-accounts-to-spec.md) | completed (resolved) | Build later. |
| [Research Whop and Grokbot for Naelao](research-whop-and-grokbot-for-naelao.md) | completed | Nothing open. |
| [Make canvas update live](make-canvas-update-live.md) | completed (resolved) | One automated test failed on a schedule date calculation (unrelated). |
| [Add agent infrastructure dashboard to spec](add-agent-infrastructure-dashboard-to-spec.md) | completed (resolved) | Idea only. |
| [Research our own cheap AI voice calls](research-our-own-cheap-ai-voice-calls.md) | completed | Pick a carrier once countries are known. |
| [Find what's left in the master spec](find-whats-left-in-the-master-spec.md) | completed | Superseded by later waves; see `docs/operations/leaf-ledger.md`. |
| [Naelao W6 remaining items (separate Claude Code session)](cc-session-naelao-w6-remaining-items.md) | idle, waiting on user | Five decisions open (below). |

## Branches ahead of the default branch (recent)

| Branch | Tip | Thread |
|---|---|---|
| `claude/project-thread-vivk39` / `wip/bot-files` | `1e0e8ce3e` | Let people edit bot files (next staging push) |
| `claude/project-thread-vdtkz6` | `d24b23410` | Find missing SDK pieces (manifest fix) |
| `claude/project-thread-7ne95r` | `2afee62fb` | Run and improve agent benchmarks (search fix) |
| `claude/project-thread-ll8o2g` | `6caa60328` | Fix scheduled workflow session error (schedule notes, 0395) |
| `claude/project-thread-pmvmvo` | `6eeab7e26` | Build nightly bot learning (carried by vivk39) |
| `claude/project-thread-wswgu8` | `708748efb` | Design partner program (carried by vivk39) |
| `claude/project-thread-uftd1k` | `32e7bd8fa` | Deep Solve (already cherry-picked into default) |
| `claude/project-thread-8nrs92` | `9b9b6615a` | Wave 7 (docs and runner) |
| `claude/project-thread-44bv8i` | `e58daa550` | Wave 9 (docs) |
| `claude/project-thread-qwazts` | `8cab3ec84` | Voice (spec note) |
| `claude/project-thread-ef52pq` | `eb1704f45` | Leak check |
| `claude/project-thread-hlxwv3` | `5c4a708ef` | Wave 6 |

Fully merged and live: m922qu (cloud desktop), wn021f (plans), vqfwnl (cheap models), 5n95v7 (older spec), 4aqczh (course business), kwakp3, x3p2xe, dk9mt9.

## To respin the threads

Open a thread per file above and give it that file plus `project-memory.md`. Only one staging push at a time; do the bot files push first, then let each thread run its live check.
