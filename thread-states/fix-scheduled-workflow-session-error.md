# Fix scheduled workflow session error

- **Status:** review_ready
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixXN24a8vkHR9jRksMarrfi3`)
- **Branch:** `claude/project-thread-ll8o2g`, tip `6caa60328` (3 ahead of default; handed to the bot files push, not on staging).

## Goal
Fix the scheduled-workflow session error; then (user approved 2027-01-01 19:55) a short editable note per schedule and all its runs in one thread.

## Done
- Earlier: Activity fix `8886552f` (live in `f8cbe1a4`), schedule helpers, bot transcript privacy fix.
- Schedule notes you can read, edit and restore; all runs of a schedule in one chat, older chats listed on the schedule. Spec Part 38. Migration `0395_scheduled_job_notes` (after 0394 in both release manifests).
- Baseline on staging: a test schedule repeated the same alert on its 2nd run, 3 chats over 3 runs, 21.4k input tokens and about 8 s a run.

## Left to do
- After it's live: measure again with two or three note size limits.
- Phone pictures of the note editor and a schedule's chat.
- Merge conflicts expected only in the manifests, quality inventory, d028 fixture and spec (regenerate with `node infra/scripts/quality-inventory.mjs`, `UPDATE_D028=1`).

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
