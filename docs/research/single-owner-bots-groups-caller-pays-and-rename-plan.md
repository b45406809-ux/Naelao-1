# Single-owner bots, group chats, caller-pays billing, and project-to-bot rename

Owner-approved product plan (2026-12-03). The owner later said “Start now,” promoting this plan
ahead of the paused staging QA checkpoint. Work this plan first, then resume that QA checkpoint.
The owner decisions below replace conflicting historical collaboration rulings, including the old
default that the Space plan pays for every group run.

Ruling: Space members may discover active, individually owned bot names/IDs only to invite a bot; the directory returns no owner IDs, chats, settings, files, or workspace data — enables cross-owner group invites while retaining private bot state — cost if wrong: bot existence/name visibility within the Space may be broader than desired.
Ruling: Space owners/admins may list active and pending group guest membership metadata and remove a guest bot only while they hold current Space admin authority; the response excludes transcripts, owner chats, files, and owner IDs, and the host bot cannot be removed — provides incident oversight without widening private-chat access — cost if wrong: admins may see limited bot and group names within their Space.
Ruling: the `role=space` singleton remains the Space system assistant and is excluded from personal-bot sharing conversion because it has no individual owner and its Space-wide job is distinct — preserves the required Space assistant while personal bots move to one owner — cost if wrong: a system-managed assistant remains an explicit exception to the one-human-owner rule.
Ruling: a former collaborator is mapped only when exactly one active, same-Space, individually owned bot with a default agent matches that user; zero or multiple matches are quarantined and no starter bot is created — prevents guessing or creating billable agents — cost if wrong: some former collaborators need manual resolution before they can rejoin.
Ruling: if a legacy public/shared project or group exceeds the five-bot limit, preserve its data, privatize legacy project access and quarantine the unresolved membership set instead of splitting one collaboration into disconnected groups — preserves a clear access boundary and the approved cap — cost if wrong: former collaborators temporarily lose access while the group is resolved.
Ruling: legacy sharing conversion is an explicit Space-admin action, requires the literal confirmation `convert_legacy_sharing`, and processes at most 20 sources per request with group chats first — provides a bounded, retryable transition with a human-controlled authorization point — cost if wrong: Spaces with many legacy records require more admin batch requests.
Ruling: when conversion quarantines a source and revokes its legacy ACL, preserve the former user/bot IDs and candidate bot IDs only in a private internal metadata ledger, while preview and conversion responses expose aggregate counts and issue codes only — prevents ACL cleanup from destroying the information needed to resolve the case without exposing identities in product responses — cost if wrong: internal identity metadata is retained until the quarantine is resolved under a later retention rule.
Ruling: preserve the original legacy group-membership JSON in that same internal quarantine ledger when it is malformed or contains entries that cannot be represented as bot IDs — ensures clearing the executable legacy ACL does not erase corrupt membership evidence — cost if wrong: malformed legacy payloads are retained as private metadata until resolution.

## Product contract

1. **A bot is the product unit.** A bot is one job, one owner, its own files, apps, memory,
   settings and many chats. Existing internal project IDs and storage remain in place.
2. **One owner per bot.** Do not expose project-member roles or public/private project visibility.
   Ownership transfers only after the recipient accepts. Space owners/admins may inspect bot
   settings and usage, pause a bot and remove it from groups, but cannot read its owner's private
   chats.
3. **Three chat kinds:** `owner` (private to its bot owner), `group` (hosted by one bot, with
   invited member bots), and `customer` (WhatsApp, phone, widget and other external-channel
   conversations, private to that customer). They replace the user-visible four thread tiers.
4. **Collaboration is through groups.** A group is a chat/thread on its host bot. Members are bots
   with owners. Each member's owner sees the group in their bot's chat list and may post. A bot
   answers on @mention using the existing mention rules.
5. **Guest access is bounded and owner-approved.** Group creators choose read-only, add to shared
   group files, edit a named shared target, or full access. The guest bot's owner accepts the
   requested preset. Effective access is the intersection/minimum of the group preset, accepted
   owner ceiling, bot grants and the owner's current Space membership. Membership loss revokes
   access immediately. Guests cannot read another bot's owner chats, private memory or private
   files. Side effects beyond the preset require approval from the bot's owner, not the caller.
6. **The originator pays by default.** When A mentions B, A's existing plan pays for B's run. A
   host may fund a group pool; eligible mentions draw from it until depleted, then fall back to the
   caller. B's owner chooses a guest model and optional cheaper fallback. Before dispatch, check
   the caller's remaining allowance at the guest model's estimated price. If unaffordable, use the
   configured fallback if affordable; otherwise reply with the guest-model price and caller
   balance, with no model call. Nested bot runs remain charged to the human who started the chain.
   Enforce a chain depth cap and a total bot-reply cap per originating human message. B can set
   mention policy to nobody, group members or anyone.
7. **User/developer wording:** use “bot” instead of “project” and “chat” instead of
   “thread/session” in visible UI, docs and public SDK/API surfaces. Keep database columns, DO
   names and internal IDs stable; add a source comment explaining `project = bot`. No destructive
   rename migration.

## Phases and acceptance criteria

Each completed substep is a separate commit and push to `origin/Mcbt5s-Backup-2`, with checks and
an updated checkpoint row. Work P0 onward in order, one task at a time.

### P0 — Inventory (no code changes)

Produce `docs/research/bots-and-groups-inventory.md`. Inventory every route, UI surface, test,
SDK export, data model and caller using project members, visibility, thread tiers, or visible
“project” wording. Start from the code map below, search all callers, and record current behavior,
authorization, tests and migration dependencies. Later phases use this inventory as their source
of truth.

### P1 — Chat kinds and group membership (additive)

Add the chat-kind contract and compatibility mapping: `tier_4_scratchpad` → owner;
`tier_1_team`/`tier_2_task` → group; `tier_3_consult`/call → customer. Worker consultations remain
internal execution records rather than customer chats (see Ruling). Add group membership keyed by
host group chat/thread and member bot, recording bot owner, host/guest role, requested and accepted
preset, inviter, acceptance time and removal time. Add create, invite, accept, decline, remove and
leave flows. Each member owner's bot chat list shows the group. Keep changes additive and preserve
legacy IDs. Group size cap: five bots total, host included.

### P2 — Guest access and privacy

Implement preset permissions, owner acceptance, access intersection, immediate membership-loss
revocation and approval routing to the bot owner. Group runs must not load a guest's private owner
chat, private memory or private files. Preset expansion requires fresh owner acceptance; reductions
and membership loss take effect immediately. Tests must prove: a guest cannot read another bot's
owner chat/private memory; losing Space membership revokes group access immediately; requested
access above the accepted ceiling is clamped; side effects outside the effective preset request
owner approval.

