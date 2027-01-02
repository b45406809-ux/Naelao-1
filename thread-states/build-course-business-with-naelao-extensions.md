# Build course business with Naelao extensions

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uix9JoBi8QJFAM3EjouFDSEHS`)
- **Branch:** `claude/project-thread-4aqczh`, tip `4b8cd0497`, fully merged into default.

## Goal
Build a course business as Naelao extensions (the first business template on the SDK).

## Done
- Three separate add-ons that share data: Store, Courses and Members chat, with an off switch; someone can use just the Store. Checkout is a test one that takes no money; test shops clearly marked; limits tested; phone pictures and page load.
- Merged the latest default and the app preview with its newest fix (`4b8cd0497`). Carried in `cb6dd8444`, live on staging. The SDK thread also added customer pages on the member site.
- User decided (2027-01-01 21:19): no Naelao fee on store sales.

## Left to do
- Live-check the course business and Whop's sandbox on staging (never run).

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

## Other files
Screenshots in the naelao project Library: courses/*.png.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
