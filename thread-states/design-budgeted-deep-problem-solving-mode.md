# Design budgeted deep problem-solving mode

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixVdNuosnZPre328B2oxGwb3`)
- **Branch:** `claude/project-thread-uftd1k`, tip `32e7bd8fa` (its changes are on default as cherry-picks).

## Goal
Spec Part 32 "Deep Solve": a budgeted worker tree with a live canvas. Growth and Business only (Growth 6 workers at once / 30 per run / 2 levels; Business 15 / 150 / 3). User (2027-01-01 17:30): stays OFF, staging only, not sold. Ordinary chats keep the canvas tab that draws the planner and workers live.

## Done
- Built on staging behind its switch; retest and tree screenshots done.
- Handoff fix: judge a handoff once (`61867ae72`) and test (`32e7bd8fa`): after a handoff passes, a worker still asks before a delete, send or payment, and changed handoff text is judged again. Cherry-picked into default (`fba2c674`, `abb2b0a8`), live in `cb6dd8444`. The tests use a stand-in judge that says yes, so they don't prove the real judge flags every send.

## Left to do
- Rerun the computer table task with all fixes live (in progress when stopped).
- Started pushing to `wip/deep-solve` at 10:09 but was stopped; that branch does not exist.

## Waiting on the user
None.

## Not pushed
Possibly a few uncommitted notes from the table-task rerun; not recoverable (project sessions' containers can't be read from here).

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

## Other files
Results in the naelao project Library: deep-solve/comparison.md, deep-solve/retest/ (make.py, results.md, scoring.md, tasks.json, truth.json), deep-solve/tree/*.png.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
