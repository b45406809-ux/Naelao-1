# Choose cheap models for each plan

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixUcqDiyEhLB6zGiYPPZQSVU`)
- **Branch:** `claude/project-thread-vqfwnl`, tip `7707660ed`, fully merged into default and live on staging.

## Goal
User's idea (2027-01-01 17:51): predefined workers, and the planner builds a specialised one only by setting tools and extra instructions. Workers routed from a pool of cheap OpenRouter models: today's list for Free, a bigger pool for Growth, slightly pricier for Business. Planner: Free list on Free; paid plans pick any model, default GLM Flash unless DeepSeek V4.1 is better. User approves lists before any change (approved 18:40; lists in the project memory file model-lists.md).

## Done
- Approved model lists and picker built and live on staging. Live checks passed: a worker used a cheap model under a pricier planner, calls went only to hosts that don't store chats, Free runs stay on the Free list (about 2 cents; $1.55 left on the key at 02:12).
- Fixes in `7707660ed`: Free refuses an outside model when saved and names the plan that has it; model list marks locked models; a bot with a locked saved model moves to the default with a notice; staging privacy page build fixed; small QA script. Live in `cb6dd8444`.

## Left to do
- Live-check the two late fixes on staging: the voice privacy page shows, and Free can no longer save a model it can't run.
- Picture model: find a same-capability, same-price replacement on a host that doesn't store or train, and show the user first.
- Privacy page wording that some voice services store content: user sees the wording first.
- Use a separate test account for plan changes next time.

## Waiting on the user
Approve the picture-model replacement and the voice privacy wording when shown.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

## Other files
Notes in the naelao project Library: models/voice-wording-and-picture-options.md.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
