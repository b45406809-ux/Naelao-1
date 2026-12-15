# Single-owner bots and groups: P0 inventory

Inventory captured from `origin/Mcbt5s-Backup-2` at `9a13bfbd` on 2026-12-03. This is a
read-only source and test inventory for P1–P7 of the [plan](single-owner-bots-groups-caller-pays-and-rename-plan.md).
No application behavior was changed for P0. The three chat kinds, single-owner bot boundary,
group presets, caller-pays rule and caps in the plan are the target contract; this document records
current implementation and migration dependencies, not a reopening of those decisions.

## Findings at the original P0 snapshot (2026-12-03)

- The app already calls some project-backed assistants “bots”, but the durable unit, routes, SDK
  and most user-facing pages still call them projects.
- Project sharing is implemented with `projects.visibility` (`public`/`private`) and
  `project_members` roles (`owner`/`editor`/`viewer`), plus assistant-specific access clamps.
  This conflicts with the approved one-owner-per-bot model.
- Chats are stored as `threads` and classified by four `thread_tier` values. Shell currently maps
  tier 4 to private and every other or missing tier to group. Tier 3 is therefore not distinguished
  as a customer chat in the Shell.
- Current groups are a `group_project_ids` array attached to one thread, with two to five active
  projects in one Space. There are no independent bot invitations, guest-owner acceptance, access
  presets, membership revocation records or caller-pays group funding records in this mechanism.
- SpaceDO enforces private tier-4 thread reads by creator even for Space managers. Private project
  visibility is a separate ACL and currently permits project members and Space owners/admins to
  read project resources. The new owner-chat and guest privacy contract must preserve the former and
  replace the latter's project-sharing semantics carefully.
- Group/shared agent runs use the owning business connector scope. Billing reserves and settles
  against an organization/tenant plan. Usage rows have no explicit caller user, bot owner or group
  attribution fields; no personal wallet exists.
- Blackboard, memory suggestions and coordination APIs exist, but their scopes are Space/project
  oriented. Existing coordination proposals are advisory and do not grant access.

## Refreshed source reconciliation (2026-12-05)

The preceding sections preserve the original P0 snapshot from `9a13bfbd`; statements there about
missing group or owner functionality are historical, not a description of the current branch. The
owner's 2026-12-05 specification was checked against the current implementation, route dispatch,
tests and prior phase checkpoints. This section records material changes and remaining acceptance
gaps so later phases resume from verified code instead of replaying completed work.

### Current implementation deltas

