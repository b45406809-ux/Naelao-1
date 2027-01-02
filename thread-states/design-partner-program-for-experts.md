# Design partner program for experts

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixJJNwMj5Pzt5QMkduBYFaNt`)
- **Branch:** `claude/project-thread-wswgu8`, tip `708748efb`.

## Goal
Spec Part 33 partner program (confirmed 2027-01-01, next big build): experts run templates as their own AI company; the customer pays one partner price with Naelao included. Sell first to AI agencies and consultants in the USA, then experts, then influencers. A Space template, not app pages.

## Done
- "Partner access" page works on staging; stop for bots that keep retrying something refused.
- Approval fixes `708748efb` (approving a script covers only the sends written out in it; sending a saved email or text draft shows who it goes to and what it says; a read that runs by itself can't send or change anything, including via a web address or search). Merged into `claude/project-thread-vivk39`, not on staging.
- 04:49 to 04:52: applying the same send rule to code modules, workflows and connected-app draft sends. Status at 04:52: code modules, workflows and app drafts done; "Test and hand over the commit" in progress.

## Left to do
- Finish testing the code-module / workflow / app-draft send rule, commit, push, and hand it to the next staging push.
- After live: count the approvals again.

## Waiting on the user
The user sends Whop a question themselves (from the partner-program decision).

## Not pushed
LIKELY UNPUSHED: the 04:49 to 04:52 work (send rule for code modules, workflows and app drafts). No commit for it was reported and none is on the remote after `708748efb`. It lived only in the thread's container and can't be recovered from here; it needs to be redone from the plan above.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

## Other files
Screenshots in the naelao project Library: partner/*.png, partner/staging/*.png.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
