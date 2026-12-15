# Live plan UI — implementation plan (owner request, 2026-12-06)

The owner chose **V3 · Live plan in the sidebar** as Naelao's official UI. The source of truth is
the "Naelao Variants" design canvas (claude.ai artifact `282a3a7f-45bf-4d3b-8988-272c0ec2fc30`):
the **Live plan · full flow** page (desktop, 1440×900 boards `LP*`) and the **Live plan · mobile**
page (390×844 boards `M*`). This plan ports that design into `apps/shell` and ships it to staging
slice by slice. Every push to `Mcbt5s-Backup-2` deploys staging through `deploy.yml`, so each
slice must leave the Shell working.

## Principles

1. **Restyle, don't rewire.** Keep every existing data call, route, permission check and test
   contract. The new chrome and pages consume the same `lib/api` functions and contexts.
2. **Nothing is lost, little is shown.** Features the design does not show on a page stay reachable:
   workspace pages through ⌘K, assistant side panels through the **+ Tabs** picker, advanced
   settings inside their page sections.
3. **One sidebar everywhere.** Every signed-in page uses the Live plan sidebar (desktop), the icon
   rail (collapsed) or the drawer + bottom tab bar (below 900 px).
4. **Scoped styles.** New styles live under the `lp-` class prefix in
   `apps/shell/src/app/live.css`, with tokens on `:root` as `--lp-*`. The shared `@naelao/ui`
   package and the builder dashboard keep their current look until a later slice migrates them.

## Design tokens

| Token | Value | Use |
|---|---|---|
| `--lp-ink` | `#17181C` | Text, primary buttons |
| `--lp-muted` | `#5F636B` | Secondary text |
| `--lp-line` | `#ECECE8` | Dividers |
| `--lp-surf` | `#F5F5F2` | Inset rows, chips |
| `--lp-bg` | `#FAFAF7` | Page background |
| `--lp-card-shadow` | `0 1px 2px rgba(20,20,30,.04), 0 12px 32px rgba(20,20,30,.07)` | Cards |
| Bot colours | blue `#2147C9`, green `#1F6B3A`, purple `#6B3FC4`, orange `#C2551A`, teal `#0E7C86` | Bot identity and canvas tint |
| Radii | cards 22–26 px, rows 12–16 px, pills 999 px | |
| Fonts | Inter (UI), Space Grotesk (headings) | |

Bot colour is derived deterministically from the bot id until bots store a chosen colour.

## Screen map

| Board | Route | Notes |
|---|---|---|
| LPLogin / MLogin | `/login` | Google + email link layout over the existing auth flow |
| LPNew / MNew | `/new` | Bot chips, composer, plan preview, recent |
| LPCommand / MCommand | global ⌘K overlay | Workspace grid, ask a bot, recent, actions |
| LPDash / MDash | `/dashboard` | Stats, crew now, coming up, who worked when, finished |
| LPApprovals / MApprovals | `/approvals` | List + detail with reasoning and rules |
| LPActivity / MActivity | `/notifications` | Filtered activity feed |
| LPBots / MBots | `/bots` | Bot cards with live progress, groups |
| LPBot / MBot | `/bots/[id]` settings | Group, guest and pay rules |
| LPCreate / MCreate | bot creation flow | Job description → drafted plan |
| LPChat, LPChatTabs / MChat, MChatTabs | `/bots/[id]/chats/[chatId]` | Colour canvas, lock layout, + Tabs picker |
| LPGroup, LPGroupEdit / MGroup | group chats | Canvas with chat, task board, members |
| LPSessions / MSessions | `/sessions`, `/threads` | Search and filters |
| LPFiles / MFiles | project files (new route `/files`) | Versions and restore |
| LPKnowledge / MKnowledge | `/knowledge` | Learnings awaiting OK, sources |
| LPWorkflows / MWorkflows | `/workflows` | One-sentence builder, list |
| LPApps / MApps | `/connectors` | Who can do what |
| LPDiscover / MDiscover | `/extensions` (+ Discover entry) | Featured, grid |
| LPAnalytics / MAnalytics | `/analytics` | |
| LPUsage / MUsage | `/usage` | Who paid for what |
| LPSpaces / MSpaces | `/spaces` | Businesses, people, invites |
| LPSettings / MSettings | `/settings` | Grouped toggles |
| LPNav, LPDashRail / MNav | shell layout | Sidebar, icon rail, mobile drawer |

