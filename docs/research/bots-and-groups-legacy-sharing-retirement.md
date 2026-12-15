# Legacy sharing retirement audit

This audit is the P5.4 handoff for retiring legacy `project_members`, visibility, and
`group_project_ids` sharing behavior without breaking ownership checks or bypassing the per-Space
conversion process. It does not authorize a global cutover or production data changes.

## Legacy entry points

| Surface | Current implementation | Retirement requirement |
| --- | --- | --- |
| Project collaborator roster | `workers/spaces/src/index.ts`: `GET/POST /spaces/:spaceId/projects/:projectId/members`, `DELETE .../members/:userId`; `SpaceDO` list/add/remove handlers | Close external roster and mutation routes after the Space is marked retired. Do not use this route as an owner lookup; replace owner lookups with the canonical project owner. |
| Public/private project sharing | Project create accepts `visibility`; `SpaceDO.updateProject` accepts it in `PATCH /projects/:id` | For migrated projects, conversion sets private visibility. Once retired, reject requests that attempt to change visibility and omit it from user-facing project projections. Keep the DB column. |
| Legacy group creation/edit | `SpaceDO.createThread` and `updateThread` accept `group_project_ids`; `apps/shell/src/lib/api.ts` exposes `createThread` and `updateThreadGroup` | After retirement, reject writes of this legacy field. New groups use group membership/invitation routes. Keep stored column for migration/recovery compatibility. |
| Project list/read authorization | `SpaceDO.listProjects`, thread list/get, `listBlackboardVisibleProjectPage`, `getProjectMemberRole`, and project assistant-access checks | Replace legacy public/member visibility with bot owner, Space admin oversight, or accepted bot-group membership as appropriate. Do not grant admins access to owner-chat transcripts. |
| Shell group and member UI | `apps/shell/src/app/p/[slug]/(shell)/bots/page.tsx`, project details, `threads/page.tsx`, `Chat.tsx`, `ProjectCanvas.tsx`, `WhatsAppMemberAccessPanel` and channel controls | For retired Spaces, show only the new bot-group roster/invites. Keep a Space-admin migration panel until all legacy candidates are converted or quarantined. |
| Owner authorization consumers | `resolveProjectExtensionOwnerAuthority` and worker-preference limits query `/projects/:id/members` for the `owner` row | Resolve the project row's `created_by` and compare to the authenticated owner; Space admins continue to use their current Space role. Do this before closing the member list route. |

## Retirement gate

1. Space owner/admin reads the scoped dry-run preview.
2. Admin converts bounded batches until a fresh preview has zero unprocessed project candidates and
   zero legacy group-thread candidates. Quarantined rows are allowed only after conversion clears
   public visibility/legacy member ACLs or clears the legacy group ID field; their member metadata
   remains in the private quarantine table.
3. Admin explicitly confirms retirement. SpaceDO recomputes candidate counts inside the same
   transaction as writing a per-Space retirement marker; nonzero counts reject the request.
4. A repeated retirement request is idempotent. The read-only report remains available and reports
   the retired state plus aggregate quarantine counts.
5. Every legacy write route checks the retirement marker and returns a stable retired response. A
   legacy read path that could grant cross-owner access also stops reading the old ACL fields for
   that Space. Owner/private-chat access remains available through the new owner/group model.
6. Shell hides old member/visibility/group-write controls only when the server reports that Space's
   retirement marker. The admin migration/recovery panel remains visible while quarantines are open.

## Guardrails and test inventory

- Add an additive migration for the per-Space retirement marker. Keep `projects.visibility`,
  `project_members`, and `threads.group_project_ids`; do not drop or rename legacy schema.
- Retirement requires a current Space owner/admin and a fresh server-side candidate check. The
  caller's user ID is derived from authenticated identity, never the request body.
- Test that unconverted public/member projects and legacy groups block retirement; conversion
  followed by retirement succeeds; repeated retirement succeeds; stale candidate insertion cannot
  race the marker transaction; retired Space rejects member mutation, visibility changes, and
  legacy group create/update; non-retired Space retains compatibility until conversion; owner
  authorization no longer depends on a member-list endpoint; admin metadata oversight never grants
  owner-chat reads.
- Verify group membership and owner chat behavior after a Space is retired. A former group member
  must not regain access through a stale `project_members` row or `group_project_ids` value.
- Remove the marker only through no code path; there is no rollback that silently restores legacy
  cross-owner visibility. A later reversal needs an explicit owner-authorized migration.

## Current evidence and open work

- P5.3 conversion code and the scoped admin preview are deployed to staging.
- A throwaway QA Space converted one public owner bot; preview returned candidate=1/ready=1 before,
  then candidate=0 and conversion_records=1 after. A repeat processed zero and owner readback showed
  private visibility. Invalid confirmation returned 400; anonymous conversion returned 401.
- This proves one isolated candidate conversion only. It does not establish that all existing
  staging Spaces are migrated, so no legacy routes or UI have been retired.
