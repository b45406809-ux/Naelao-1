# Build Naelao plans and credits

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixS9CyM5otbp154WzDbfDTjR`)
- **Branch:** `claude/project-thread-wn021f`, tip `b1c1d0be4`, fully merged into default and live on staging.

## Goal
Choose and build Naelao plans and credits. Decided: Whop is the payment system; Free $0, Growth $29, Business $99 with 300 / 1,500 / 6,000 credits plus top-ups; template sales separate with a 10% cut.

## Done
- Allowance fix live (new Free accounts were stopped after about 1 of 15 credits).
- Plan lookup fix: one shared `payerTier` in `@naelao/entitlements` so paying people get their own plan everywhere (command computer, model lists and choices, accounts per app, storage, forms, webhooks, knowledge docs, managed services, dictation, live streaming, spend caps, cloud desktop, billing usage checks). Free, Growth and Business tests for each place. Cost: one D1 query for a signed-up person, two otherwise.
- Merged the cheap-models change and switched its checks to `payerTier` (`b1c1d0be4`), 9 old tests fixed. Live on staging in `cb6dd8444`.

## Left to do
- Live-check one Free, one Growth and one Business test account on staging (never run).
- Billing self-service is still missing in the app: buy credits, change card, download invoices (from the master-spec count).

## Waiting on the user
Whop sandbox prices should be $29 / $99 (listed as a thing to tell the user).

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
