# P24.01: where the code assumes a Project has a Bot

Traced 2026-12-23 by searching `workers/*/src` for `default_agent_id`, `owner_user_id`, `created_by`,
`host_bot_id`, `group_project_ids` and `project_members`. "Resource" means `project_id` names files, chats or
records; "performer" means it names the Bot that acts. Symbols are in the file named.

## Already handled for `entity_type='shared_project'`

| File / symbol | Kind | What holds now |
| --- | --- | --- |
| SpaceDO `createSharedProject`, `listSharedProjects` | resource | Shared rows have no `default_agent_id` |
| SpaceDO central `/projects/:id*` guard | both | Bot routes answer 404 for a shared row |
| SpaceDO `listProjects`, counts, Bot cap, owned-bot list | performer | Shared rows excluded |
| `shared-project-members.ts` | resource | Owner, members, invitations, lead, run authority |

## Still assumes a Bot: replace before a Bot can run in a shared Project (P24.07, P24.4)

| File / symbol | Kind | Intended replacement |
| --- | --- | --- |
| agents `index.ts` agent run route, `resolveRunGoal`, `bindAgentToProject` | both | Take `bot_id` (performer) and `project_id` (resource) separately; admit with `run-authority` |
| agents `index.ts` `resolveThreadGroup`, `resolveMentionRoster` | performer | For shared Projects, roster from `shared_project_memberships` where `principal_type='bot'` |
| NaelaoAgentDO `handleScriptRun`, `persistSuspendedRun`, `resumeApprovedRun` | both | Persist performer and resource ids; re-check `run-authority` on resume |
| NaelaoAgentDO `fetchProjectRecord` | performer | Read Bot configuration from the performer id only |
| NaelaoAgentDO `resolveSpaceBotProjectId`, `isNamedProjectSpecialist`, `resolveProjectLead` | performer | Lead comes from the shared Project's `lead` membership |
| NaelaoAgentDO `createSpaceNotification` | resource | Address the Project's members, not a Bot's owner |
| SpaceDO `createThread`, `getThread`, `updateThread`, `listThreads` | resource | Shared-Project threads carry the Project id; visibility from membership, not `created_by` |
| SpaceDO `hibernateFiniteProjectIfComplete`, `extensionAgentMaintenanceGrants` | performer | Skip shared rows until a performer is named |
| SpaceDO spend reservations (`project_spend*` tables) | performer | Charge the performer Bot; record the resource Project separately (P24.5) |
| SpaceDO `project_scheduled_jobs`, `event_triggers` | both | Each job names its performer Bot (P24.5) |

## Bot-only by design: stays as is

| File / symbol | Why |
| --- | --- |
| SpaceDO `ensureSpaceBot`, `createProject`, `exportBlueprint`, `instantiateBlueprint`, `stampProjectTemplate`, `validateAgentBinding`, `updateProject` | Create or configure Bots; shared rows never reach them |
| launchpad `spacetype.ts`, `bootstrap.ts`, `project-templates.ts` | Templates seed Bots |
| prebuilt `workspace-admin.ts`, `project-coordination.ts` | Administer and list Bots |

## Legacy Groups: unchanged until converted (P24.7)

SpaceDO `createBotGroup`, `inviteBotToGroup`, `removeBotFromGroup`, `leaveBotGroup`, `currentGroupHost`, the
`resolveGroup*Authority` functions, `ownerAuthorizedForGroup`, `validateGroupProjectIds`, `withGroupProjectIds`;
spaces `index.ts` group-workspace-authority; agents `resolveGroupGuestExecutionAuthority`. They use `host_bot_id`
and `group_project_ids`. `bot-sharing-migration-preview.ts` reads the older shared-Bot shapes.

## Constraints and copies

- `projects.default_agent_id` is nullable; `threads.project_id` points at `projects`; `bot_group_memberships`
  has no foreign key to `projects`.
- `project_members` is retired for writes (D03.W3a) and still read by access checks.
- D1 copies keyed by project id (blackboard cards and requests, workspace erasure tombstones) hold resource ids.
- Owner checks (D03.W2) use `created_by` for Bots; shared Projects use the owner membership.
