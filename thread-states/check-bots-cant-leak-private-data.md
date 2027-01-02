# Check bots can't leak private data

- **Status:** completed (resolved)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixP8gD6hfVXjg4KPJijQtEhz`)
- **Branch:** `claude/project-thread-ef52pq`, tip `eb1704f45`.

## Goal
Spec Part 29 data leak protection: check bots can't leak private data.

## Done
- Leak fixes and secret filter live. Research tasks now ask 2 approvals, down from 5, none for reading pages.
- Fix `eb1704f45`: a web search asked for by the script's name is judged as a search; live in `0d4644cc4`.

## Left to do
- Nothing open.

## Waiting on the user
Tavily search key on staging (card was in this thread).

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
