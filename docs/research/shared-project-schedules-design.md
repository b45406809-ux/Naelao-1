# Project schedules and workflows: design (P24.10-12)

Status: proposed on 2026-12-24, not built. The master spec (§24.5) wins where this differs.

## Schedules first

A project schedule means: **"ask this project's bot this, in the project chat, at these times, as me."**
It reuses the path a typed message takes (`replyInSharedProject`), so it gets the same checks and limits.

| Question | Decision |
|---|---|
| Who can create one | Any current member of the project, for a bot in the project. |
| Who it runs as | The person who created it. Membership, the bot's acceptance, its file permission and pause are checked at each run, not at creation. |
| Who pays | That person, as for a typed message. No pool, no charge to the lead bot. |
| Where it is stored | With the project (SpaceDO table `shared_project_schedules`): chat, bot, message, next time, interval, status, reason. |
| What it can do | What the bot can do in that chat now: reply, remember, read files, and create or change files if granted. |
| If something is no longer allowed | The schedule pauses and shows why. No other bot or payer is chosen. |
| Running twice | Each occurrence has one key (schedule id + due time), claimed before the run. A repeat does nothing. |
| Missed times | Run once when it wakes, then move to the next future time. Never a backlog. |
| Spending limits | At most hourly, at most 10 active schedules per project, paused after 3 failures in a row. |
| Archive or removal | Archiving the project or removing the person or bot pauses it. Restoring does not resume it by itself. |

Build order: (1) table, create/list/pause/delete with access tests; (2) due-time dispatch with duplicate, restart and
revoked-access tests; (3) the list on the project page; (4) a staging run.

To verify before (2): that a reply in a shared project is charged to the sender's credits. If it is not, fix that first.

## Workflows second

Multi-step jobs need their own definitions, checkpoints and approvals inside a project (§24.5, P24.10). A project reply
cannot pause for approval today, so a workflow that needs approval has nowhere to wait safely. Design that waiting
place (project-scoped, resumes with the same limits) before any workflow code. Legacy group extensions stay restricted.

## Not included

Funded project pools, webhooks or events as triggers, and workflows that take outward actions.
