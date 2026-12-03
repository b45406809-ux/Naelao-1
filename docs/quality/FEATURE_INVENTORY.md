# Feature inventory (observed in staging)

Updated 2026-12-03. This inventory records only routes and behavior reached in the current session; it is not a claim of whole-product coverage.

| Area | Observed feature | Evidence | Status |
|---|---|---|---|
| Authentication | Product end-user signup/password login, forgot-password, reset-password, email verification | `qa-lab` setup; account created 22:49:37Z; UI-24 | Signup accepted; verification banner cosmetic per approved lab instructions. All 10 sampled fields use placeholders as visible labels; Chromium reports them as textbox names. Persistent labels are a usability enhancement (NQA-019), not a confirmed assistive-technology bug. Recovery forms were not submitted |
| Spaces | List and create a Space | Space `5ba7f270-001e-4e73-9f8c-d67a6c50bcf4`, owner role | Created successfully |
| Space home | Workspace landing page with recent threads, quick actions (DB, Run agent, Web search, Help me write, Analyze data), and prompt suggestions | `benchmarks/evidence/space-detail.png` | Loads after Space selection; not all actions clicked because they could start model tasks |
| Responsive Space home | Mobile-width 390 × 844 layout | `benchmarks/evidence/space-home-mobile.png` | No document-level horizontal overflow; composer row has a small horizontally scrollable overflow by design |
| Space assistant | Open private thread and send messages | T01–T04 thread IDs in results | Two answers completed; one session-create failure; one quota refusal |
| Model selection | UI labels current model as GLM 5.3 Flash · Low | T01/T02/T06–T09/T04 screenshots or captured DOM | Observed; model choice confirmed in run context |
| Stats panel | Session, message count, last-run state, provider usage, context estimate, day/week/month plan usage | T01, T02, T04 result captures | Display works but may lag a completed run; T07/T08 page reload corrected to current tenant totals. Daily quota is tenant-shared; reservation vs settled scope follow-up required |
| Space activity analytics | Last-30-day run and credit aggregate | `benchmarks/space-analytics-2026-12-02.json` | HTTP 200 but reports zero runs/credits despite two successful runs and four threads; NQA-005 |
| Run trace | Authenticated trace returns planner phases and provider token usage | T01/T02/T06–T09/T04 | Working for runs with a created session and run ID |
| Private thread access | Unauthenticated API and direct browser navigation | SEC-01 | API denies with 401 and UI redirects to sign-in; other-user tenant isolation not tested |
| Projects list | `/projects` redirects to `/projects/all` and lists the Space bot project | UI-04 | Loaded after 4 seconds with no request failures |
| Project detail | Space Bot project overview, chat list and runtime/admin panels | UI-12 | Main page rendered; Managed Runtime State showed `Malformed JWT`; 401s across optional panels are under NQA-009 review after request burst |
| Sessions list | Standalone session list and heartbeat tab | UI-05 | Empty for this account because its assistant chats are thread-linked and appear under Project threads; copy may be ambiguous |
| Threads list and detail | Space-wide conversation list, direct chat route, and project-scoped thread route | UI-16, UI-19 | List rendered; T03 list item detail GET returned 404 on both tested routes; NQA-018 |
| Approvals | Space-wide pending gated actions with approve/always approve/decline controls | UI-19, UI-25 | Read-only post-deploy recheck loaded the pending T03 item with 3 successful inbox reads; AskUser remains rendered as a generic approval without an answer input or thread link; NQA-017 |
| Message persistence | Assistant answer survives reload | T02 authenticated messages GET and reload | Pass |
| Quota preflight | Run can be denied before inference with `plan_token_quota_reached` | T04 run `eeb2260a-8dd9-4a54-83b6-9aa8291e1004` | Denial prevented inference; visible meter/account-scope investigation open |
| Workspace file operation | File creation request submitted | T04 | Blocked before inference; no file created |
| Space archives / key rotation | Owner-only archive list and rewrap controls | NQA-007 | Panel loads; data endpoint repeatedly returns 500; no archive or rotation mutation attempted |
| Analytics | 7d/30d/90d aggregate counters and background activity | UI-08, NQA-005 | Page rendered and window controls were clickable; counters contradict successful runs |
| Extensions | First-party Space extension catalog and signed package import form | UI-08 | Catalog rendered; no install/import attempted |
| Workflows | Offline workflow plan composition, validation/save, project routines | UI-11 | Add/remove step and local `qa.echo` mock passed; no provider/Worker call, save or schedule |
| Notifications | Approval notice list and read/unread filter | UI-10 | Filter toggled through both settled empty states; list GET returned 200; no notification marked read |
| Space Usage and Plan | Space usage ledger view, period toggle, plan and credit offers | UI-08 | Pages rendered; usage is empty and plan absent. Product-tenant AI quota accounting has a separate scope; relationship unresolved |
| Project Bots and workers | Bot/project cards, groups, routines, specialist roster | UI-08 | Pages rendered; no bot, group, worker, routine or policy changes performed |
| Agent roster and autonomy detail | Existing agents, autonomy choice, exact-name allowlist, tool catalog and template-authored instructions | UI-20 | One Naelao Agent listed; detail loaded with current Run within limits mode and 277-tool catalog. No settings changed. |
| Space Bot settings | Space-wide approval mode, auto-approved actions, Bash review, model/reasoning, BYOK, voice, channel connections, available-tools catalog | UI-30, UI-31 | Page loaded with current settings; no values changed. Chromium exposes the auto-approved-action input's placeholder as its textbox name; persistent label is a usability enhancement (NQA-021). Catalog expanded 277 capability lines and collapsed successfully. No credentials entered. |
| Space invitation acceptance | Redeem a tokenized invitation after matching-account authentication | UI-22 | Missing-token negative path shows a clear error and disables acceptance; no invite or membership mutation. Token flow itself remains untested. |
| Subspaces / sibling blackboard | Create and link a subspace from project details; open the subspace page and read sibling routes | UI-27 | Test-only `QA Lab Subspace A` was created in the lab Space. Detail page and route list load; no active sibling route exists. No route or message was created; multi-subspace coordination remains untested. |
| Knowledge | Curated documents, search, add document | UI-23 | Empty state rendered; add dialog exposes file types and limit, submit disabled without content. No document added; title/body controls have no explicit label element in sampled DOM. |