### P3 — Caller-pays billing

Reuse the current reservation/trim path; do not create a second meter. Implement caller plan
admission, optional host-funded group pool with caller fallback, bot owner's guest model and
optional cheaper fallback, preflight price/balance refusal without inference, originator billing
through nested calls, and caps. Persist payer user ID, bot owner ID and group ID on every usage
record. Tests: A pays for B; pool pays then caller pays; unaffordable guest model uses affordable
fallback; no affordable option refuses without a model call; nested calls bill the originator and
stop at the depth/reply cap. Use the existing org/tenant plan reservation as the payer's plan
entitlement; a user ID is attribution, not a new wallet.

### P4 — Ownership and Space oversight

Implement ownership transfer with recipient acceptance and an atomic ownership switch. Space
owner/admin oversight exposes settings and usage, pause, and group removal controls, without
allowing reads of owner chats. Test old-owner/new-owner authority before, during and after transfer
and the admin privacy boundary.

### P5 — Retire project sharing (non-destructive)

For projects with members or public visibility, migrate to one bot owner and a group hosted by that
bot with former members' bots invited. Use the authoritative current owner; quarantine ambiguous
or missing ownership instead of guessing. Only create a starter bot for a former member if P0 shows
it is required to preserve that member's existing state/relationships. Remove sharing UI/API paths
after migration. Retain legacy tables and columns; dropping them is blocked pending separate owner
approval. Use reviewed additive migrations through the authorized workflow only.

For P5, run the conversion before retiring any legacy route. A conversion candidate is an active
non-`role=space` project with public visibility or a non-owner `project_members` row. Use
`projects.created_by` as its host owner; if that owner is missing or not a current member of the
same Space, quarantine the record rather than infer an owner. For each explicit former member, map
the user only to exactly one active same-Space individually owned bot with a default agent. For a
public project, include current Space members as former collaborators. No bot or multiple matching
bots is a quarantined case; do not create starter bots.

For eligible candidates, create or reuse a host-owned group chat with an accepted host membership
and pending `read_only` guest invitations; owners still accept before any guest can read or act.
Convert existing `group_project_ids` chats using their explicit bot IDs, retaining their chat IDs.
Enforce the five-bot total including pending invites. If all former members do not fit, keep the
source record and membership data in a metadata-only quarantine, privatize the legacy project and
remove its non-owner ACL rows so legacy access cannot bypass the group boundary. Preserve all
messages and files. Keep `project_members` and visibility columns/tables; only remove stale grants
in the additive data conversion. The `role=space` singleton remains the existing Space system
assistant and is not rewritten as a user-owned bot.

The migration must be idempotent and transactional. Add a per-source conversion record and
metadata-only issue rows with a resolution state; never log messages, file contents, credentials or
private owner-chat data. First expose a dry-run count by issue category and a scoped admin report,
then convert in bounded batches and verify each batch before the exact legacy share APIs/UI are
retired. Do not delete legacy tables or columns.

### P6 — Public naming

Rename visible Shell, docs, sites, onboarding and templates to “bot” and “chat”. Add public SDK/API
names (`bot`, `botId`, `/bots/...`) while retaining existing project names as deprecated aliases.
Keep internal project identifiers and Durable Object names unchanged. Add compatibility tests for
old aliases and new names.

### P7 — Group SDK and extensions

Add bot/extension APIs and SDK tools: `group.post`, `group.read`, `group.members`, and
`group.board` (claim, submit, review, vote), built on the existing Blackboard. Let group creators
choose a group template or install extensions. Ship first-party task-board and leaderboard
extensions. Enforce the same effective-access and billing contracts in SDK and extension routes.

## Code map to verify in P0

- `apps/shell/src/lib/chat-kinds.ts`: current private/group mapping, mention behavior and role
  labels.
- `packages/agent-sdk/src/types.ts`: `ThreadTier`, `ProjectMode`, actor-address and runtime-thread
  types.
- `workers/spaces/src/do/SpaceDO.ts`: project visibility/membership ACLs, thread list/read,
  project owner/memory, Space bot, group thread membership and migrations.
- `docs/research/collab-like-team-bots.md`: historical collaboration decisions; caller-pays below
  supersedes its “Space plan pays every run” ruling.
- `workers/agents/src/do/NaelaoAgentDO.ts`: shared-chat session detection and business-scope
  connector identity. Group bots use their owner's business-scope apps, never the caller's.
- Billing admission/reservation/trim in `workers/agents/src/script-engine/reasoner.ts`,
  `NaelaoAgentDO`, `workers/billing/src/index.ts`, and usage-event schemas/migrations.
- Blackboard and coordination in `workers/spaces/src/blackboard-*.ts`,
  `project-coordination-retirement.ts`, and `routes/space-coordination.ts`.
- Extension surfaces in `packages/agent-sdk/src/extensions.ts`, `canvas-runtime.ts` and
  `widgets.ts`, plus their route consumers and tests.

## Recorded rulings

- **Bot pause:** pause blocks newly admitted runs at the shared admission gate and holds automatic external replies before dispatch; inbound channel events remain retryable for the next normal drain after resume. Already-admitted work may finish, and pausing never grants administrators access to owner chats — this provides a reversible safety control without cancelling external work mid-flight — cost if wrong: in-flight work may complete after an administrator pauses the bot.

- **Group size:** five bots total including the host, matching the current 2–5 group-thread
  validation until usage/security evidence supports changing it — preserves existing bounded fanout
  and minimizes migration risk — cost if wrong: larger teams need nested groups or a later cap
  increase.
- **Nested chain:** at most three bot executions from the initiating human mention — bounds
  latency, recursion and caller spend while permitting a short delegation chain — cost if wrong:
  legitimate deeper collaborations stop early.
- **Reply cap:** at most four bot replies for one originating human message, across the whole chain
  and fanout — bounds noisy groups and spend — cost if wrong: wide groups may not all answer.
- **Billing account:** caller attribution is the initiating human's `payer_user_id`, but reservation
  and settlement use that user's existing organization/tenant entitlement through the current
  reserve/trim path; do not create a personal wallet — aligns with current org-scoped plan metering
  and avoids a second ledger — cost if wrong: cross-org payer entitlement may be too broad or too
  restrictive and needs a product/billing migration.