| Contract area | Current paths and evidence | Current scope / remaining boundary |
|---|---|---|
| Additive chat-kind and group invitation model | `workers/spaces/src/do/SpaceDO.ts` migrations for `bot_group_memberships`; group create/invite/accept/decline/remove/leave and membership-projected chat reads; `workers/spaces/src/do/group-threads.test.ts`; Shell bot and chat surfaces | Owner-accepted requested/accepted presets, host/guest roles and pending membership are implemented. Existing four `thread_tier` fields and `group_project_ids` remain for compatibility and migration. Verify the refreshed mapping and callers before changing them. |
| Guest authority, privacy and workspace | `workers/agents/src/group-guest-access.ts`, `group-guest-access.test.ts`, `NaelaoAgentDO.ts`, `workers/spaces/src/do/SpaceDO.ts`, `group-workspace-authority-route.test.ts`, `group-workspace-publish.ts` | Group authority and a separate group workspace exist; the agent rechecks membership and clamps group execution. The actual presets, current-Space-membership revocation, owner-routed side effects and channel/chat isolation must be checked against the owner spec, not inferred from the presence of helpers. |
| Ownership transfer and administrative oversight | `workers/spaces/src/do/bot-ownership-transfers.test.ts`, `bot-pause.test.ts`, `bot-ownership-oversight-inventory.md`; SpaceDO transfer, pause and group-admin-membership handlers; routes in `workers/spaces/src/index.ts` | Transfer requires recipient acceptance; pause and metadata-only group removal/oversight have dedicated implementation and tests. Space admins must still be denied owner-chat reads. Review the focused tests and existing staging evidence before treating P4 as complete. |
| Guest model, originator attribution and host pool | `workers/spaces/src/do/SpaceDO.ts` guest model policy and `group_pool_enabled`; `workers/agents/src/group-guest-model.ts`, `reasoner-group-fallback.test.ts`, `group-pool-admission.ts`, `group-pool-admission.test.ts`; `workers/billing/src/index.ts` reservation/settlement attribution and `llm-reservation-trim.test.ts` | Guest model/fallback selection, caller attribution (`payer_user_id`), bot owner/group attribution, and host-pool admission through the host bot's existing project spend cap are implemented. There is no separate group wallet: only HTTP 402 cap exhaustion falls back to caller-plan billing; infrastructure errors fail closed. Cross-owner live acceptance remains blocked. Check all caller affordability/refusal, nested-run and cap behavior against the exact refreshed contract. |
| Legacy project sharing conversion and retirement | `workers/spaces/src/bot-sharing-migration-preview.ts`, `bot-sharing-migration-preview.test.ts`, `docs/research/bots-and-groups-legacy-sharing-retirement.md`, SpaceDO conversion/retirement handlers and tests | Additive, per-Space preview/conversion/quarantine/retirement controls exist; legacy tables and fields remain. Conversion is admin-confirmed and bounded. Existing staging evidence covers one isolated QA Space only, not every tenant. Never treat global legacy sharing as retired or remove schema based on this evidence. |
| Group extension runtime and first-party surfaces | `packages/agent-sdk/src/group-extension-client.ts` and test; `workers/spaces/src/do/group-extension-authority.test.ts`, `group-extension-installations.test.ts`, `group-board.test.ts`; `workers/agents/src/workflows/workflow-host.ts`, `workflow-extension-scope.test.ts`; Shell group chat page/components | Durable group-bound extension scope, task board and leaderboard have implementation and staging evidence. Cross-owner runtime acceptance is still identity-gated. Confirm the extension group identity is server-derived and revalidated per operation; do not widen capabilities from UI presence alone. |
| Customer chat and internal worker consultation | `packages/agent-sdk/src/customer-bot-context.ts` and test; `workers/agents/src/communications/conversations.ts`, `script-engine/prebuilt/voice-desk.ts`, channel routes and session scope tests | Customer-channel contexts are modeled separately from ordinary owner/group chats; legacy tiers still carry internal lifecycle semantics. Verify the exact tier-3/customer mapping, worker consultation treatment and cross-customer isolation before any renaming or migration. |
| Public naming and compatibility | `docs/research/bots-and-groups-rename-audit.md`; `apps/shell/src/lib/api.ts`; Shell route middleware and SDK packages | A P6 naming audit and compatibility decisions exist. Some canonical bot/chat aliases and Shell labels are implemented, while internal project/thread/session identifiers and old routes remain. Continue the audit from current call sites and preserve same-handler authorization. |

### Refreshed source sweep and additions to the original map

The repeat repository scan on the refreshed checkout found 64 repository text files containing one or
more of `project_members`, `group_project_ids`, `thread_tier`, or legacy tier constants (excluding
dependencies, generated `dist`, snapshots and lockfiles). The original P0 recorded 58; the net
increase includes new owner-transfer, bot-pause, guest-access, group-pool, board, extension, and
customer-context tests/modules. A literal `project` token sweep found matches in 128 Shell
route/component and SDK source files; this is a search inventory, not a claim that every match is
user-visible. P6 must classify those call sites rather than only updating the Bots page.

New concrete sources to carry forward in addition to the original tables:

- Ownership transfer, pause and admin oversight: `workers/spaces/src/do/bot-ownership-transfers.test.ts`,
  `bot-pause.test.ts`, `workers/spaces/src/do/SpaceDO.ts`, `workers/spaces/src/index.ts`, and
  `docs/research/bot-ownership-oversight-inventory.md`.
- Current group policy and execution: `workers/agents/src/group-guest-access.ts`,
  `group-guest-model.ts`, `group-pool-admission.ts`, `group-guest-access.test.ts`,
  `group-guest-model.test.ts`, `group-pool-admission.test.ts`,
  `workers/agents/src/script-engine/reasoner-group-fallback.test.ts`, and
  `workers/billing/src/llm-reservation-trim.test.ts`.
