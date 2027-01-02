# Run wave 6 live checks on staging

- **Status:** completed
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixFBCeT9kRsDBUkKiBcQ7nrN`)
- **Branch:** No branch of its own.

## Goal
Run live checks on staging for wave 6 and other threads.

## Done
- Dashboard password-reset email arrives in the inbox. But staging sets `BUILDER_DASHBOARD_URL = https://staging-dash.naelao.com` (`workers/auth/wrangler.toml` line 46), which has no DNS record, so the reset link can't open; the dashboard is at naelao-dashboard-staging.pages.dev.
- J3.2 rerun with runner `93d4802`: PASS.

## Left to do
- Fix the staging `BUILDER_DASHBOARD_URL` (not done).

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