## Not yet inspected

Project and subspace management, templates, microapps, connector behavior beyond initial render, knowledge search, approvals, channel/voice workflows, invitations and roles, keyboard/accessibility, downloads/uploads, independent concurrent users, and model-backed worker roster behavior remain incomplete.

## Shell route sweep

Read-only route results are in `benchmarks/routes-smoke-2026-12-02.json`. A rapid 22-route navigation sweep produced 429s on later pages and a few cascading 500s; those later outcomes are rate-limit-contaminated and are not classified as product defects. The sweep also sampled some pages only 800 ms after navigation, so a 200 response with a loading state is not a verified successful page render.

| Route / navigation label | Sweep observation | QA status |
|---|---|---|
| `/dashboard` | 200; dashboard rendered on separate slower visit | Visited; analytics mismatch NQA-005 |
| `/dashboard/assistant` | 200; settings rendered after a 3.2 second settle | Read-only review; no settings changed |
| `/bots` | 200; project bots, groups and routines rendered | Read-only review; no creation or actions |
| Discover → `/spaces` | Working Space discovery/list screen | Visited earlier |
| Workers → `/agents` | 200; worker list rendered | Read-only; worker configuration untested |
| `/extensions` | 200; three first-party Space extension cards and signed import form | Rendered; no install/import |
| `/analytics` | 200; all aggregate sections rendered, 7d/30d/90d filters | 0 runs/credits/tokens after successful runs; NQA-005 |
| `/knowledge` | 200; empty state and Add document button rendered | Previously reviewed; no document added |
| `/connectors` | 200; connector settings rendered | Previously reviewed; no credentials or external account connected |
| `/workflows` | 200; plan composer, offline mock and save controls rendered | Read-only; no form execution/save/schedule |
| `/notifications` | 200; empty state and read/unread toggle | Filter toggled; settle verification remains open |
| `/usage` | 200; period buttons and empty usage state | Space `usage_events` empty; relationship to tenant plan meter unresolved |
| `/plan` | 200; no plan, template offers no plan; credit offers marked Coming soon | Read-only; no purchase |
| `/settings` | 200; channel, voice, computer, archive sections rendered | NQA-007: archive/key-rotation GET returns repeated 500; no write buttons pressed |
| `/agents` | 200; Naelao Agent and assistant entry points rendered | Read-only; no worker created/config changed |
| `/projects`, `/projects/all`, project detail | List passed; project detail returned 200; all 11 intended scoped detail routes passed after exact-path allowlist fixes. Three Knowledge project reads returned 404 due NQA-013; global computer/provider calls remain JWT-only and NQA-012 now shows a clear unavailable state |
| `/sessions`, `/threads`, thread detail | Existing sessions page has an empty-state note for thread-linked chats; `/threads` list rendered; T03 thread detail returned 404 at both direct and project-scoped routes (NQA-018). T07 session detail rendered saved content but background reads had intermittent 500s (NQA-010). | Recheck detail/list consistency after staging recovery; inspect canonical IDs and authorization through sanitized SpaceDO evidence |
| `/discover`, `/workers` | 404 when guessed directly | Not canonical destinations; sidebar labels map to `/spaces` and `/agents`, respectively |

Additional routes discovered in the repository and still pending live review: `/projects/[projectId]/threads/[threadId]` (T01/T02/T06–T09/T04 covers selected thread flows only), `/spaces/[spaceId]/departments/[departmentId]`, `/agents/[agentId]`, `/sessions/[sessionId]`, `/threads`, `/plugins`, `/signup`, `/login`, `/forgot-password`, `/reset-password`, `/verify-email`, `/accept-invitation`. Some are dynamic or require controlled invitation state.


## Latest benchmark workflow observations (2026-12-03)

- Workspace file tools wrote and read JSON, Markdown and Python files in T06–T08. Python fallback `python3 test_is_even.py` ran after pytest was unavailable and reported three passing cases.
- T09 created valid-looking Node files, but the app runtime could not load the relative sibling module during test execution. Its planner then repeated tool/worker work and returned a terminal failure after 196.6 seconds; see NQA-014/015 and screenshot `benchmarks/evidence/t09-failed-node-run.png`.
- T07/T08 answers persisted after reload while Stats `Last run` reverted to `—` (NQA-004). One T08 reload showed 21 HTTP 500s, and a later reload plus health/messages checks recovered (NQA-010).
- Remaining live model tasks are paused at 935,520/1M daily usage; the next suite item is T10 after natural quota reset.

- Keyboard focus reached the `/new` Message composer after 38 Tab presses from the page body; quick actions, recent threads, and sidebar controls came first. Visible settings, workflow and extension form controls were associated with labels in the sampled DOM. This is a limited keyboard smoke, not a screen-reader or focus-indicator audit. Evidence `benchmarks/evidence/keyboard-a11y-2026-12-03.json`.