- Conversion and retirement: `workers/spaces/src/bot-sharing-migration-preview.ts`,
  `bot-sharing-migration-preview.test.ts`, `workers/spaces/src/do/project-subspace-migration-preflight.test.ts`,
  and `docs/research/bots-and-groups-legacy-sharing-retirement.md`.
- Group extensions and output: `packages/agent-sdk/src/group-extension-client.ts`,
  `workers/spaces/src/do/group-extension-authority.test.ts`,
  `group-extension-installations.test.ts`, `group-board.test.ts`,
  `workers/spaces/src/group-workspace-publish.ts`, `workers/agents/src/workflows/workflow-host.ts`,
  and `workers/agents/src/workflows/workflow-extension-scope.test.ts`.
- Channel chat isolation: `packages/agent-sdk/src/customer-bot-context.ts`,
  `workers/agents/src/communications/conversations.ts`, `workers/agents/src/script-engine/prebuilt/voice-desk.ts`,
  and `workers/agents/src/channels/chat-upload-scope.ts` plus its tests.
- Naming audit and aliases: `docs/research/bots-and-groups-rename-audit.md`,
  `apps/shell/src/lib/api.ts`, `packages/client-sdk/src/index.ts`, and Shell route middleware/tests.

### P0 handoff against the refreshed spec

The inventory is sufficient to begin P1–P7 delta review, but does not certify the plan complete.
The implementation history and newer audits are evidence to verify against actual source and tests;
the cross-owner staging blockers remain as recorded in the plan. Specifically, P1 must verify the
chat-kind mapping still distinguishes customer chats from worker consultations; P2 must verify each
group effect against the owner's least-privilege and immediate-revocation rules; P3 must verify
caller affordability, host-cap fallback, originator attribution and chain/reply caps; P4 must verify
transfer/pause/admin privacy; P5 must retain the additive quarantine and per-Space retirement
boundary; P6 must inventory all 128 visible/source surfaces and alias callers; P7 must verify
server-derived group extension identity and per-effect authorization. Do not repeat completed
substeps unless this reconciliation or focused evidence identifies a regression or a spec mismatch.

P0 source refresh is documentation-only. No application source, test, migration, staging account,
quota, or runtime data was modified.

### Reaffirmed specification source delta (2026-12-05)

The owner reaffirmed the same NQA12 contract rather than introducing a second product plan. A
focused recheck of the live mention path found a gap not captured by the earlier P1–P7 completion
summary: `workers/agents/src/index.ts` resolves targets only from the current inbound text, runs
them, appends each final answer to the shared transcript, and returns without parsing the bot
answer for mentions. Nested bot-to-bot calls therefore do not execute today, so the requested
originator-billed bounded chain is not implemented even though the current human-triggered fanout is
capped. The single outer request retains the initiating user identity; nested calls need to keep it
for billing and independently re-evaluate the source bot owner's right to mention the target.

The source also confirms current caps: group membership includes at most five bots, including the
host and pending invites (`SpaceDO.ts`); one human message dispatches at most four bot replies
(`MAX_MENTION_DISPATCH` in `workers/agents/src/index.ts`). **Ruling:** cap a chain at two bot
executions from the human message (one nested bot-to-bot hop) while retaining four total replies —
permits a small handoff without making arbitrary cycles possible — cost if wrong: deeper agent
collaboration is stopped early. These values replace historical queue notes of ten bots/two hops/
three replies and the earlier uncapped-by-implementation three-execution description. No live run,
model call or new account was used.

### NQA12 P3.4.1 source delta — group mention preferences

The refreshed spec's bot-owner mention preference was absent from the earlier implementation
snapshot. The current follow-up adds additive SpaceDO migration 181 (`bot_mention_policies`), an
owner-only `GET`/`PUT /spaces/:spaceId/projects/:projectId/mention-policy`, exact Product-session
route admission, and an owner-visible selector on the bot settings page. Modern group dispatch
uses an internal SpaceDO decision that returns only allowed bot IDs; a `nobody` setting suppresses
other owners' mentions while preserving the bot owner's direct control. `group_members` is the
default. All modes remain bounded by accepted group membership, current Space membership and the
existing payer gate. Ownership transfer moves the saved preference to the new owner. Agent-authored
replies are appended to chat but are not redispatched, so the current recursive chain depth is one;
the four-reply fanout limit remains in force. Focused automated tests were added but not run locally
because dependencies are absent and package installation is disallowed; the syntax and SQLite
migration smoke checks passed. CI and staging evidence will be recorded in the NQA12 plan row.

