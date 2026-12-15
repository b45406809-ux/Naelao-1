# Group first-party extensions: implementation inventory

Date: 2026-12-04
Plan: [Single-owner bots, group chats, caller-pays billing, and project-to-bot rename](./single-owner-bots-groups-caller-pays-and-rename-plan.md), P7.

## Existing surfaces

| Surface | Current implementation | Boundary / gap |
|---|---|---|
| Shared extension catalog | `workers/spaces/src/index.ts` builds the first-party catalog from `DOGFOOD_EXTENSION_BY_ID`, then adds signed Space-shared packages whose publisher key is trusted. | Catalog entries are Space-shared or project-bound; there is no group install scope or group extension catalog. |
| First-party manifests | `packages/agent-sdk/src/dogfood-extensions/index.ts` defines first-party extension manifests and maturity (`anchor` / `reference`). Catalog exposure currently selects manifests with a tier-3 `SPACE_SHARED` gadget. | No task-board or leaderboard manifest exists. Adding them to this catalog alone would install them at Space scope, wider than the requested per-group selection. |
| Extension install UI | `apps/shell/src/app/p/[slug]/(shell)/extensions/page.tsx` lists the Space-shared catalog, previews and installs packages, and mounts installed extension canvases. | This page is not scoped to a group and is not a suitable authority source for group membership or per-group visibility. |
| Group task board | `apps/shell/src/components/GroupTaskBoard.tsx`, mounted by `apps/shell/src/components/Chat.tsx`, calls the group board client APIs. The “Task board” control is shown for group chats with a host and viewer bot. | It is always built into group chat; it cannot be installed, removed, or selected by the group creator. It is the closest existing first-party extension and should be retained as its implementation while adding group-scoped availability. |
| Group board authorization | `apps/shell/src/lib/api.ts` exposes list/create/action functions. `workers/spaces/src/do/SpaceDO.ts` owns task, event, and vote state and checks active group membership, owner Space membership, host/guest identity, and accepted preset per request. | Reuse this server authority. UI hiding is convenience only; API checks stay decisive. |
| Durable group workflow runtime | `packages/agent-sdk/src/group-extension-client.ts` exposes `read`, `post`, and `members`; `workers/agents/src/workflows/workflow-host.ts` binds it to signed group mentions and a pinned per-bot extension installation. | This runtime is separate from the first-party UI extension catalog. The task-board UI should continue using the authenticated board API unless a concrete agent workflow needs the durable runtime. |
| Group identity and membership | `workers/spaces/src/do/SpaceDO.ts` has additive group and bot membership records; routes expose creation, invitation, acceptance, removal, and the board API. | There is no group-level list/install/remove API for extension IDs. |
| Leaderboard | No group leaderboard UI, API, or scoring record found. | The initial score must be derived from an existing auditable group event; avoid arbitrary owner-entered scores or private bot metrics. |

## First-party extension contract for the next implementation

1. Add a curated group-extension catalog distinct from Space-shared catalog entries. Initial IDs: `ext_group_task_board` and `ext_group_leaderboard`; versions and definitions are code-pinned first-party artifacts.
2. Store installation state against a group thread, not a Space or bot. The host owner installs/removes an extension; installation never adds bots, changes a guest preset, or changes project membership.
3. Resolve extension availability using the authenticated group thread and current host membership on every read or mutation. Group participants see only that group's installed extension state.
4. The task-board extension reuses the existing group board tables, events, and APIs. Preserve host-only task creation/review, accepted-preset limits for guest mutations, and read access for accepted read-only guests. New groups install it by default for compatibility with the existing built-in board; the host may remove it. Existing active groups resolve it as installed until an explicit removal is recorded.
5. The leaderboard is read-only and derived from accepted group-board tasks: one point per task accepted by the host, grouped by the claiming bot. Do not include message volume, model usage, private workspace data, or manually entered scores. Return no owner IDs. The group host can hide/remove the leaderboard independently.
6. Keep installation state additive and idempotent. Do not use Space-shared extension grants as a substitute for group membership. No first-party group extension may expose tools beyond the existing group SDK operations and board authorization.

## Rulings

**Ruling:** use the existing group board as the Task Board extension's backing implementation, with a group-scoped install record and a compatibility default — avoids duplicating task data or breaking current group boards — cost if wrong: hosts may need to explicitly remove the board they did not request.

**Ruling:** define leaderboard score as accepted tasks per claiming bot, one point each, using the existing review event as the source of truth — makes ranking reproducible and auditable without exposing private activity — cost if wrong: teams wanting effort, quality, or weighted scoring need a later, explicit scoring version.

## Acceptance checklist

- Uninstalled group extension does not render or disclose data.
- Installing/removing the extension is host-authorized, idempotent, and scoped to one group.
- A group participant cannot inspect another group's installs or leaderboard.
- Existing board behavior remains available for existing groups until explicitly removed.
- Read-only guests can read the board and leaderboard but cannot mutate board state.
- Board mutations remain clamped by live accepted access and membership, regardless of UI state.
- Leaderboard counts only accepted tasks, updates after review, omits removed/private bots and owner IDs, and cannot be caller-authored.
- Tests cover host, accepted guest, read-only guest, former member, cross-group, and replay cases.
