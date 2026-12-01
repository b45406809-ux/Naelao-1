# The Space bot replaces the Space Assistant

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
| 2 | Shell: New Session, Home and sidebar sessions use the Space bot's private threads; Bots page pins it first; channels (WhatsApp/email/voice) route to it | next |
| 3 | One settings surface: assistant approval policy folds into the Space bot's agent policy | todo |
| 4 | Delete the projectless assistant path: `/sessions` pages, `assistant_policy`, assistant-only routes and DO branches | todo |

Stage 4 only starts once journeys J1–J5 pass on staging with the Space bot.
