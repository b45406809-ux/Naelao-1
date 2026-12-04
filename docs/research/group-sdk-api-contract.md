# Group SDK and extension API contract

Status: P7.2.1 deployed checkpoint (`c80e9efa`, staging run `47349435507`), 2026-12-04. This is an implementation contract derived from
the current Router, Spaces, Agents and Agent SDK paths. It does not grant new access by itself.

## Existing primitives

| Operation | Existing path | Current enforcement / limitation |
|---|---|---|
| Read a bot's owner and accepted-group chats | `GET /v1/spaces/:spaceId/bots/:botId/chats` | Router aliases to the Space thread list with `bot_chat=true`; SpaceDO restricts results to the current owner's private chats and accepted group memberships. |
| Read one chat | `GET /v1/spaces/:spaceId/bots/:botId/chats/:chatId` | Router's canonical alias validates bot ownership or current accepted group membership before returning thread details. |
| Read group roster | `GET /v1/spaces/:spaceId/groups/:threadId/members` | Requires a live Space member who owns an accepted bot in that group. SpaceDO returns membership records; extension-facing SDK should project only group-visible fields. |
| Post a message | `POST /v1/spaces/:spaceId/sessions/:sessionId/messages` | Message transport is session-scoped. The group thread is linked through `threads.session_id`/`thread_id`; callers need the group's session ID and the current agent/owner boundary. Do not treat a bare thread ID as a session ID. |
| Client SDK group transcript helpers | `client.group.read/post/members` | Added in P7.2.1. Chat lookup and membership routes remain the authority source; SpaceDO verifies active host, bot owner, accepted membership and live Space membership for transcript access. Guests cannot change connector/session settings, approve actions or delete transcript history. |
| Group mention execution | `POST /v1/spaces/:spaceId/sessions/:sessionId/agent/mention-run` | The nested `/agent/run` dispatch is accepted for a group session only with a 60-second HMAC bound to tenant, Space, session and initiating user; direct unsigned group runs remain denied. |
| Extension group invocation scope | `POST /internal/spaces/:spaceId/groups/:threadId/extension-authority` | Added in P7.2.2. Internal-HMAC only; accepts installation ID and one capability. SpaceDO resolves the active pinned `PROJECT_BOUND` installation, checks its manifest declaration and current project owner, group membership, active linked session, and live Space membership on every invocation. Response omits owner IDs and secrets. |
| Existing shared workspace | `/spaces/:spaceId/groups/:threadId/files/publish` and publish candidates | Requires current host/group owner authority and uses the existing CAS publication path; it is not general guest write access. |
| Existing Blackboard | `/internal/spaces/:spaceId/blackboard/*` | Internal-HMAC routes, project-scoped read/manage policy, and request transitions only. They do not expose a safe extension API or implement claim/submit/review/vote. Never forward an extension request to these routes directly. |

## Authorization contract for new extension methods

Every invocation must be resolved server-side from the authenticated extension installation and
current chat. The client cannot choose an owner, tenant, actor, accepted preset, or private bot
resource. The host resolves the installation's bot, owner, Space, chat session, group thread and
current accepted membership. If any link is missing, removed, paused, outside the owner's live
Space membership, or above the owner's accepted guest preset, deny the invocation. Recompute on
every write and immediately before dispatch; cached setup-time grants cannot survive membership
removal.

P7.2.2 gives each extension call one capability at a time. The resolver accepts only an installation
ID and capability from its trusted worker caller; it ignores caller-supplied bot, owner, and preset
fields. The installation must be active, bot-bound (`PROJECT_BOUND`), pinned to a published release,
and its installed manifest must declare the requested `group.read`, `group.post`, or `group.members`
capability. The host bot and member bot must both be active, their current owners must still belong
to the Space, and the group thread must be active and linked to a session. The returned
`GroupExtensionInvocationContext` exposes the selected chat and bot scope without an owner user ID.
Legacy unpinned installations cannot invoke these group capabilities until republished and installed
from a pinned release.

`group.read` reads only the selected group's visible transcript/projection. `group.post` can post
only to that same group and must use its verified session association. `group.members` returns the
minimum public roster (`bot_id`, display name, host/guest role, accepted access summary and current
status); it omits owner user IDs, private bot settings, credentials and private chats.

The current four presets remain the ceiling: `read_only`, `shared_files`, `edit_named_target`, and
`full`, always intersected with the guest owner's accepted ceiling, the bot's own grants and live
Space membership. Existing project workspace reads or writes must not be reinterpreted as
group-shared permissions. Any external side effect remains owner-approved by the bot whose
credentials or business account would be used. The extension adapter is a type and operation
contract only at this checkpoint; no workflow receives `ctx.group` until the host can derive the
group from a trusted invocation and route each operation through live authority checks.

## Blackboard and group board boundary

The current Blackboard is private/internal and project-scoped; its published cards and requests do
not have per-group identity, task claims, submissions, review records or votes. P7 therefore needs
an additive, group-scoped board contract that reuses Blackboard's event/audit conventions but
does not expose its internal routes or broaden existing project permissions. Each board record must
bind to `(tenant_id, space_id, group_thread_id)` and the acting accepted member bot. `claim`,
`submit`, `review` and `vote` must validate that binding and active membership at write time. Board
records may reference only explicitly shared group files; they cannot reveal owner-private memory,
files, connector data or chats. Existing internal Blackboard rows and project IDs remain intact.

Group template selection and extension installation must be host-authorized and separately accepted
by each invited bot owner. An extension's manifest may request a group capability, but only a
server-issued installation grant can make it available. The same effective-access calculation must
apply to UI, SDK, tool dispatch and scheduled extension work.

## Rulings

- **Ruling:** use the current bot/chat and group-membership authorization as the authority source;
  never let the extension SDK call the internal Blackboard route — a single live authority check
  prevents stale or caller-chosen identity from widening access — cost if wrong: valid group
  workflows may be temporarily unavailable until their exact capability is granted.
- **Ruling:** model board state as group-scoped additive records, reusing Blackboard audit/event
  patterns rather than its existing project-scoped request rows — avoids mixing project business
  coordination with group tasks — cost if wrong: some event query or migration work is duplicated.

## Next implementation step

P7.2.1 provides public client SDK transcript methods with live session authorization. P7.2.2
defines the SDK invocation envelope and adds the internal one-capability authority resolver. Focused
SDK and SpaceDO tests, and Agent SDK/Spaces typechecks pass; CI `47355085626` passes lint and full
TypeScript and runs both new tests green. Staging `47355085645` passes ordered schema probe, Workers,
Pages and health. Aggregate CI remains red on unrelated broad test and generated-inventory failures
documented in the implementation queue. The resolver and adapter are not wired into executable
workflows yet: the host has no trusted group extension trigger or bot-authored group-post path. Next
P7.2.3: add a host-derived invocation context and effect dispatcher, with revocation checks on every
operation, before making `ctx.group` available. P7.3 can then add group-scoped board state. Package
the first-party task-board and leaderboard extensions only after that boundary passes.