## Existing contracts and implementation map

| Surface | Files / symbols / endpoints | Current behavior and impact |
|---|---|---|
| Shell chat classification | `apps/shell/src/lib/chat-kinds.ts`: `ChatKind`, `CHAT_KINDS`, `chatKind`, `tierForChatKind`, `mentionsBot`, `botShouldAnswer`, `mentionNamesFor`, `projectRoleLabel`; `apps/shell/src/lib/chat-kinds.test.ts` | Two kinds only (`private`, `group`). Tier 4 is private; tier 1, 2, 3 and undefined become group. Group copy says “Shared with project members”. A group bot runs on a mention, and also auto-runs while the sender is the only human who has written there. Role labels map editor/viewer to Manager/Collaborator. Existing mention behavior is the compatibility baseline. |
| Bot/project discovery and creation | `apps/shell/src/app/p/[slug]/(shell)/bots/page.tsx`; `projects/page.tsx`; `projects/all/page.tsx`; `projects/[projectId]/page.tsx`; `spaces/page.tsx`; `spaces/[spaceId]/page.tsx` | Bots page groups project-backed bots and currently creates group chats by selecting project IDs. It separately creates tier-4 owner chats. Project detail offers private and group chats, membership-oriented copy, and thread counts. Space bot is a project with role `space`. These are the primary Shell rename, owner, invite and group-settings surfaces. |
| Chat/thread navigation | `apps/shell/src/components/Chat.tsx`, `ProjectCanvas.tsx`; `threads/page.tsx`, `threads/[threadId]/page.tsx`, `projects/[projectId]/threads/[threadId]/page.tsx`, `sessions/page.tsx`, `sessions/[sessionId]/page.tsx`; `apps/shell/src/lib/api.ts` | URLs and types expose project, thread and session IDs. `ProjectCanvas` resolves the names of every project in `group_project_ids` and passes group metadata into Chat. Lists and deep links may show one group under each member project. `ThreadSummary` exposes four tiers and `group_project_ids`; `createThread`, `updateThreadGroup`, `listThreads`, `getThread`, `listSubthreads` call the thread API. |
| Additional Shell sharing/roles | `apps/shell/src/components/ChannelConnect.tsx`, `WhatsAppMemberAccessPanel.tsx`, `SpaceCoordinationPanel.tsx`, `ProjectCoordinationProposalPanel.tsx`, project/Space settings panels; `apps/shell/src/app/p/[slug]/(shell)/threads/page.tsx` | Channel copy includes “Shared across project members”; WhatsApp member access shows project roles and grants. Project coordination panels expose private-project and member-visible concepts but explain that advisory facts do not grant file/service access. The threads list renders group membership marks using project names. Search all Shell copy before each P6 rename slice. |
| Shell API and public-facing types | `apps/shell/src/lib/api.ts`: `Project`, `ProjectMember`, `ThreadSummary`, `listProjectMembers`, `addProjectMember`, `removeProjectMember`, `createThread`, `updateThreadGroup`, visibility fields and project routes | API helpers/types bind Shell directly to `/projects`, `/projects/:id/members`, `visibility`, four `thread_tier` literals, and `group_project_ids`. New bot/chat names need compatibility aliases instead of replacing these at once. |
| SDK identity and chat types | `packages/agent-sdk/src/types.ts`: `ActorAddressInput`, `ThreadTier`, `RuntimeThread`, `VoiceAgentManifest`, `ProjectMode`, `ProjectKind`; re-exported by `packages/agent-sdk/src/index.ts` | `ActorAddressInput` includes `USER_PRIVATE`, `PROJECT_BOUND`, and `SPACE_WIDE`; runtime thread includes `project_id` and `thread_tier`; voice management/call contracts use tier 2/tier 3; `ProjectMode` includes solo/multiplayer. These are public or SDK-level contracts to version and deprecate, not rename internally. |
| SDK extension scopes | `packages/agent-sdk/src/runtime-context.ts`, `extensions.ts`, `canvas-runtime.ts`, `widgets.ts`, their tests and runtime consumers | Extension installation/resource scopes include `PROJECT_BOUND`, `PROJECT_SHARED`, `PROJECT_USER` and `projectId`. Extension APIs do not expose group post/read/member/board methods yet. Existing Space-shared extension capabilities include Blackboard reads/policy/sharing, but are not the group SDK in P7. |
| Project schema and migrations | `workers/spaces/src/do/SpaceDO.ts` migration registry and project handlers | Schema includes `projects.visibility`, `project_members` (role and `assistant_mode`), `project_facts.owner_user_id`, and thread `thread_tier`/`group_project_ids`. `group_project_ids` is JSON stored on a thread. Historical migration v42 rebuilds `project_members` using drop/rename; do not copy this destructive historical pattern. All new work must be additive; P5 keeps old columns/tables. |
| Project APIs and authorization | `workers/spaces/src/index.ts` project route middleware and project-scoped extensions/runtime routes; `workers/spaces/src/do/SpaceDO.ts` route dispatch near project/member handlers | `/spaces/:spaceId/projects` and `/spaces/:spaceId/projects/:projectId` are gated through internal HMAC and Space membership. DO routes include project list/create/read/update, `/projects/:id/members` GET/POST and member DELETE, `/assistant-access`, `/mode`, `/promote`, `/automation-access`, memory facts/learnings and project-scoped services. Project routes also gate extension, runtime, storage, usage, coordination and integration operations; P0 callers must preserve each route's role floor. `workers/spaces/src/routes/space-coordination.ts`, `routes/mcp.ts`, and `routes/gadget-mcp.ts` add coordination, MCP and extension APIs. |
| Project ACL and member behavior | `SpaceDO.ts`: `listProjects`, `createProject`, `updateProject`, `listProjectMembers`, `getProjectMemberRole`, `addProjectMember`, `removeProjectMember`, `resolveAssistantEffectiveRole`, project-mode and promotion helpers | Public projects are visible to Space members; private projects use project membership and Space owner/admin checks. Creator is an implicit owner member. Roles are owner/editor/viewer, and assistant access is clamped by the acting user's role and `assistant_mode`. Project mode changes when member count exceeds one. Promotion can create a tier-1 Team room. These APIs are to be retired in P5 after safe migration, not removed before it. |
| Threads and present group model | `SpaceDO.ts`: `listThreads`, `validateGroupProjectIds`, `createThread`, `getThread`, `updateThread`; `workers/spaces/src/do/group-threads.test.ts` | `POST /spaces/:spaceId/threads` creates a thread; `GET /spaces/:spaceId/threads` lists by project/session/parent; `GET`/`PATCH /spaces/:spaceId/threads/:id` reads/updates it. `group_project_ids` permits 2–5 distinct active projects in the same Space, each with a default agent; first project owns the thread, and it appears under each project. PATCH can change or clear membership without invite/acceptance. Tier 4 is creator-only even to managers; project visibility additionally filters private-project threads. |
| Session and message routes | `workers/spaces/src/index.ts` session proxy; `SpaceDO.ts` session/thread identity checks; `workers/agents/src/index.ts` run dispatch | Session endpoints resolve to their backing thread and enforce private-tier ownership in relevant handlers. Agent runs receive project/thread/session identifiers. Customer chats from WhatsApp, phone and widget are represented through channel sessions/threads and channel-specific routes; their durable privacy/ownership mapping must be inventoried during P1/P2 rather than assumed from the browser-thread model. |
| Memory and learning privacy | `SpaceDO.ts`: `memoryWriteScope`, `rememberProjectFact`, `recallProjectFacts`, `listMemorySuggestions`, `decideMemorySuggestion`; `workers/spaces/src/do/team-memory.test.ts`, `project-memory-forget.test.ts`, `project-memory-retention.test.ts` | Tier-4 facts are owner-user scoped. In group chats, owner/editor contributions may be team-visible; other members' facts become suggestions for owner/editor review. This is a useful baseline but currently keys sharing to project role/membership, not a guest bot's owner-accepted preset. Owner-chat data must never enter guest runs. |
| Group bot answering and connector identity | `workers/agents/src/do/NaelaoAgentDO.ts:isSharedChatSession`; `workers/agents/src/script-engine/prebuilt/mcp-connector.ts:hubHeaders`; `workers/agents/src/group-mention-run.test.ts`; `workers/agents/src/communications/blackboard-project-bot.integration.test.ts` | Shared-session lookup asks Spaces for the thread by session ID. Found thread means shared; missing thread means private/legacy direct, and lookup failure fails closed as shared. Shared runs force `x-naelao-connector-scope: business`, so group bots use their owner's business apps rather than a caller's personal credentials. Preserve that identity boundary while replacing group membership. |
| Approval authority | `workers/agents/src/do/NaelaoAgentDO.ts`, approval route handling in `workers/agents/src/index.ts`, `workers/spaces/src` approval/authority checks and tests | Existing approval authority generally belongs to Space owner/admin or resource authority. New group side effects outside the accepted preset must route to the bot owner's approval authority, requiring a distinct owner identity lookup and test coverage. |
| Project-aware agent tools and workflows | `workers/agents/src/script-engine/assistant-access.ts`, `script-engine/types.ts`, `script-engine/tool-surface.ts`, `script-engine/prebuilt/workspace-admin.ts`, `workflows/workflow-host.ts`, `workers/agents/src/index.ts`; tests `tests/unit/project-assistant-mode.test.ts`, `project-coordination-prebuilt.test.ts`, `project-scoped-automation.test.ts`, `workspace-admin-prebuilt.test.ts` | Agent tools and scheduled workflows resolve project membership/assistant mode and pass project IDs through project-bound calls. These are authorization-sensitive P2/P4/P5 dependencies even when their primary UI wording is not chat-related. |
| P5.6 authority retirement | `workers/agents/src/script-engine/prebuilt/workspace-admin.ts`, `workers/agents/src/script-engine/profiles.ts`, `apps/shell/src/components/WhatsAppMemberAccessPanel.tsx`, `ChannelConnect.tsx`, `apps/shell/src/lib/api.ts`, `workers/agents/src/index.ts`, `workers/spaces/src/do/SpaceDO.ts` | P5.4.6 runtime authorization consumers use canonical `assistant-access` for project-bound operations; no `/members` fallback is restored. P5.6.1 removes workspace-admin roster tools and visibility edits, removes unused Shell roster/group mutation wrappers, and bases WhatsApp staff grants and inbox assignee choices on active Space membership. P5.6.2 allows active Space members to list/create only their own private chats in the system Space bot; other-member and outsider privacy is tested, with staging readback 200 after deployment `47308739688`. Legacy backend routes/schema remain available only as needed by unretired Spaces and conversion compatibility. Remaining “Shared across project members” extension-scope wording and project/thread naming are carried into P6/P7; `PROJECT_SHARED` storage/runtime compatibility is retained until group extension access is defined. |
| Billing admission and usage | `workers/agents/src/script-engine/reasoner.ts:reserveInferenceCost`/`denialReason`; `NaelaoAgentDO.ts` plan reservation, trim and settlement; `workers/billing/src/index.ts` `/internal/usage/llm-tokens/reservations/{reserve,trim,...}`; `workers/billing/src/quota.ts`; usage event schema/migrations | Admission, reservation, trim, settle and release are org/tenant scoped. Quota admission includes active reservations. Existing settled usage rows include org, Space, run, model/provider, rate card/cost and payer kind; they do not include payer user, bot owner or group ID. There is no user wallet. P3 should attribute caller and owner but reuse this ledger and its reservation path. Relevant billing suites: `llm-quota-reservations.test.ts`, `llm-reservation-trim.test.ts`, `usage-summary.test.ts`. |
| Blackboard and coordination | `workers/spaces/src/blackboard-*.ts`, `workers/spaces/src/project-coordination-retirement.ts`, `workers/spaces/src/routes/space-coordination.ts`, `packages/agent-sdk/src/space-coordination.ts`, `workers/spaces/src/index.ts` internal Blackboard routes | Blackboard cards, requests, policies, events and sharing are Space/project-oriented. Coordination registries/proposals are advisory and do not grant access. Project retirement currently removes project-linked coordination state. P7 must authorize group board operations against group membership and must define how existing project data is retained. Tests include `blackboard-sharing.test.ts`, `space-coordination.test.ts`, `space-coordination-proposals.test.ts`, `space-coordination-registry.test.ts`, `subspace-blackboard.test.ts`, and `space-shared-extension.test.ts`. |
| Customer channels / templates | `packages/agent-sdk/src/types.ts` voice manifest; `workers/agents/src/communications/conversations.ts`; `workers/agents/src/script-engine/prebuilt/voice-desk.ts`; channel/extension routes and Shell channel components | Voice defines tier-2 management and tier-3 call threads; inbound conversations create channel session records; widget/WhatsApp/phone behavior is implemented through extensions and provider routes. The user-approved customer chat kind needs a mapping for these channel records without exposing one customer's conversation to another or making it an owner/group chat. |
| Existing collaboration history | `docs/research/collab-like-team-bots.md` | Documents the prior team-bot model, including Space-plan-pays for every run, owner business-scope apps, client-side mention gating, and owner/editor/viewer role labels. The new caller-pays and one-owner model supersedes the first and role-sharing assumptions; business-scope credentials and fail-closed mention authorization remain security constraints unless a later code-backed ruling changes them. |

