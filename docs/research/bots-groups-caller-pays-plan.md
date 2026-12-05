# Single-owner bots, group chats, caller-pays billing, and the project-to-bot rename

## Goal

Make a bot the user-facing unit of work: one owner, one job, its own files, apps, memory,
settings, and multiple chats. Collaboration happens in group chats hosted by a bot. Outside
customer conversations use channel-specific customer chats. Existing database and Durable Object
names remain stable while user and developer terminology moves from project/thread/session to
bot/chat.

This plan is queued after the active NQA10 staging-browser quality plan. Do not begin code phases
until NQA10's acceptance criteria are complete or the queue explicitly records that its remaining
work is blocked and advances to this ready plan.

## Approved product decisions

1. **Bot ownership:** A bot has one owner. There are no project members, public/private project
   visibility, or shared project roles. Ownership transfer requires recipient acceptance. Space
   owners/admins can see bot settings and usage, pause bots, and remove bots from groups, but cannot
   read owner chats.
2. **Chat kinds:** Owner chat is private to the bot owner. A group chat is hosted by one bot and can
   invite other bots. Customer chats cover WhatsApp, phone, widgets, and other outside channels;
   each customer's conversation stays private to that customer.
3. **Group participation:** A group is a thread on the host bot. Members are bots, each with an
   owner. Every member owner sees the group in their bot's chat list and may post. A bot answers
   when @mentioned, preserving existing mention matching rules.
4. **Guest access:** Group hosts select a preset: read-only, add to shared group files, edit a named
   shared target, or full. A guest owner must accept the preset. Effective access is the least of
   the group preset, owner-accepted preset, bot grants, and the owner's current Space membership.
   Losing Space membership revokes the bot's access immediately. Guests never see another bot's
   owner chats, private memory, or private files. Side effects outside the preset require approval
   from the bot's owner, not the caller.
5. **Billing:** The caller pays by default when they @mention another bot. A host may fund a group
   pool; group mentions bill that pool until it is exhausted, then caller-pays applies. Each guest
   bot owner selects the bot's guest model and may select a cheaper fallback. Check caller
   affordability before execution; use the fallback when configured and eligible, otherwise refuse
   with the price and caller balance without making a model call. Bot-to-bot mentions retain the
   original human caller as payer. Reuse existing reserve/trim billing; do not add a second meter.
6. **Refusal policy:** Bot owners choose whether their bot accepts mentions from nobody, group
   members, or anyone.
7. **Terminology and storage:** User-facing and public developer terms become bot/chat. Add new
   public SDK/API names and retain deprecated aliases. Internal database columns and DO names such
   as `project_id` stay unchanged; add a comment that project means bot. No destructive rename
   migrations.

## Initial rulings

- **Ruling:** Limit a group to 10 bots including its host — this bounds fan-out and billing while
  allowing a small team to collaborate — cost if wrong: larger teams must split work across groups.
- **Ruling:** Allow at most 2 bot-to-bot hops after the human's initial mention and at most 3 bot
  replies per human message — this bounds recursive runs and unexpected spend — cost if wrong:
  legitimate workflows requiring a longer chain or more participating bots are refused or split.
- Preserve existing @mention parsing and private-resource indistinguishability. Do not widen grants
  to make tests pass. Record any new product decision as a `Ruling` in the queue before coding it.

## Phases and acceptance criteria

Each phase is split into small verified substeps. Each substep is one commit and push to
`origin/Mcbt5s-Backup-2`, with a queue checkpoint recording the files, checks, evidence, remaining
work, and exact next action. Additive migrations only. Production deploy, rollout-flag changes,
and destructive legacy-table/column removal are out of scope without separate authorization.

### P0 — Inventory

No application-code changes. Inventory every route, UI surface, component, test, schema, SDK export,
and documentation location that uses project membership, visibility, thread tiers, or visible
project terminology. Commit the result as `docs/research/bots-and-groups-inventory.md`. All later
phases use that inventory as their checklist.

### P1 — Chat kinds and group membership

- Add `owner`, `group`, and `customer` chat kinds additively.
- Map current tiers: `tier_4` to owner; `tier_1`/`tier_2` to group; `tier_3` consult/call to
  customer. Record a ruling for worker consultations before mapping them.
- Add group membership fields: group thread ID, member bot ID, bot owner ID, host/guest role,
  accepted preset, inviter, accepted time, removal time. Add invitation create/accept/decline,
  removal, and leave operations.
