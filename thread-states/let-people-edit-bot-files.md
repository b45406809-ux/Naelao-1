# Let people edit bot files

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uix5E4Zi6LXEbcY1bUzyZmCrN`)
- **Branch:** `claude/project-thread-vivk39` = `wip/bot-files`, tip `1e0e8ce3e` (26 commits ahead of default, NOT on staging).

## Goal
User (2027-01-01 19:55): "Add those 2": (1) a short editable note per schedule plus runs in one thread (done by "Fix scheduled workflow session error"); (2) bot instructions, skills and project notes as .md files people can open, edit, import and export. Later (20:45): instructions per role, people outside the Space are "guests", guest replies use only guest instructions. Bot files are spec Part 35.

## Done
- Bot files editor, role and guest instructions, group privacy fix (bots in outside groups treat everyone as a guest), approval emails (migration 0392; on by default, only if something waits a few minutes, grouped), search by meaning, partner tools.
- Prepared the NEXT staging push on its branch: merged nightly learning `6eeab7e26`, approval fixes `708748efb`, and everything else handed to it; release files updated; all tests pass.
- Fixed nightly learning: `6eeab7e26` stopped writing the `private` column but the deployed 0391 table requires it (NOT NULL), so every insert failed; now writes 1, and `attacks.test.ts` points at 0391.

## Left to do
- Merge the manifest fix `d24b23410` (from `claude/project-thread-vdtkz6`).
- Also merge what other threads handed it: search fix `2afee62f` (`claude/project-thread-7ne95r`), schedule notes `6caa60328` (`claude/project-thread-ll8o2g`, migration 0395 after 0394), partner approval work.
- Push to `Mcbt5s-Backup-2` (which redeploys staging), wait for green, then tell those threads so they can live-check.

## Waiting on the user
Nothing new. The coordinator's note to tell the user: public forms need Turnstile: Edit added to the staging Cloudflare token.

## Not pushed
None known: the branch tip matches its last report. Whether it had merged `d24b23410`, `2afee62f` or `6caa60328` locally without pushing is unknown (it never reported doing so).

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

## Other files
Screenshot in the naelao project Library: bot-files/phone-editor.png.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
