# Build cloud desktop for bots

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixAPhWLBJnT2dHn6sHYBanDh`)
- **Branch:** `claude/project-thread-m922qu`, tip `7ff9c0e0`, fully merged into `Mcbt5s-Backup-2` and live on staging.

## Goal
User (2027-01-01 18:59): "We still need cloud desktop so line it up next." A real cloud desktop a bot can see and click. Agreed approvals: first version asked before every click; next version asks once per task, then only before typing, submitting, sending, signing in, paying or deleting.

## Done
- One real desktop running that a bot can see and click; live view on desktop and phone.
- The bot looks at its own open desktop without asking (never while a person has control). The first look that turns it on still asks, since it costs credits.
- Asks once per task, then only before typing, Enter and similar keys, buttons, forms, risky links, other windows or anything unclear. 23 of 23 browser cases right, about 40 ms each; 33 of 33 including pages whose text claims an action is safe or already approved, and a page that rewrites browser functions.
- Shut-off and worker fixes (e92dc28, 33119ab). Fixes up to 61af4c2 went live in 6758c97; 51f67bd and 7ff9c0e0 went live in cb6dd8444.
- Staging recheck (02:24): stays on through 3 quiet minutes, looks without asking, typing asks. One miss: a second harmless click still asked when the bot went through its shell; fixed in 7ff9c0e0.
- No D1 migration. Changes `workers/agents/src/script-engine/loop.ts` and rebuilds the desktop image.

## Left to do
- Recheck on staging that the harmless shell click no longer asks (7ff9c0e0 is live, the recheck was never run).

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

## Other files
Screenshots in the naelao project Library: desktop/live-view-desktop.png, desktop/live-view-phone.png.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
