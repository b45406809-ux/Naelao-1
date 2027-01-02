# Design voice bot that plans calls

- **Status:** completed
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixEcWSBAgwfg8YzoyU2JmXmY`)
- **Branch:** `claude/project-thread-qwazts`, tip `8cab3ec84` (1 ahead: spec Part 31 measured cost).

## Goal
Spec Part 31 voice: the voice model is the planner during a call (GPT Realtime 2.1 Mini first); approve by tap only; app calls before phone; cost plus 30%.

## Done
- User keeps live speech-to-speech as default, speech-to-text as backup. The owner's words are saved in the chat during live calls, the goodbye is heard; adds about 0.015 cents a minute; replies about 1.4 s. Live on staging (`ac0624d44`).

## Left to do
- Nothing open.

## Waiting on the user
Which countries for phone calls.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