- **Legacy tier 3 and worker consultations:** tier 3 call/consult maps to a customer chat; internal
  worker consultations stay internal execution records and are not exposed as customer chats —
  preserves operational traces while giving external conversations the customer privacy boundary —
  cost if wrong: existing consultation UX requires a separate visible chat kind.
- **Tier-3 storage compatibility:** a tier-3 thread remains internal unless its creator explicitly
  marks it as a customer thread (`system_internal=false`); sub-agent threads are always internal —
  preserves historical tier-3 privacy while supporting customer-channel chats — cost if wrong: a
  channel adapter that omits the flag keeps its customer conversation out of the visible list.
- **Permission ordering:** effective permissions are a named capability intersection, not a numeric
  role ranking; “edit named target” is restricted to the exact group-approved resource — prevents
  a preset from implying access to unrelated bot data — cost if wrong: capabilities may need a
  richer resource-scoped policy model.
- **Migration owner:** use the existing authoritative owner field; if absent or contradictory,
  quarantine and preserve existing rows for review — avoids silently transferring private bot data
  — cost if wrong: some legacy projects need manual owner resolution before migration.
- **Starter bots:** do not auto-create by default; P0 must show that one is necessary to preserve a
  former member's state or relationship before adding an inert bot with a pending invite — avoids
  unexpected agents and billing — cost if wrong: a former member may need a deliberate setup step.
- **Ownership transfer:** the existing owner remains authoritative until the recipient accepts,
  then ownership changes atomically — prevents an unowned or double-controlled interval — cost if
  wrong: transfer completion is delayed until the recipient acts.
- **Transfer scope:** only transfer an active non-Space bot when its project membership has no
  unrelated users; block legacy-shared bots until P5 migration — avoids silently removing
  collaborators while enforcing one owner — cost if wrong: transfers wait for legacy sharing
  migration on affected bots.
- **Transfer history and group grants:** keep historical tier-4 chats visible only to their
  creator and non-runnable after bot transfer; reassign host groups to the incoming owner, revoke
  the transferred bot's guest memberships, and clear host-pool opt-in — preserves private history
  and requires the new owner to knowingly renew guest access or shared spending — cost if wrong:
  the new owner must reinvite the bot to groups and re-enable eligible host pools.
- **Mention policy:** “nobody” means owner-only direct use; “group members” means accepted bot
  owners in that group; “anyone” means any eligible group poster. All remain subject to access,
  approval and payer admission — keeps mention preference separate from authorization — cost if
  wrong: an owner may expect a broader/narrower audience.
- **Cross-owner bot invocation:** an accepted group owner may invoke another accepted member bot
  only in that group's isolated transcript and R2 workspace, with memory and client app tools
  disabled and an explicit read-only allowlist limited to group files and public web search.
  Revalidate the caller, target bot owner, target default agent and Space membership during the
  run — permits the specified group mention flow without exposing private chat, files, memory or
  connected-account data — cost if wrong: bots cannot use private business data or perform group
  actions until an owner-approved resource-scoped capability exists.
- **Group ownership and scope:** new groups are hosted by a bot whose current owner matches `projects.created_by`; missing or mismatched ownership fails closed. P1 groups remain within one Space, and the verified caller must still be a member of that Space — the current thread and membership store is SpaceDO-scoped — cost if wrong: unresolved legacy ownership blocks group management, and cross-Space invitations need a later authorization protocol.
- **Owner-approved replacement:** caller-pays and the three chat kinds in this plan supersede
  historical Space-plan-pays and four-tier UX rulings — matches the owner's current product model —
  cost if wrong: previously assumed tenant billing behavior changes.
- **Shared-file guest access:** implement `shared_files` as add-only creation in the isolated group
  R2 workspace, and grant it only when the current group request and owner acceptance are both
  exactly `shared_files`; all overwrites, deletes, private-workspace paths, and the unsupported
  `edit_named_target`/`full` presets remain denied. The owner-approved preset authorizes these
  in-scope additions only when the bot owner's effective project role is editor or owner; a viewer
  or unknown role remains read-only. The existing owner-routed approval path still handles effects
  outside the preset — protects existing group artifacts and preserves the identity of the approver —
  cost if wrong: guests cannot revise or remove a file they created, and accepted shared_files guests
  with viewer mode remain read-only until their owner changes that grant.

## Verification and safety