The **+ Tabs** picker maps the assistant side panels and canvas views: Files (Files, Artifacts),
Tasks, Memory (Memory, Learning), Inbox (Notifications, Mailbox, Unified inbox), Schedules
(Routines, Heartbeats), Helpers (Workers/sub-agents), Skills, Channels (Channels, Phone, Voice),
Terminal, Code (Code canvas, PRs), Computer view (GUI display, Space computer), Local folders,
Model & context (Config, model picker, context meter, agent policy), Web preview.

## Slices

- [x] **LP1 — App chrome.** `LiveSidebar` (New Session, ⌘K row, Dashboard, Bots, Approvals with
  badge, Sessions, Discover, Bots & groups with status, Space card at the bottom), collapse to an
  icon rail (persisted per product, existing `naelao-sidebar-collapsed:*` key), and below 900 px a
  top bar with menu + search, a drawer and a bottom tab bar (Home, Bots, +, Approvals, Chats).
  Acceptance: every shell route renders inside the new chrome on desktop, collapsed and mobile;
  existing layout data flow unchanged; Shell typecheck and tests pass.
- [x] **LP2 — ⌘K command palette.** Global overlay (⌘K / Ctrl K, sidebar row, mobile search) with
  the workspace grid (Knowledge, Apps, Workflows, Files, Analytics, Usage, Activity, Settings),
  ask-a-bot rows, recent sessions and actions. Workspace pages leave the sidebar.
- [x] **LP3 — Live plan in the sidebar.** Show the working bot's current plan steps under its row,
  from the run/plan state the chat already receives; no new backend contract unless P0 finds the
  data missing (then record a blocker and show status only).
- [x] **LP4 — One-bot chat canvas.** Checked 2026-12-12 in code: `components/live/ChatCanvas.tsx` (colour picker, lock/unlock, drag, resize, hide, reset, + Tabs 2-column picker) rendered for bots by `ProjectCanvas`; phone tabs via `MobileChatTabs`. Staging proof comes with LP9.
  Original scope: Bot-colour canvas around the deliverable and chat; colour
  picker; lock/unlock with drag, resize, hide and reset (layout persisted per bot per user in
  local storage first); + Tabs picker (2-column bento) adding side panels as canvas cards.
  Mobile: canvas becomes tabs with a plan strip; colour, lock tab order and picker in a sheet.
- [x] **LP5 — Group chat canvas.** Checked 2026-12-12: `ProjectCanvas` renders `ChatCanvas` with
  `kind="group"` (chat, task board, members); mobile shows Chat / Tasks / Members.
- [x] **LP6 — Core pages.** New, Dashboard, Approvals, Bots, Bot settings, Hire a bot, Sessions.
  Checked 2026-12-12: New, Dashboard, Approvals, Bots, Sessions render in `LivePage`. Bot settings:
  `/p/[slug]/bots/[id]` is rewritten to the existing settings page (`projects/[projectId]`, with
  group, mention and guest sections). Hire a bot: the job-description wizard at `projects/all` with a
  drafted-plan step. (An earlier note here said these were missing; that was a route misread.)
