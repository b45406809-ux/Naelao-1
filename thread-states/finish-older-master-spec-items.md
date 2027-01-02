# Finish older master spec items

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uix1F9zK5uTqZmApsXpFYdeDh`)
- **Branch:** `claude/project-thread-5n95v7`, tip `dc528a362`, fully merged into default.

## Goal
User (2027-01-01 11:59): how far is the master spec done; count it against the code and work through unfinished items in stages 1 to 5. Also owns the preview of running apps and typing in the Terminal tab (decided 18:59).

## Done
- App preview of a running app and the Terminal tab built; Terminal fix `dc528a362` (an approved typed command now runs, and the waiting answer reads plainly). Carried in `cb6dd8444`, live on staging.

## Left to do
- Live checks on staging (in progress when stopped): Terminal, approve a command and see it run; App preview, a bot shows a small app and its link opens; strangers and a changed link are refused.
- Rest of the unfinished older spec items (see `docs/operations/leaf-ledger.md` and the spec).

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
