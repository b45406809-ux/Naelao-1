# Run and improve agent benchmarks

- **Status:** review_ready
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixWSc6MscJVR2AepxJk7gTt1`)
- **Branch:** `claude/project-thread-7ne95r`, tip `2afee62fb` (4 ahead of default; handed to the bot files push, not on staging).

## Goal
User (2027-01-01 17:54): run the missing benchmarks with a $10 OpenRouter limit (later $12, keep $0.75 for staging), then optimise.

## Done
- Benchmark results in the naelao project Library: reports/benchmarks.md.
- Search across chats (search by meaning) fix `2afee62f`: a chat others can read, a group or a scheduled run searches only that chat; someone else never reaches the owner's private chats. agents 4120, spaces 1578, repo 4371 tests pass, tsc clean. No migration.

## Left to do
- After it's live: repeat the live check and count answers, words only vs meaning.
- Costly benchmarks wait for more key balance.

## Waiting on the user
GAIA needs the user to accept its terms. Ask before a full benchmark on the key.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