## Additional repository matches and design references

The P0 source sweep searched tracked text (excluding `node_modules`, generated `dist`, lockfiles
and snapshots) for `project_members`, `group_project_ids`, `thread_tier`, `tier_4_scratchpad`
and `tier_3_consult`. It found 58 files including this inventory and the new plan. Product/runtime
call sites are grouped above; the remaining matches are tests and these design/history references:

- `docs/AUDIT_TODO.md`, `docs/requirements-trace-matrix.md`,
  `docs/research/space-bot-replaces-space-assistant.md`,
  `docs/research/template-business-roles-and-member-onboarding-progress.md`,
  `docs/space-data-retention-and-backup.md`,
  `docs/spec-appendix/A1-script-agents-and-space-assistants.md`, `prompts.xml`, and selected
  `_BUILD_PLAN/` and `repomix/prompts/` snapshots. P6 must distinguish current operator/product
  documentation from archived planning snapshots and preserve stable database/DO identifiers.
- `workers/agents/src/communications/conversations.ts` and
  `workers/agents/src/script-engine/prebuilt/voice-desk.ts` create/use tier-2 management and
  tier-3 call contexts. `workers/agents/src/communications/blackboard-project-bot.integration.test.ts`
  tests a project bot reading the Blackboard. `workers/agents/src/index.ts` contains channel,
  run, thread/session, approval and project-bound API dispatches; `workers/spaces/src/index.ts`
  contains the public router-to-SpaceDO project, thread, channel, extension, runtime and
  coordination routes.