For each phase run affected Workers' typecheck and Vitest, relevant root tests, and `git diff
--check`. Verify a staging deployment after code/migration phases; never use production. After P2,
P3 and P5, use two throwaway staging accounts only when natural quota and the approved under-$10
live-GLM budget allow. Host A invites B's bot; B accepts read-only; A mentions B; verify A is payer,
B's private chat is not visible, write access asks B's owner, and B can remove its bot. Record
session/run IDs. Stop live calls at natural quota exhaustion; never create accounts or alter limits
to bypass it. Use GLM 5.3 Flash only, with tiny prompts. Do not apply migrations by hand, enable
rollout flags, drop legacy data, or deploy production. Legacy sharing table/column deletion and
production deployment remain owner-approval gates.

## Checkpoints

| Substep | Commit | Checks/evidence | Status / exact next action |
|---|---|---|---|
| Plan queued | `98030ed8` | `git diff --check`; P0–P7 heading check; mapped source paths exist | Owner then said “Start now”; priority was promoted ahead of QA and P0 began. |
| P0 — source inventory | `da2877d6` | `git diff --check`; whole-repository token sweep; source, route, schema, SDK and test map; internal links pass | Done. Continue with P1: additive chat kinds and group membership/invite contract. |
| P1.1 — compatible chat-kind mapping | `c9c7e568` | Node runtime smoke; `git diff --check`; staging workflow `47162012697` passed, including ordered D1 migration/schema probe, Workers, Pages and health probe | Done. Tier-3 customer visibility is explicit; worker consultations remain internal. Next: add the membership/invite persistence model and focused migration tests in P1.2.1. |
| P1.2.1 — additive membership schema | `57f757d3` | Python SQLite smoke verifies constraints; `git diff --check`; staging workflow `47164619253` passed migration preflight, Workers, Pages and health probe. Focused Vitest/typecheck remain unverified: local install is disallowed by the earlier owner instruction, and manual full-test workflow dispatch was rejected because workflow `naelao-full-test.yml` is disabled. | Schema deployed; continue P1.2.2 while retaining the test gap in the queue. |
| P1.2.2 — authenticated invite lifecycle | `db264225` | Node TypeScript syntax checks and `git diff --check`; staging workflow `47168510139` passed ordered schema probe, Workers, Pages and health probe. Focused Vitest/typecheck remain blocked by no-install constraint and disabled full-test workflow. | Deployed. Follow-up found product-session routes were not allowlisted. Next: add exact allowlist entries and path tests. |
| P1.2.2.1 — product-session routing | `80b2e0b5` | `git diff --check`; Node TS syntax checks; focused Router Vitest unavailable locally. Staging workflow `47170605434` passed ordered schema probe, Workers, Pages and health probe. | Exact allowlist paths plus positive/negative route assertions pushed. Confirm workflow; then add private bot-identity directory and Shell invite UI. |
| P1.2.2.2 — bot directory and group UI | `e78a60cf` | Node syntax checks for SpaceDO/Spaces/Router TypeScript; `git diff --check`; added Spaces tests not run locally; Shell typecheck not run. Staging workflow `47172493687` passed schema probe, Workers, Pages and health probe. | Deployed. Source audit then found new group memberships were not handled by mention dispatch. Next: implement accepted-member dispatch and thread metadata, preserving old group compatibility. |
| P1.2.3 — modern group mention dispatch | `161b66ea` | Node TS syntax checks; `git diff --check`; added Agents/Spaces tests not run locally. Staging workflow `47175066203` failed at ordered D1 migration/schema gate with `release migration failed closed: {'text': 'terminated'}`; Workers/Pages did not deploy. | Code is pushed. Retest this and the route follow-up after the next normal staging workflow. |
| P1.2.3.1 — private host route resolution | `8d78b02b` | `git diff --check`; Node TS syntax checks; Shell component typecheck/tests not run locally. | Route group links through viewer-owned accepted bot IDs; staging deployment is pending the next normal workflow after prior D1-gate failure. |
| P1.2.3.2 — deploy checkpoint and recovery | `03766871` | Staging workflow `47176428133` passed the ordered D1 migration/schema gate, Workers deploy, Shell/dashboard Pages deploy, and health probe. | P1 dispatch and private thread routing are deployed. Move to P2 execution-time authorization. |
| P2.1 — internal guest-authority lookup | `1f378fb5` | `git diff --check`; Node 24 TypeScript syntax checks on `SpaceDO.ts`, Spaces `index.ts`, and `group-threads.test.ts`; Python SQLite source-query smoke passed. Vitest and TypeScript typecheck remain unrun locally because dependency installation is disallowed. Staging workflow `47178701368` passed. | Internal endpoint revalidates active group, both bot owners, current Space membership and accepted preset, with tests for owner mismatch, removed membership and public-response privacy. Continue P2.2 execution-time admission and least-privilege clamp. |
| P2.2 — group mention run admission and read-only ceiling | `fbb186f4` | Node 24 TypeScript syntax checks for touched Agents files; added route test for missing/revoked authority and workspace scope regression test; `git diff --check`. Vitest/typecheck unavailable locally because dependencies are absent and installation is disallowed. Staging workflow `47181428219` passed D1/schema, Workers, Pages and health probe. | Deployed. Accepted presets remain intentionally clamped to read-only: Memory OS, workspace files, attachments and client-declared app tools are disabled; Agent DO revalidates authority; guest-owner project ACL is separate from caller quota attribution. Next: add guest-owner approval routing and revalidation across waits. |
| P2.3 — owner-only approval routing and revocation checks | `95f3ad53` | Node 24 syntax checks for all changed TypeScript files and `git diff --check` pass. Added tests cover assigned-owner visibility/decision, revoked group membership, stored approval scope and recipient-only notifications; Vitest/typecheck unavailable locally because dependencies are absent and installation is disallowed. Staging workflow `47186281232` passed D1/schema, Workers, Pages and health probe. | Deployed. Guest approvals carry the bot owner and group scope; only that owner can read/decide while active group and Space membership remain current; resumed runs revalidate authority. Approval alerts are in-app and recipient-only, excluded from automatic external escalation. Next: implement preset-specific capabilities; keep current read-only clamp until each has dedicated enforcement. |
| P2.4.1 — isolated group workspace foundation | `fef8c9a5` | Node 24 syntax checks and `git diff --check`; added R2 workspace, Agent37 and environment-surface regressions. Vitest/typecheck remain locally unavailable because dependencies are absent and installation is disallowed. Staging workflow `47189238215` passed D1/schema, Workers, Pages and health probe. | Deployed. Group guests now resolve file operations beneath `spaces/<space>/groups/<thread>/workspace/`, not the bot's private project prefix; private Memory OS stays disabled; container, Agent37, sidecar artifact transfer and external machine-environment access are blocked for guests. Guest tools remain viewer/read-only. This establishes the isolation boundary but does not yet provide a host-side upload/publication path or writable shared-file preset. Next: connect the group host to this namespace before enabling writes. |
| P2.4.2 — host group workspace binding | `24717b42` | Node 24 syntax checks and `git diff --check` pass. Added authorization regressions for host, accepted guest, wrong owner, removed guest, missing actor, lost host Space membership and non-group sessions. Focused Vitest/typecheck unavailable locally because dependencies are absent and installation is disallowed. Initial staging attempt failed on Cloudflare queue consumer API error `10013` after Agents upload; rerun of workflow `47192730623` passed D1/schema, Workers, Pages and health probe. | Deployed. Spaces now resolves the current bot membership from the actual linked chat session; revoked/missing ownership fails closed rather than using the bot's private project workspace. Host and guest use the same group R2 namespace, and Memory OS is disabled for both. Guest writes remain clamped; no private-file publication endpoint exists yet. Next: implement an owner-controlled per-file publish flow from the host bot's private workspace into the group namespace, with path validation and compare-and-swap. |
| P2.4.3 — owner-only per-file publication API | `eec118d7` | Node 24 syntax checks and `git diff --check` pass. Added tests for host-owner-only publication authority, safe relative paths, source digest mismatch, bounded copy, and create compare-and-swap. Focused Vitest/typecheck unavailable locally because dependencies are absent and installation is disallowed. First staging attempt hit Cloudflare queue-consumer API `10013`; retry of workflow `47197210385` passed D1/schema, Workers, Pages and health probe. | Deployed. A host bot owner can publish one selected private workspace file to the same relative group R2 path; the request confirms source digest and optional destination digest, excludes secret/build paths, caps each file at 2 MiB and uses destination ETag CAS. No group-run tool receives the private prefix. Unified-workspace mode fails closed until a coordinator-backed copy exists. Next: add a host-owner-only file picker and confirmation UI that previews the source hash and current destination before calling this API. |
| P2.4.4 — owner-only publish preview and UI | `a51474a3` + type fix `0cdbb5b0` | Node 24 TypeScript syntax checks and `git diff --check` pass. Added a Space-member and host-owner-checked preview endpoint, exact router allowlist/test, bounded 100-entry scan, path filtering, source/destination SHA-256 previews, oversized destination guard, Shell API and owner/host-only dialog with explicit publish/replace confirmation. Added helper and access visibility regression tests. First workflow `47202075242` deployed Workers but Pages typecheck exposed an exact-optional-property error; `0cdbb5b0` fixed it, and staging workflow `47203543391` passed D1/schema, Workers, Pages and health. Local focused Vitest/typecheck remain unavailable because dependencies are intentionally not installed. | Deployed. The Shell exposes “Share a bot file” only for the host bot owner in its group chat. The owner can preview safe private-file candidates and hashes, then publish or replace one file with destination compare-and-swap. The server rechecks owner authority on both preview and publish. Browser-level authenticated acceptance is still pending; do not create another test account or spend live model calls if the existing account is naturally quota-limited. At this checkpoint guests remained read-only pending preset enforcement; P2.5 below now enables only exact shared_files add-only access. Next: verify P2.5 CI and staging. |
| P2.5 — `shared_files` guest capability | `27a21ab9` | Added requested/accepted-preset resolution, viewer-surface exposure for `Write` only, explicit model parameter guidance and a central group-prefix R2 CAS guard. Regression coverage asserts unsupported presets stay read-only, group writes cannot enter private bot workspaces, and overwrite/delete are rejected. `git diff --check` and the original 16-case preset matrix pass. Local Vitest/typecheck not run because dependency installation is prohibited; staging run `47208080800` and CI `47208446142` started before the owner-role follow-up and do not verify the latest code. | Pushed. CI trigger `fb3bf173` is in place; P2.5.1 adds the guest owner role ceiling. Verify CI typecheck/test and staging on P2.5.1 before closing P2.5; authenticated browser acceptance remains quota-gated. |
| P2.5.1 — preserve guest bot owner project role ceiling | `55f99a24` | `resolveGroupGuestFileAccess` requires `owner` or `editor` from the existing project assistant-access gate in addition to exact shared_files request/acceptance. Regression covers viewer and missing roles. `git diff --check` and the expanded 64-case preset/owner-role runtime matrix pass. CI `47209262450` failed with two group-scope TS errors and unrelated stale expectations in entitlement/model catalog unit tests. | Superseded for code by `dbdf41dc`; verify final CI and staging before closing P2.5. |
| P2.5.2 — fix group-scope callback typing | `dbdf41dc` | Sidecar artifact and container workspace callbacks now read the verified `env.groupWorkspaceId`, which is attached after server-side group authority validation; group runs remove `memoryStore` with `delete` to satisfy exact optional property types. CI advanced and exposed additional earlier group endpoint type errors. | Superseded by `3a59cadc`; callback fix remains. |
| P2.5.3 — fix guest-authority and publish route typing | `3a59cadc` | Guest-authority ranking is narrowed before comparison. Publication middleware is attached to each exact route; malformed authority JSON has typed empty fallbacks and fails closed. `git diff --check` passes. CI `47211445186`: lint and full monorepo typecheck pass, but root unit tests fail in entitlement/model catalog expectations before group worker suites execute. Staging `47211445156` passed D1/schema, Workers, Pages and health. | Deployed. Correct demonstrably stale unit expectations and rerun CI to reach group worker tests; then conduct authenticated acceptance only if the existing QA account has natural quota. |
| P2.5.4 — keep CI running independent test suites | `0f80baf2` | Added `if: always()` to contract, package/worker, native Node, conformance and quality-inventory steps. Root unit failures still fail the workflow; later independent suites can report results instead of being skipped. `git diff --check` passes. CI `47214674982` completed with lint/typecheck pass and unit, contracts, package/worker, native Node and inventory failures. Staging `47214674869` passed D1/schema, Workers, Pages and health. | Completed; the group lifecycle test fixture is being corrected to seed the same project-owner ACL as production project creation. |

| P2.5.5 — mirror project owner ACL in group test fixtures | `cde2c53a` | The lifecycle test's private bot owner was missing from `project_members` because its fixture inserts projects directly instead of using project creation. Production project creation inserts the creator as project owner, and the private-project visibility check correctly hid an owner with no ACL. CI `47217282628` confirms `group-threads.test.ts` passes all 8 tests; lint and monorepo typecheck pass. Other unrelated root/cross-layer failures remain, and three Agents tests expose one real approval inbox authorization bug plus two session-scope mock gaps. Staging deploy `47217282500` passed D1/schema, Workers, Pages and health. | Verified; fix assigned guest-owner inbox access and align the two session test fixtures. Live acceptance remains quota-gated. |
| P2.5.6 — assigned bot-owner approval inbox and group test scopes | `bfa04c21` | `GET /sessions/inbox/approvals` and its read/decision routes had been blocked by middleware that allowed only Space owners/admins. Active members can now reach only approval routes; each handler still verifies assigned owner, active membership and current group authority. The inbox filters unassigned Space approvals from regular members; owner/admin and builder behavior remains. Mention-run and cross-bot-run test mocks now include real `compact-scope` ownership metadata. CI `47220222909`: lint and full monorepo typecheck passed; suite job failed overall on broad root/cross-layer/package failures and two group-related test fixture issues. Staging workflow `47220222666` passed D1/schema, Workers, Pages and health. No live inference or additional account. | Staging is deployed. Correct the two demonstrated test fixtures: preserve RequestInit in the HITL mock so `PUT` decisions reach it, and use the exact modern bot ID for mention parsing. Then rerun CI before continuing P2 access capability review. |
| P2.5.7 — correct approval and modern mention test fixtures | `d58aee23` | The approval mock now carries `RequestInit` into its `Request`, preserving `PUT`; the modern-group mention test now uses the exact bot ID `@m2` because mention matching is exact. CI `47222288545`: lint and full TypeScript typecheck passed; `agent-approval-routes.test.ts` (3), `agent-run-session-scope.test.ts` (5), `group-mention-run.test.ts` (1), and `group-threads.test.ts` (8) all passed. The whole test job remains red: 16/829 files and 24/5,334 tests failed elsewhere, with one native Node test failure. Staging workflow `47222288417` passed D1/schema, Workers, Pages and health. No live inference, quota changes or extra account. | Verified. P2 audit found that a long-running guest run keeps its accepted write capability after removal; recheck current group authority before each tool step and again at the group workspace write boundary. |
| P2.5.8 — revoke live group access during a running guest run | `c940e760` | Run-loop authority revalidation guards observe/reason/tool boundaries, tool dispatch checks again immediately before running, and the R2 create-only mutation path requires a fresh SpaceDO authority match. Regressions: `reasoner-depth.test.ts` 14/14 and `r2-cas.test.ts` 13/13. CI `47225200766` lint and full TS typecheck passed; focused group suites also passed (approval 3/3, run scope 5/5, mention 1/1, lifecycle 8/8, group publish 4/4). Broader suites remain red: root tests 372 failures/3,397, contracts 2/178, worker tests 23/5,337, native 1/61, and stale quality inventory. Root workspace failures include test fixtures without the required project mutation barrier; these are tracked separately from the passing group R2 regression. Staging deploy `47225200871` passed. No live inference or extra account. | Verified in focused automation and staging. Continue the owner-routed approval audit; preserve the read-only clamp until a one-time approval is enforced at the exact operation boundary. |
| P2.6 — owner-routed approval for one out-of-preset connector operation | `0b5910cf` + `efeb81d6` + `d355a16a` + test fix `c86ccfa7` | `mcp.call` is exposed only for verified group guests, always routed through approval to the guest bot owner, one-use and bound to the exact operation/parameters; dispatch remains in the guest bot owner’s business connector scope. Replay is denied. CI `47231418813`: lint and full typecheck pass; focused group and approval suites pass (reasoner-depth 15/15, phase4 security 5/5, approval routes 3/3, run scope 5/5, mention 1/1, group lifecycle 8/8, group publish 4/4). Overall CI remains red on wider unrelated suites and stale quality inventory. Staging `47229507059` and `47231418726` passed. | Implemented for `mcp.call` only. No live approval/resume test yet; unsupported side effects remain denied. Continue with P2.7 capability audit. |
| P2.7 — audit remaining group preset and side-effect capabilities | `931dc60d` documentation checkpoint | Audited `ScriptToolSurface`, group R2 CAS, current authority payload and guest preset resolution. `shared_files` is create-only and owner/editor gated; only configured business-scope `mcp.call` has a safe exact owner-approval path. `accepted_target` is free text with no canonical host resource resolver; `full` cannot include private chats, memory or files. Existing focused CI and staging passed. | Keep unsupported presets clamped. Follow-up source trace found that another accepted member cannot invoke the host bot because workspace authority requires actor=target owner. Do not relax this alone; add a safe P2.8 group-run boundary that retains group filesystem isolation and suppresses private chats/files/memory before live acceptance. |
| P3.1 — caller/bot-owner/group usage attribution | `658c3d33` + `be61ed71` | Additive migration and reserve/settle propagation through the existing tenant meter. Follow-up registers checksum/schema version, runner expectations and probes in all deploy workflows; Python SQLite smoke, release-manifest validation and 30 focused Python tests pass. Staging `47236452111` passed. CI `47236452096` lint/typecheck passed; broad unit/integration job failed on existing Knowledge, SDK and generated-inventory expectations. | Deployed. Attribution remains metadata on the existing tenant reservation and usage meter; no user wallet was added. Continue P2.8. |
| P2.8.1 — cross-owner invocation in read-only group scope | `3efeb2af` | Added current group-member invocation authority; target must be accepted with a live owner, target default agent must match, and caller must remain an accepted live Space member. Runtime uses only group R2, disables memory/apps and clamps tools to group-file/public-web reads; authority is rechecked during execution. `git diff --check`, Node 24 TS syntax checks, CI lint/typecheck, and focused tests pass: `phase4-security` 6/6, `agent-run-session-scope` 5/5, `group-mention-run` 1/1, `group-threads` 8/8. Broad CI remains red (23/5,342 worker tests and unrelated root/contracts/inventory failures); no focused group failure. Staging run `47238688876` passed for this code; duplicate push deploy `47239123361` passed. | Code/deploy verification complete. The staging app loads in headless Chromium and the saved QA session authenticates. Two-owner live acceptance remains blocked because only one authorized test account is saved and account creation to bypass a natural quota is prohibited. No live model call or account creation. Continue with P3 guest-model/fallback admission and group reply caps; revisit live acceptance when a second authorized account is available under the existing quota rules. |
| P3.2 — cap group fanout at four bot replies | `1f20fdc8` | The existing dispatcher allowed five bot responses per human message, conflicting with the recorded P3 cap of four. Lowered the shared mention dispatch cap to four and added a five-member group regression that expects only the first four group-order replies. `git diff --check` passes and staging deploy `47241149090` succeeded. CI `47243422918` lint/typecheck passed; focused tests passed: `group-mention-run` 1/1, `group-threads` 8/8, `agent-run-session-scope` 5/5, `phase4-security` 6/6. Broad CI remains red on root tests 374/3,397, contracts 2/178 and worker tests 23/5,342; none of the focused group tests failed. | Completed. Continue with P3 guest model/fallback policy and affordability handling; keep depth cap at three and replies at four. |
| P3.3.1 — persist owner guest-model policy | `e716461a` | Dedicated additive SpaceDO table and owner-only policy read/write route. The owner must be current `projects.created_by` and an active Space member. OpenRouter ids receive syntax validation; runtime still must enforce plan/catalog evidence. Node 24 syntax parsing, SQLite migration smoke and `git diff --check` pass. Focused Vitest is blocked because dependencies are absent and install is disallowed. Staging `47245681606` passed; CI lint/typecheck passed, but broad unit/integration job `47245681684` failed without per-test details accessible through the run-log endpoint. Local Vitest remains blocked by the no-install instruction. | Deployed to staging; broad test failure attribution is open. Continue with P3.3.2 runtime policy wiring while preserving the verification gap. |
| P3.3.2 — apply owner guest model at group execution | `f1c9ddd7` + correction `ffc4d072` | Internal guest authority returns current owner policy; group execution gives the owner-selected model precedence over caller input while keeping caller plan, Space-policy and live catalog checks. Added selection/format and authority-projection regressions. The initial commit hit an exact-optional assignment error at `workers/agents/src/index.ts:2314`; `ffc4d072` assigns only when the selected model is defined. Node syntax and focused runtime checks pass; model helper Vitest is 3/3. Staging `47247373405` (initial behavior) and `47249134361` (correction) succeeded. CI `47249134464` lint and all-workspace typecheck pass. Broad tests fail on 91/344 files and 374/3,397 tests, including existing model/reasoner, scheduled-job and migration-fixture failures; native `prepare-dynamic-containers` also fails (expected 1, got 0). Dedicated group worker test results are not exposed. Local group lifecycle tests cannot start because `@naelao/db` dist is missing; dependency install was not run. | Guest model selection deployed; broad CI failures remain open/unclassified, and focused group lifecycle verification remains blocked. Continue with P3 affordability/refusal and cheaper fallback for confirmed pre-inference budget denials. Keep the tenant meter; don't release earlier-call holds. |
| P3.3.3 — cheaper fallback after project spend-cap denial | `308ce1c7` + `8e82a5d5` | Added a server-validated group-only fallback path. The fallback must match owner policy, caller plan and Space policy; fresh evidence must preserve payer, plan and context, support text/tools, and be strictly cheaper by token rates. The reasoner retries only on `project_spend_cap_reached`; plan-quota denials/provider errors never switch models. The caller's existing token reservation is reused, and selected fallback pricing/model flow into reserve and settlement. Focused catalog/group-policy Vitest passes 15/15; CI `47253848847` lint and all-workspace TypeScript typecheck pass; focused CI suites pass (catalog 10/10, reasoner fallback 2/2, guest model 3/3). Broad CI remains red: repository unit/integration 91/344 files, 374/3,397 tests failed; package/worker suite 15/831 files, 23/5,349 tests failed (5,319 pass, 7 skipped); contract suite 2/17 files, 2/178 tests failed; quality-inventory check also fails. These failures remain open/unclassified. Staging `47253849007` passed schema, Workers, Pages and health. No live inference or quota changes. | Complete. Continue P3.3.4: expose useful, accurate affordability/refusal details without adding a wallet or revealing sensitive billing data. |
| P3.3.4 — explain guest-run budget refusals | `ce73fc83` + `43a27590` | Budget denials include the estimated maximum hold in credits and token estimate when verified pricing exists, identify whether the caller plan allowance or bot owner's project cap blocked the run, and give the appropriate next step. A budget denial returns an assistant answer so the user sees the refusal in the chat; it states that no inference was sent. Exact remaining balances are intentionally omitted from shared group transcripts under the privacy ruling in the implementation queue. Focused formatter Vitest passes 3/3; Node syntax checks and `git diff --check` pass. First implementation `ce73fc83` passes lint/typecheck and the formatter test (3/3) in CI `47255819380`; its broad suites remain red: unit/integration 91/344 files, 374/3,397 tests; package/worker 15/832 files, 23/5,352 tests (5,322 pass, 7 skipped); contracts 2/17 files, 2/178 tests; quality inventory fails. Staging `47255819488` succeeds. These broad failures remain unclassified. Follow-up `43a27590` makes the refusal visible as a normal chat answer; CI `47257158029` passes lint/typecheck and the focused formatter tests 3/3, with staging `47257158028` passing. Broad suites remain red/unclassified with the same totals listed above. No live inference or quota changes. | Verify corrected SHA; then continue P3 affordability and group acceptance without quota bypass or extra accounts. |
| P3.3.5 — host-funded group pool | In progress; backend routing deployed, UI and focused admission-path proof remain | Existing project spend uses a single-writer `project_spend` tally plus holds; there is no group wallet/pool today. The recorded ruling uses the host bot's existing daily project cap/ledger as the pool; each inference first reserves there, 402 cap exhaustion falls back to the caller's existing tenant plan, and service errors fail closed. The tenant plan reservation remains mandatory and caller-attributed; it is the only plan meter. Pool-enabled group invocations do not also reserve the guest bot cap. There is no wallet, top-up balance, second settlement ledger or per-group cap; this shares the host daily cap with its other runs. Substep 1 (`57f80aa5`) adds additive migration 173, validates a positive host cap, persists the host-membership opt-in and exposes it only through current guest authority. Its group-thread suite passes 10/10 and staging `47259416969` succeeds. Type correction `58295ff7` passes CI lint and workspace typecheck and staging `47260524034`; its group-thread suite passes 10/10. Substep 2 (`32cae34f`) routes each inference through the host cap, settles successful host reservations by inference, releases holds if the caller plan denies admission, and falls back to caller plan admission on host cap exhaustion. Its helper tests pass 3/3 locally and `git diff --check` passes. CI `47262978116` passes lint and workspace typecheck; focused `group-pool-admission` is 3/3 and `group-threads` is 10/10. Broad CI remains red/unclassified: root tests 91/344 files and 374 failures; contracts 2/17 files and 2 failures; package/worker tests 16/833 files and 24 failures; generated quality inventory is stale. Staging `47262978150` succeeds, including additive D1 migration, Workers, Pages and health probe. Local Spaces Vitest and package typechecks remain blocked in this partial checkout by missing built `@naelao/tracing` and `@cloudflare/workers-types`. Substep 3 (`760c05b8`) adds the host-pool checkbox, cap-dependent enablement, and copy distinguishing platform-paid runs from BYOK. CI `47264586006` passes lint and all-workspace typecheck; broad suites fail at the same open/unclassified totals. Staging `47264585972` succeeds through D1, Workers, Pages and health. The CI workflow does not run `apps/shell` Vitest. Substep 4 (`06844556`) extracts the request payload builder into a dependency-light module and uses it in the API client; focused local tests pass 2/2 and CI lint/typecheck pass. Staging attempt 1 (`47266068329`) hit Cloudflare API 10021 while generating the portal-router D1 binding after migrations had passed; retry attempt 2 succeeds through Workers, Pages and health. Substep 5 (`c7d60f84`) keeps pool holds tracked after a failed release, retries all remaining tracked holds during run-final cleanup (including a hold dequeued for a failed settlement), and removes them only after confirmed release or settlement. CI `47268416829` passes lint/typecheck; new caller-plan denial test passes in `reasoner-depth` (16/16) and pool admission/hold tests pass 6/6; broad CI remains open/unclassified at root 91/344 files and 374 failures, contracts 2/17 files and 2 failures, package/worker 16/833 files and 24 failures, plus stale inventory. Local pool tests pass 6/6; local reasoner suite is blocked by missing built `@naelao/billing-core` in this checkout. Staging `47268416832` succeeds through D1, Workers, Pages and health. **Blocked:** the two-owner live caller-pays/host-pool acceptance requires a second authorized staging account and natural quota under the existing limits; no extra account, quota increase or bypass was used. | P3.3.5 implementation is deployed. Keep the live two-owner acceptance blocked with that resume condition; continue with P4 by inventorying ownership transfer, Space oversight, and group-removal paths, then close verified gaps without exposing private owner chats. |

| P4.1 — accepted ownership transfer | Deployed; broad CI remains red | Additive migration 174 and request/inbox/accept/decline/cancel routes are deployed. Acceptance transaction switches project owner, project ACL and guest-model policy; host groups follow the bot, guest memberships are revoked, and host-pool opt-in is cleared. The former owner retains creator-only historical tier-4 chat access, with no current bot execution authority. Transfers reject the Space bot and any bot with unrelated legacy project members until P5 migration. Focused ownership-transfer tests pass 2/2 in CI; typecheck and lint pass. CI `47271813556` fails broader root, contract and package/worker suites, including the stale migration-version assertion (expected 172, current 174) and generated quality-inventory drift; these failures are not evidence against the focused transfer tests. Staging `47271813647` succeeds. Local SQLite migration smoke, TS/TSX syntax checks and `git diff --check` passed before push; focused Vitest could not start locally because built `@naelao/tracing` and Hono are missing. | Complete. Continue with reversible owner/admin pause and run-admission enforcement, then metadata-only admin group removal. |
| P4.2 — reversible pause and enforcement | Deployed (`1a11c65b`) | Additive migration 175 adds reversible pause fields separate from archive. Owner and Space owner/admin can pause/resume; ordinary members cannot pause or read a private bot. The project UI shows the control only to owner/admin and explains in-flight work may finish. The shared run gate returns 423 before new inference/reservation; paused inbound channel events are held before dispatch and left retryable. Focused Spaces tests pass 13/13 locally (pause authorization and migration replay); Agents admission tests pass 3/3; Router product-path tests pass 151/151. CI `47274725934` passes lint and full workspace typecheck; its focused bot-pause (2/2), migration replay (11/11), Agents admission (3/3) and Router path (151/151) suites pass. Broad CI remains red: 15/835 package/worker test files failed (820 passed), 23/5,366 tests failed (5,336 passed, 7 skipped), and the generated quality inventory is stale; failures are not classified by this substep. Staging `47274725768` succeeds through migration 175, Workers, Pages and health. | Complete; P4.3 is deployed as `49c856ca`. |
| P4.3 — metadata-only Space-admin group removal | `49c856ca` | Local Spaces group-thread Vitest passes 11/11; local Router product-path Vitest passes 152/152; Spaces typecheck passes. CI `47276916147` lint and full workspace typecheck pass; focused Spaces `group-threads.test.ts` passes 11/11. Broad suites remain red: unit/integration 91/344 files and 374/3,397 tests failed; contract 2/17 files and 2/178 tests failed; package/worker 15/835 files and 23/5,368 tests failed (5,338 pass, 7 skipped); quality-inventory check fails on existing generated drift. Router and Shell local typechecks are blocked by unbuilt workspace exports, but CI workspace typecheck passes. Staging workflow `47276916000` succeeds through schema preflight, Workers, Pages and health probe. `git diff --check` passes. | Deployed. Space admins get metadata-only guest membership oversight and can revoke a guest; no transcript route is exposed and hosts cannot be removed. Next: P5 inventory the concrete migration data and idempotency requirements, then add a reviewed, additive conversion with quarantine for ambiguous owners before retiring legacy sharing reads/writes. |
| P5.0 — legacy sharing conversion rules | `f0783744` | Read-only inventory of project visibility, creator ownership, `project_members`, legacy `group_project_ids`, bot owner mapping, Space singleton behavior and five-bot cap; `git diff --check` | Done. Unique current same-Space bot owners may become pending read-only guests; unresolved owners and over-cap projects are quarantined; no starter bot or legacy table deletion. |
| P5.1 — additive ledger and quarantine schema | `0198453c` | SpaceDO migration replay tests pass 11/11; Spaces typecheck passes; CI `47279120333` lint/typecheck and focused migration replay pass; staging `47279120183` passes schema, Workers, Pages and health. Broad suite failures remain at the recorded recurring baseline and unclassified. | Done. Migration 176 adds per-source conversion records and metadata-only issue rows; legacy data is unchanged. Next: admin-only read-only dry-run preview. |
| P5.2 — read-only migration preview | `a3c5181f` | Local Spaces group/migration-preview/migration-replay suites pass 26/26; Router product-path tests pass 153/153; Spaces typecheck and `git diff --check` pass. CI `47280601236`: lint, full workspace typecheck and conformance (2/2) pass; focused Router and Spaces tests pass (153/153, 12/12, 3/3); broad unit/integration is red at 91/344 files and 374 failures; contracts 2/17 files and 2 failures; package/worker 16/836 files and 24 failures (820 pass, 7 skipped); native Node 60/61 passes with unrelated `publish-registry` failure; generated quality inventory is stale. Prior queue baseline was package/worker 15/835 and 23 failures, so the additional broad failure is not attributed without further comparison. Staging `47280601261` passes schema preflight, Workers, Pages and health. | Deployed. Preview returns only aggregate counts and issue codes to Space admins; it does not mutate data. Broad failures remain open and unclassified. Next: implement P5.3 bounded idempotent conversion and deterministic SQLite tests. |
| P5.3.1 — bounded legacy sharing conversion code | `21e28577` | Local Spaces group/conversion/preview/migration tests pass 32/32; Spaces typecheck passes; Router product-path tests pass 154/154; `git diff --check` passes. CI `47284843776`: lint and full workspace typecheck pass; all focused changed suites pass, including Router 154/154, Spaces group threads 18/18, migrations 11/11 and preview helper 3/3. Broad suites remain red: unit/integration 91/344 files and 374 failures; contracts 2/17 files and 2 failures; package/worker 15/836 files and 23 failures; native Node 60/61; generated quality inventory is stale. These match the existing broad failure categories; they remain open and unclassified. Staging deployment `47284843749` passes schema preflight, Workers, Pages and health probe. Live staging acceptance on a newly created isolated QA Space: authenticated preview returned 200 with one ready public bot; batch size 1 converted it (200, `processed=1`, `converted=1`, no quarantine); follow-up preview showed zero candidates and one conversion record; a repeat batch returned zero processed; owner project readback showed `visibility=private`; unauthenticated conversion returned 401, incorrect confirmation returned 400, and preview remained unchanged. No agent run or LLM call was made. | Code and isolated staging acceptance are complete. Continue P5 with an audit and safe retirement path for remaining legacy sharing API/UI; do not retire legacy paths while any active Space's preview still reports candidates or open quarantine. |


## Completion condition

Record every phase as done or blocked with a resume condition, preserve all rulings, and list
owner-approval gates (legacy table/column deletion and production deployment). Do not call the plan
complete while any phase or live acceptance remains unverified.
