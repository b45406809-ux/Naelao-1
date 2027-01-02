# Find missing SDK pieces for templates

- **Status:** failed (usage limit)
- **Where:** https://claude.ai/code/project/chan_019GDLCpGoBu7bYrrPMD2uix (thread id `cmsg_019GDLCpGoBu7bYrrPMD2uixCg11owUL8hxZ8pmpCgq3EZ`)
- **Branch:** `claude/project-thread-vdtkz6`, tip `d24b23410` (1 commit ahead of default: the manifest fix, not yet merged).

## Goal
Plan extension-based business templates: check what the spec and code support and what Whop lets an outside app do, then build the missing SDK pieces. It later led the combined staging push.

## Done
- Built customer pages for any business (memberPages list and requests; an owner can add a customer), approved sends (migration 0393), and P28.16 design (an extension asks for an app at install, read only, behind a flag).
- Led the combined push `cb6dd8444` (approved sends, customer pages, course business, app preview and Terminal fix, plan lookup fix, cheap-model fixes, cloud desktop, Deep Solve handoff fix). First CI run failed on a stale schema record; fixed with a second small push. Deploy and CI green 04:52 UTC.
- Told the waiting threads, and made the deployment manifest fix `d24b23410` (adds the preview worker to `infra/release/deployment-manifest.json`; all 150 infra Python tests pass), sent to "Let people edit bot files".

## Left to do
- Live-check approved sends and reinstall after removal (was in progress when stopped).
- Build payments for any extension (next item on its plan).
- Merge `d24b23410` into the next push (it was handed to "Let people edit bot files").
- Remaining SDK gaps from spec Part 36: shared records and change events between extensions, approved outward actions and event triggers for workflows, payments and access for any extension, installing another customer's extension, reaching a business's own system.

## Waiting on the user
None.

## Not pushed
Nothing known. Every commit the thread reported is on the remote.

## How it stopped
Stopped by the usage limit: first at 04:53 UTC on 2027-01-02, then for good at about 10:09 UTC (the message says the limit resets in about 5 days). At 10:09 the coordinator asked it to push everything to a `wip/` branch and write `docs/handoff/*.md`, but the limit hit before it could, so that branch and file do not exist.

Staging is on `cb6dd8444` (default branch `Mcbt5s-Backup-2`, deploy and CI green at 04:52 UTC). The next combined push, planned for 05:30 UTC or later and led by "Let people edit bot files", never happened.

_Written 2027-01-02 from the thread's messages and the repository's branches. The threads' own containers could not be read, so anything a thread never committed or reported is not here._