- `workers/spaces/src/do/project-subspace-migration-preflight.test.ts`,
  `project-assistant-access.test.ts`, `project-coordination-prebuilt.test.ts`,
  `project-coordination-access.test.ts`, `project-automation.test.ts`,
  `space-hierarchy-policy.test.ts`, `blackboard-project-pagination.test.ts`, and
  `session-compact-scope.test.ts` cover related ACL, hierarchy, project automation, visibility and
  session scoping contracts beyond the core group/memory test files above.
- Incidental exact-token matches in `work-failures.txt` and `work-root-vitest.json` are QA output,
  not product routes or contracts; treat them as evidence artifacts, not sources of truth.

The visible-copy sweep across Shell app routes, components, API helpers and SDK sources is broad:
project context also appears in analytics, custom agent creation, app/connector scopes, phone/email
configuration, archive/restore explanations, side panels, routines, memory, local-machine grants,
settings and notifications. Concrete examples include `AgentPolicyPanel.tsx`,
`AssistantChannelsPanel.tsx`, `AssistantMailboxPanel.tsx`, `AssistantPhonePanel.tsx`,
`AssistantSidePanels.tsx`, `AppCard.tsx`, `ArchiveKeyRotationPanel.tsx`, `agents/page.tsx`,
`agents/[agentId]/page.tsx`, and `analytics/page.tsx`. P6 must sweep all these project-scoped
surfaces while preserving their underlying project identifiers and permission meaning; this is not
only a rename of the Projects/Bots pages.