- Ensure invited groups appear in every member owner's chat list. Enforce the 10-bot group cap.
- Tests cover mappings, membership state changes, group-list visibility and idempotent invitations.

### P2 — Guest access and isolation

- Implement the four presets, owner acceptance, and effective-access computation.
- Route approvals for a guest bot's effects to that bot's owner.
- Keep owner chats, private memory, and private files outside group-run scope.
- Tests prove a guest cannot read another bot's owner chat/private memory; loss of Space membership
  revokes access immediately; a requested preset above the owner's accepted ceiling is clamped.

### P3 — Caller-pays and group-pool billing

- Use the existing reservation and trim path. Store payer user ID, bot owner ID, and group ID on
  every relevant usage row.
- Add guest-model and cheaper-fallback selection. Check affordability before any model call.
- Bill a configured host pool first, then caller-pays after the pool is exhausted.
- Keep the origin human caller as payer for the whole mention chain. Enforce the 2-hop and
  3-reply caps.
- Tests prove: caller pays when mentioning another bot; pool pays until empty then caller pays;
  fallback runs only when eligible/cheaper; no-model-call refusal includes price and balance when
  unaffordable; nested bot mentions bill the originator and stop at caps.

### P4 — Ownership transfer and Space oversight

- Transfer ownership with recipient acceptance.
- Allow Space admin oversight of bot settings/usage, pause, and group removal without access to
  private owner chats.
- Tests verify invitation acceptance, transfer state, admin operation bounds, and privacy.

### P5 — Retire project sharing

- Add an additive, reviewable migration path. Convert each shared/public project to the current
  owner plus a group hosted by that bot, inviting each former member's bot.
- Create starter bots only if P0 inventory proves they are required; record a ruling before doing so.
- Remove sharing UI/API paths but keep legacy tables and columns.
- Any destructive removal of legacy tables or columns stays blocked pending owner approval.
- Tests cover migration mapping, rollback/retry behavior, and authorization without deleting legacy
  data.

### P6 — Rename public concepts

- Update shell, docs, public sites, onboarding, and templates to say bot/chat.
- Add public SDK/API names `bot`, `botId`, and `/bots/...`; keep old project names as deprecated
  aliases.
- Preserve internal project identifiers, database schema, and DO names. Add an explanatory source
  comment that project means bot.
- Tests verify new and deprecated aliases resolve to the same scoped bot behavior.

### P7 — Group SDK and extensions

- Add extension APIs/tools: `group.post`, `group.read`, `group.members`, and `group.board` with
  claim, submit, review, and vote operations, built on the existing Blackboard.
- Allow group creators to select a group template and install extensions.
- Ship first-party task-board and leaderboard extensions.
- Tests cover permissions, ownership checks, idempotency, board state, and group-size limits.

## Out of scope

Sponsored hackathon events, per-person credit grants, groups above the 10-bot cap, and model
fine-tuning.

## Where to verify first

Treat these as search starting points, not an exhaustive inventory:

- `apps/shell/src/lib/chat-kinds.ts`
- `packages/agent-sdk/src/types.ts`
- `workers/spaces/src/do/SpaceDO.ts`
- `workers/agents/src/do/NaelaoAgentDO.ts`
- `workers/agents/src/script-engine/reasoner.ts`
- `workers/billing/src/index.ts`
- `workers/spaces/src/blackboard-*.ts`
- `workers/spaces/src/project-coordination-retirement.ts`
- `workers/spaces/src/routes/space-coordination.ts`
- `packages/agent-sdk/src/extensions.ts`
- `packages/agent-sdk/src/canvas-runtime.ts`
- `packages/agent-sdk/src/widgets.ts`
- `docs/research/collab-like-team-bots.md`

## Verification and release boundaries

- Run affected worker/package TypeScript checks and Vitest suites, touched root unit tests, and
  `git diff --check` for each code substep.
- Staging browser acceptance after P2, P3, and P5 uses two throwaway accounts, a host bot, a guest
  bot, and read-only acceptance. Verify caller billing, private-chat isolation, owner approval for
  writes, and removal. Record request/session/run IDs; keep live GLM spend under the authorized
  budget and respect quota caps.
- Staging deployment runs through reviewed CI workflow. Do not apply migrations by hand. Production
  deploys and destructive cleanup of legacy schema remain blocked for separate authorization.

## Completion

The final checkpoint marks every phase verified or blocked with an exact resume condition and lists
all rulings. Ownership transfer, admin oversight, privacy and billing must pass their tests before
the plan is complete. The only owner-approval items are destructive legacy-schema cleanup and any
production deployment.
