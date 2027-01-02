# Add replay and audit log

- **Status:** completed
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixS55UdzwTAN2D9vPYByNZP9`)
- **Branch:** Merged into default.

## Goal
Spec Part 30 replay and audit log (retention 30 d / 90 d / 1 y for run details, 90 d / 1 y / 3 y for the audit log).

## Done
- Live on staging (`9fa764e0b`): Replay marks outside and private reads; members see their own log under Activity > Log. Nothing is automatically deleted until the user has seen replay working.

## Left to do
- Switch on automatic deletion after the user has seen replay working.

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
