# Cut bot token usage

- **Status:** completed
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixRn9afUqPcV4PJQKXWaG1aT`)
- **Branch:** `claude/project-thread-c6vss3`, tip `6b9b5558`.

## Goal
Cut token usage of bots.

## Done
- 100 Gmail searches: about 450,000 tokens and 9+ min down to 119,000 and about 3 min; 3 Gmail searches 141k to 74k; computer table task 177k to 137k; simple chat 11.6k to 10.5k.
- Kept the approval for scripts the check can't read; tightening fixes `6b9b555`.

## Left to do
- A held patch lets unreadable app scripts run unasked in the held shell. Keep it until the leak thread closes the search/fetch gap. It is saved in git as `thread-states/patches/unread-shell-unasked.patch` (recovered from the project Library; applies cleanly on `b704fe65e`).

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