- [ ] **LP7 — Workspace pages.** Knowledge, Workflows, Apps, Discover, Analytics, Usage, Spaces,
  Settings, Activity, Files, Login. Checked 2026-12-12: all routes exist (Apps is `/connectors`,
  Activity is `/notifications`, Login is `/p/[slug]/login`). **Blocked: Files versions and restore**
  (the Files board's restore list). Corrected 2026-12-12: the canonical coordinator already has
  `/v1/history` and `/v1/revision-restore`; what is missing is a user-facing route and the shell UI.
  Versions exist only for canonical projects; legacy R2 projects have no history.
  **Status 2026-12-12:** owner approved the [Files versioning spec](../specs/naelao-files-versioning-spec.md)
  (rulings A–C recorded there). Step 1 done at `a8d72bd`: read-only history route behind
  `WORKSPACE_VERSIONS_ENABLED` (off). **Remaining:** 2 restore route, 3 migrate-on-view POST (admin only, per the
  spec ruling), 4 shell Versions panel, 5 staging journey. Until then `/files` shows the existing honest note.
- [x] **LP8 — Mobile pass.** Each page against its `M*` board at 390 px; touch targets ≥ 44 px.
- [ ] **LP9 — Staging acceptance.** `infra/scripts/shell-screenshot.mjs` and
  `shell-mobile-check.mjs` captures of every route on staging, compared with the boards; browser
  plan matrix on desktop, tablet and mobile profiles.

## Rulings

- Ruling: ship to staging by pushing each verified slice to `Mcbt5s-Backup-2` — the repository's
  deploy workflow already deploys staging on push — cost if wrong: an incomplete slice is visible
  on staging until the next slice.
- Ruling: scope new styles under `lp-` in the Shell instead of replacing `@naelao/ui` tokens —
  avoids restyling the builder dashboard and other apps by accident — cost if wrong: two style
  systems coexist until the dashboard migrates.
- Ruling: derive bot colour from the bot id until a stored colour exists — no schema change in the
  first slices — cost if wrong: a later migration sets explicit colours.
- Ruling: persist canvas layout and colour in local storage first — no backend contract needed to
  ship the canvas — cost if wrong: layouts don't follow the user across devices until a server
  preference lands.

## Checkpoints

| Slice | Commit | Checks | Status / next action |
|---|---|---|---|
| Plan + LP1/LP2 chrome | 9cecc2d | Shell typecheck, Vitest 231/231, `next build`, Biome security lint, `git diff --check` | Sidebar, rail, phone chrome and ⌘K landed. Next: verify staging, then LP3. |
| LP3 live plan in sidebar | d28a8d1 | Shell typecheck, Vitest 233/233, `next build`, Biome security lint | Chat publishes `naelao:live-run` (lib/live-run-bus.ts); shell layout shows up to 4 steps under the bot row, count badge in the rail. Next: LP9 staging acceptance after slices LP4–LP8 land. |
| Staging for 9cecc2d | 9cecc2d | Deploy (launch stack) run 47642504778 success; CI run 47642504633 typecheck + lint pass, unit tests fail in backend suites (reasoner-tool-calling, credential-hierarchy) that were already red on this branch before LP work; Browser plan run 47642504664 pending | Later staging deploys are superseded by concurrent pushes (concurrency cancel); LP9 re-checks the newest deploy. pages.dev is not reachable from the agent sandbox, so visual staging checks rely on Browser plan. |
| Browser plan triage (LP9) | d2bd37f, 9c8376c | Runs 47642504664 (9cecc2d) and 47644064968 (cb5e489): J2.3/J2.5 failed on every project because the legacy `.space-switcher-dropdown` rule kept the Live Space menu at opacity 0 (fixed d2bd37f, harness click verified); J2.1 failed axe color-contrast on `.dock-btn-labeled > span` (fixed 9c8376c). J3.10–J3.12 fail at fixture signup (HTTP 500 from the local worker, `idFromName` undefined) and J1.4 at the Builder reset redirect — not Live UI. Staging deploy for d2bd37f succeeded. | Next: confirm on the first Browser plan run that includes 9c8376c. |
| Browser plan on fixes | f7f4b80 | Run 47650044064 (9c8376c): desktop J2.3/J2.5 and J2.1 contrast fixed; desktop left with J2.3 flaky-then-fail and J3.11/J3.12 (fixture). Phone: J1.2 failed because the floating top bar's Search button covered 'Verify now', and J2.1 axe flagged tab-bar labels (#8a8d94) — both fixed in f7f4b80. J2.3 on mobile-webkit still shows the old Space name after switching; watch. | Next: rerun on f7f4b80, then page-by-page board comparison once the rebuild threads land. |
| Rebuild regressions | f8ec69b | Run 47655770892 (tablet, mobile-webkit; cancelled after finishing): J1.2 and J2.3 now pass (f7f4b80 verified). New failures from the page rebuilds: J1.3 'Sign in to continue' missing (cfebecc), J3.5/J3.7/J3.9 no 'Message' button on phone (11b7906 LiveComposer), J2.2 dashboard failed-Space 'error' label (1ef0662), J2.1/J2.5 post-create redirect to /new. Sent to the pages thread. | Next: re-run after their fixes, then the board-by-board comparison. |
| Re-test after fixes | 76954d0, 96d489a | Run 47664084283 (78b3378): J1.2, J1.3, J2.2, J3.5–J3.12 pass; J2.3 flaky only. Still failing: J2.1/J2.5/J2.6/J2.7 (create-Space response body lost to an immediate navigation, from 079426f) and J1.5 (/spaces now redirects to /discover?tab=spaces; spec needs the new route). Both sent to the pages thread. Sidebar header now always 'Naelao' (96d489a). | Next: re-run after the pages thread's fix, then board-by-board comparison. |
| Re-test on be9aca7 | be9aca7 | Run 47667644625: only J2.5 fails (all four projects) — 'Template status' rows render only in the Discover templates view, the spec opens ?tab=spaces. Sent to the pages thread. Everything else passes or is a known flake. | Next: re-run after that fix; then LP9 board comparison. |
| Browser plan green | 4105f38, 0885cef | Runs 47672518696 and 47672545522: all four projects pass. Later runs (cd74f4c, da783f4) fail only J2.3 on tablet/mobile-webkit at the after-reload check (.space-name shows Space A, line 234) — intermittent; J2.3 passed cleanly before the Live UI, so tracked as an open issue in Space preference persistence. | Next: LP9 board comparison; investigate J2.3. |
| LP6/LP7 core + workspace pages | 636b276, bd47e70–9d601e8, this commit | Shell typecheck, Vitest 240/240, `next build`, Biome security lint, `git diff --check` | Dashboard, New, Sign in, Bots, Sessions, Approvals, Projects, Workers, Knowledge, Apps, Workflows, Discover/Extensions, Plugins, Analytics, Usage, Plan, Activity, Settings, Spaces and a new read-only `/files` page render in `LivePage` (`lp-page` scope). Board elements with no data behind them are left out (hours saved, plan progress on bot cards, session cost/outcome, decided approvals and rules, who-can-do-what, usage cap/forecast, file versions). Next: phone pass (LP8, live-mobile.css), then LP9. |
| LP8 phone pass (M* boards) | fa13a81, 0997c77, 4dd16b8, cb5e489, 90a2829, 00a4544, this commit | Shell typecheck, Vitest 249/249, `next build`, Biome security lint; 390 px Playwright captures of the Shell (`next dev`) against a local mock API, plus static renders of the phone components | Shared per-bot canvas prefs (`lib/bot-canvas-prefs.ts`); one-bot chat strip (Chat + workspace tabs), plan strip, "Tabs in this chat" sheet with colour and Lock tab order (MChat/MChatTabs); chat header and full-height chat; ⌘K sheet with Cancel (MCommand); page title + subtitle in the top-bar row on every `LivePage`; Approvals inline decision (MApprovals); Bot settings Overview / Groups / Pay switcher (MBot). Fixes found on the way: LP3 hooks after the layout's loading return (crashed every signed-in page), `.lp-new` sidebar rule matching the New page, native border on `button.lp-row`. Phone rules live in `app/live-mobile.css`. Not checked visually: Apps, Discover, Settings, Spaces and Bot settings in the running Shell (the local mock API lacks fields those pages read); group chat phone tabs belong to the canvas (LP5). Picker cards with no tab behind them (Terminal, Computer view, Web preview) are left out. Next: LP9 staging captures. |