- P5.4.1 adds migration 178 and an admin-only `POST /spaces/:spaceId/bot-sharing-migration/retire`
  endpoint. It recomputes active candidate counts transactionally, requires the literal
  `retire_legacy_sharing`, returns 409 while candidates remain, and is idempotent after retirement.
  Preview exposes the retired timestamp and aggregate quarantine count. Retired Spaces reject new
  public bot visibility, non-owner project-member grants, and legacy group-roster writes; project
  member listing returns 410. Owner chat reads are limited to the bot owner even when a caller
  supplies the internal Space-manager flag. Conversion rechecks prior conversion records so a
  reopened legacy source is quarantined and has its ACL removed rather than silently skipped.
- Two internal owner lookups now compare the canonical `projects.created_by` field instead of
  querying `/projects/:id/members`. Existing storage names remain, with a code comment stating
  `project = bot`.
- Local checks for P5.4.1: `group-threads.test.ts`, preview helper and migration replay suites pass
  35/35; Spaces `tsc --noEmit -p .` and `git diff --check` pass. The broader Biome invocation was
  not a useful focused gate: the repo's formatter/linter reports existing issues in these large
  files and does not identify new lines; the accidental `pnpm exec` attempt invoked install, was
  interrupted, and did not change tracked files.
- P5.4.2 adds the Shell admin migration panel and API wrappers for aggregate preview, bounded
  conversion, and explicit retirement. Its controls never expose identities from quarantine data.
  Blackboard project-card discovery now suppresses legacy public/member ACL predicates after
  retirement and returns bot-owner rows for ordinary viewers; explicit Space-manager oversight
  is preserved. Regression checks for a stale member row and former public bot pass.
- P5.4.2 local checks: Shell legacy-sharing API tests pass 2/2; Spaces Blackboard/group/migration
  suites pass 38/38; Spaces `tsc --noEmit -p .` and `git diff --check` pass. Browser acceptance is
  not yet run. The retirement page still needs staging verification against a dedicated QA Space.
- A follow-up read audit found additional stale-ACL consumers: project detail reads, public project
  automation access, helper calls that read `project_members`, and user-created chats. P5.4.3
  (`cb5ebdc3`) makes `getProjectMemberRole` return only the canonical bot owner after retirement,
  independently gates project detail and automation routes to the bot owner/Space admin, and denies
  new owner-chat creation to former collaborators. Archived owner chats remain owner-only. Seven
  focused Spaces suites pass 39/39 and Spaces typecheck passes. Staging `47294188621` succeeds; CI
  `47294188510` passes lint/typecheck and repeats the earlier broad failures (unit/integration 91/344
  files and 374 tests, contracts 2/17, package/workers 18/836 files and 33 tests, native Node 1/61,
  stale generated inventory). The recurring `thread-hierarchy` failure is also present in run
  `47292051414`, so it predates this patch.
- The first live retirement action on the dedicated staging QA Space returned 401 `Malformed JWT`
  (`e5a521c0-d15e-470a-8646-9e0594f74cc6`). The preview showed zero project and group candidates,
  and the failed request did not write the retirement marker. Root cause: Router's exact product
  session allowlist had preview/convert entries but omitted `/bot-sharing-migration/retire`.
  P5.4.4 (`b7ed8c6c`) adds only this exact path and a nested-path rejection test (Router suite
  155/155 locally). A Shell copy update replaces the misleading "remaining candidates" message on
  generic API failure. CI `47295543959` passes lint/typecheck and repeats the same broad failures as
  the previous run; staging `47295543896` succeeds. The live retry returns POST 200 with
  `retired=true`; the post-refresh preview GET returns 200 with zero candidates, one conversion
  record, no open quarantine and a true retirement marker. The UI removes the retire button and
  reports retirement. Owner project settings remain available. No model call. Screenshots are at
  `/tmp/naelao-retirement-action-result.png`, `/tmp/naelao-retirement-readback.png`, and
  `/tmp/naelao-retirement-owner-settings.png`. Former-member readback remains unverified: this
  isolated fixture has no former project member, and an invitation would queue an email; none was
  sent.
- A deeper P5.4.5 audit found three direct `project_members` consumers that bypassed the retired
  canonical-owner check: assistant effective role resolution, ownership transfer validation, and
  project-to-subspace graduation copying old project members into new Space memberships. The local
  guard denies stale non-owner assistant access, ignores those rows when checking transfers, and
  skips copying them into a graduated Space; the project owner is still added as Space owner.
  Focused Spaces suites pass 12/12 and Spaces typecheck passes. This follow-up is local pending
  P5.4.4 staging acceptance.
- Repository-wide caller inventory also found Agents worker consumers of the soon-retired
  `/projects/:id/members` route for session usage/compaction authorization, extension review and
  assignment, WhatsApp access, memory/native execution grants, widget delivery, customer testing,
  workflow authorization, browser session authorization, and the workspace-admin prebuilt. Shell also retains a project-member API caller and legacy sharing display controls. These currently fail closed on the route's 410, disabling owner
  workflows if not migrated. P5.4.6 must move each consumer to canonical project-owner/Space-role
  checks or accepted bot-group authority before legacy route removal; do not restore the old roster.
- Still open: removal/omission of legacy visibility/member controls, complete staging-tenant
  inventory, and live isolated retirement acceptance. Do not retire any production Space or remove
  legacy schema. Next: push the locally verified P5.4.5 guard, then migrate remaining Agents
  `/projects/:id/members` callers before broad route/UI retirement. Former-member readback needs a
  non-email test-membership path or a fixture that already contains a former member.