## Relevant tests and generated inventories

| Concern | Existing tests / artifacts |
|---|---|
| Shell mention and tier mapping | `apps/shell/src/lib/chat-kinds.test.ts`; Shell project/bot/chat component tests and route page tests discovered by P1 searches. |
| Group thread create/list/update | `workers/spaces/src/do/group-threads.test.ts`; `workers/spaces/src/do/SpaceDO-migrations.test.ts`; `workers/agents/src/group-mention-run.test.ts`. |
| Private Space bot chats | `workers/spaces/src/do/space-bot.test.ts`; `tests/unit/spacedo-threads.test.ts`; `tests/plan/runtime/space-do-acceptance.test.mjs`. |
| Role and private project access | `workers/spaces/src/do/project-assistant-access.test.ts`; `workers/spaces/src/project-coordination-access.test.ts`; `workers/spaces/src/space-hierarchy-policy.test.ts`; `tests/unit/project-collaboration-t1-t3.test.ts`; `packages/agent-sdk/src/launchpad-runtime.test.ts`. |
| Memory and suggestions | `workers/spaces/src/do/team-memory.test.ts`; `project-memory-forget.test.ts`; `project-memory-retention.test.ts`. |
| Thread hierarchy / worker consultations | `workers/spaces/src/thread-hierarchy.test.ts`; `workers/spaces/src/do/session-compact-scope.test.ts`; agent communication tests. |
| Project-scoped scheduled work and extensions | `workers/spaces/src/project-automation.test.ts`; `tests/unit/project-scoped-automation.test.ts`; `workers/spaces/src/project-extension-lifecycle.test.ts`; `workers/spaces/src/do/gadget-mcp.test.ts`. |
| Blackboard / Space coordination | `workers/spaces/src/blackboard-sharing.test.ts`; `space-coordination.test.ts`; `workers/spaces/src/do/space-coordination-proposals.test.ts`; `space-coordination-registry.test.ts`; `subspace-blackboard.test.ts`; `space-shared-extension.test.ts`. |
| Agents / connector scope / billing | `workers/agents/src/group-mention-run.test.ts`; `workers/agents/src/communications/blackboard-project-bot.integration.test.ts`; billing reservation/trim/summary suites listed above. |
| Generated route surface | `docs/quality/inventory/routes.json` (Hono and manual dispatch inventory) and `docs/quality/inventory/externals.json`; validate/update with `infra/scripts/quality-inventory.mjs` during code phases if changes affect those inventories. |

