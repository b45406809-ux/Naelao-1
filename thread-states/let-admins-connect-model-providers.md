# Let admins connect model providers

- **Status:** completed
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uix9kwG2zKJiNiMkLr13wy9ji`)
- **Branch:** `claude/project-thread-x3p2xe`, merged into default.

## Goal
User (2027-01-01 15:15, 15:37): own model keys, and the ONLY own key is an OpenRouter key; no credits charged for the model; Growth and Business; no silent fallback to our key.

## Done
- Own OpenRouter key built and live. Own-key billing tightened (`0bddd7ea3`): the plan's model list applies to runs with no payer evidence on Free.
- Left alone on purpose: channel replies (a refusal would leave customers unanswered) and paid plans' unlisted models (price ceiling not checked on these runs).

## Left to do
- Nothing open.

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
