# The Space bot replaces the Space Assistant

The Space bot is a project like any other. Its `role = 'space'` only adds Space-wide tools,
instructions and approval policy. Nothing runs outside a project.

Owner decision (2026-12-01): remove the separate, projectless Space Assistant (its sessions, policy
and pages). Every Space gets one auto-created **Space bot**: an ordinary project bot with
Space-wide reach. One bot model, one chat surface, one settings page — the Grok-style roster.

## Model

- **Row:** `projects.role = 'space'` (SpaceDO migration 168). At most one per space (partial
  unique index). Name "Space", public, default agent `naelao-agent`, lifecycle `continuous`.
- **Created by:** the provisioner (`seedSpaceBot`) and lazily by `POST /spaces/:id/space-bot`
  (any member; idempotent; adopts a legacy "General" project). Older Spaces get theirs on first open.
- **Protected:** PATCH `status: archived` (so also DELETE) and `visibility: private` return
  `409 space_bot_protected`. Renaming and description edits are allowed.
- **Scope:** in `NaelaoAgentDO` a run whose project is the Space bot sets `projectScoped = false`:
  Space approval policy, `space_assistant` role, Space planner scope and `SPACE_WIDE` manifest.
  Storage (threads, workspace files, spend) still uses its project id.
- **Private chats:** the Space bot's threads are created as `tier_4_scratchpad` (visible only to
  their creator), replacing per-user assistant sessions.

## Stages

| Stage | What | Status |
|-------|------|--------|
| 1 | Space bot row, ensure route, provisioner seed, undeletable, Space scope in the agent run | done |
| 2a | Shell: New Session, Home and sidebar Sessions use the Space bot's private threads; Bots page labels it; Space bot primary threads default private | done |
| 2b | Channels, voice, email and scheduled runs: any agent run with no project resolves to the Space bot (one chokepoint in `NaelaoAgentDO` script run). There is no project-less run: if the Space bot cannot be resolved the run is refused (`503 space_bot_unavailable`) | done |
| 3 | One settings surface: the Space bot runs on the Space approval policy; its chat settings panel edits that policy (not a per-agent override); the old Assistant settings page is now "Space bot settings" and the Bots card links to it | done |
| 4a | Old session links open their Space bot thread (`GET /threads?session_id=`); the Space bot has no shared team room | done |
| 4b | Delete the now-dead project-less branches in `NaelaoAgentDO`, `OwnerVoiceAgent`'s separate path and assistant-only routes/pages | after J1–J5 pass on staging |

Kept on purpose: `assistant_policy` is now the Space bot's policy (rename later, no data move);
SpaceDO `sessions` stay as the chat message transport under threads; `/sessions` still lists
scheduled/heartbeat run history until that moves into the Space bot's threads.

Stage 4 only starts once journeys J1–J5 pass on staging with the Space bot.

Note: external customers on channels never reach the planner (they go through bound channel
extension handlers), so 2b only changes the owner's own channels and system wakes.