## Migration and sequencing dependencies

1. P1 must add first-class chat kinds and group/invite records without removing thread tiers,
   `project_members`, visibility, or internal project IDs. Existing client callers must keep working
   during the compatibility window.
2. P2 must establish member bot owner identity, accepted permission ceiling, current Space
   membership recheck, owner-scoped approvals, and data-source filtering before group guests can
   run against shared resources.
3. P3 must add attribution columns/fields additively and update all reserve/trim/settle/release,
   worker, retry and nested-call paths. Reject/refuse before dispatch when caller/pool/fallback
   admission fails.
4. P4 transfer and Space-admin controls depend on stable bot ownership and group membership APIs.
5. P5 migration must resolve every public/shared project, identify its authoritative owner and
   former members, create hosted group/invite records idempotently, and preserve unresolved rows in
   quarantine. Remove APIs/UI only after migration verification; keep old schema.
6. P6 aliases depend on P1/P4/P5 contracts; don't rename storage or DO identifiers.
7. P7 group board and extension APIs depend on P2 access checks and P1 membership. Reuse Blackboard
   storage only after its Space/project visibility rules are mapped to group authorization.

## P0 completion record

Source review only; no browser/live calls, tests, migration, source edits or database reads were
needed for this inventory. Search scope included the whole repository for ACL/group/tier tokens,
the package type exports, all Shell app route files, key Shell components, SDK surfaces, worker
route dispatch, migrations and relevant tests. User-visible project wording is distributed across
many screens; P6 must perform a fresh complete string/callsite search before renaming and update
this map for any callers found during implementation. This inventory records the current
authorization, data, route, SDK and test dependencies needed to begin P1.
