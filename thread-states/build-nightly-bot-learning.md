# Build nightly bot learning

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixPsb1HtUBACXUhZSh9wAnVt`)
- **Branch:** `claude/project-thread-pmvmvo`, tip `6eeab7e26` (3 ahead of default; carried by `claude/project-thread-vivk39`).

## Goal
User (2027-01-01 15:15): nightly learning that writes and tests skills (tips) with undo; no model training. GPU autoresearch not agreed (maybe a later template).

## Done
- Built, spec'd, attacker review and fixes (close ways to plant, leak or misname a tip). Migration 0391.
- Confirmed 02:36 UTC: no staging account has switched it on (0 settings, 0 cases, 0 tips).
- Commit `6eeab7e26` merged into "Let people edit bot files" (with its NOT NULL `private` column fix). Not on staging yet.

## Left to do
- Wait for the bot files push to go live, then a live check with a test account, under 5 cents.
- Its security-review fixes were reported missing from the default branch: confirm they are in the bot files push.

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
