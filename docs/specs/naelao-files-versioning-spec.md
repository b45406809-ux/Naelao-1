# Files versioning and restore — spec for owner approval

Status: **approved by owner 2026-12-12** (answers A–C below). Implementation in steps, each committed separately.
Parent: [Master Spec](naelao-master-spec.md) D15.0 ("every published revision can be restored"),
D15.M1.3 (checked publication), D15.M1.5 (history), D15.M1.6 (revision restore), D15.M1.7 (GC retention).
UI slice: [Live plan UI LP7](../research/live-plan-ui-plan.md), the Files board ("versions and restore").

## 1. Why this is not a backend gap

The earlier LP7 note said the workspace API had no version or restore contract. That was wrong for the
canonical store. `WorkspaceCoordinatorDO` already exposes:

- `GET /v1/history?branch&path&afterRevision&limit` (`workers/agents/src/workspace/WorkspaceCoordinatorDO.ts:2047`).
  It returns at most 100 revisions per call. History is truncated at the retention window.
- `POST /v1/revision-restore` (`:1449`). It writes a new forward revision that equals the target manifest;
  history is never rewritten (D15.M1.6).

What is missing is a **user-facing route**. Today the only routes are internal, HMAC-authenticated
`/internal/workspaces/revision-restore` (`workers/agents/src/index.ts:1709`) and the Files read routes in
`workers/spaces/src/index.ts:7773`. The shell has no client for either.

## 2. Constraint found in the code

The Files read route picks its store per project. When the project is on the canonical coordinator, it reads
the coordinator. Otherwise it reads the legacy R2 store (`readWorkspaceCompat`, `compat.kind`), which keeps no
revision history. Under `UNIFIED_WORKSPACE_ENABLED` and `WORKSPACE_DUAL_READ_ENABLED` the legacy store stays the
authoritative UI view. So:

- **Versions exist only for canonical projects.** A legacy project must show "Versions are not available for
  this bot's workspace yet". It must not fall back to R2 or show an empty list (D15.M1.5: never silently empty).
- Enabling versions for a project therefore depends on that project's migration state, which is an owner
  rollout decision, not a UI change.

## 3. Proposed contract

All routes are on `workers/spaces` under the existing project path and pass `requireSpaceMembership` and tenant
checks like the Files routes.

### 3.1 List history — `GET /spaces/:spaceId/projects/:projectId/workspace/history`

- Query: `path` (**required**: the coordinator keys history per file, and the Files UI shows one selected file),
  `branch` (default `main`), `afterRevision`, `limit` (≤ 100, default 50).
- Auth: space **member**, the same as `GET workspace/files`.
- Proxies to the coordinator `/v1/history` and returns revision id, timestamp, publication id, and changed paths.
- Errors: `workspace_versions_unavailable` (409) for a legacy project; `history_truncated` when the cursor is older
  than retention; `invalid_history_query` (400); cross-tenant or unknown project → 404 (never 403 with data).

### 3.2 Restore — `POST /spaces/:spaceId/projects/:projectId/workspace/revision-restore`

Body: `{ branch, targetRevision, expectedHead: { revision, manifestHash }, restoreId }`.

- `restoreId` is an idempotency key. A replay with the same body returns the original result; the same key with a
  different body returns 409 `idempotency_conflict`.
- `expectedHead` is a fence. If the head moved, return 409 `workspace_revision_restore_head_changed` with the
  current head. Nothing is written.
- The result is a new forward revision, and the response returns the new head (D15.M1.6).
- Auth: **any member who can write the project** (owner ruling A). Use the same write check as the project's
  existing write routes, not a space-admin check.
- Server-side the call goes through the same internal coordinator route, with the platform HMAC and the migration
  lease that already exists (`withWorkspaceMigrationLease`).
- No restore is allowed while the project is erased, mid-migration, or in `shadow` read policy.

### 3.3 Shell

- Files page: a **Versions** section for the selected file (and for the bot's workspace). Each row shows time,
  author if known, and changed paths.
- "Restore this version" asks for confirmation, sends `expectedHead` from the list it loaded, and on
  `head_changed` reloads and explains that the bot changed the files meanwhile.
- A legacy project: the Versions panel offers to turn versions on. The first time a member opens Versions for a
  legacy project, the panel calls a **POST** that starts the existing migration (`/v1/migration/import`, then the
  verify and cutover steps). It is a button-initiated POST, not a GET side effect (owner ruling B: migrate on first view).
  While it runs, the panel shows progress; on failure it keeps the legacy view and shows the error code.
- Every restore needs the confirmation step. No restore runs from a keyboard shortcut.

## 4. Tests (per D15.M1.5/M1.6 and the zero-bug rules)

- T0 authorization: member reads history (200); non-member 403; non-admin restore 403; other-tenant project 404.
- T0 restore: restoring revision N writes revision N+k with the manifest hash of N; history keeps every old revision.
- T0 fence: stale `expectedHead` → 409 and no write (head and bytes unchanged).
- T0 idempotency: same `restoreId` and body replayed → same result, one revision; different body → 409.
- T0 retention: cursor older than retention → `history_truncated`, never an empty list.
- T0 legacy: legacy project → `workspace_versions_unavailable`; no R2 reads for versions.
- T1 model: restore and concurrent checkpoints in a fast-check model → no lost update (reuses the M1.3 model).
- T2 journey: sign in as owner, open Files, restore a file from yesterday, check its content in the Files viewer.
  Runs only on staging, behind the rollout flag.

## 5. Rollout

- Ships behind a flag that defaults **off** in every environment (`WORKSPACE_VERSIONS_ENABLED`, a new flag name for this spec). Enabling it on staging needs a staging deploy
  only. Enabling it anywhere else is a separate owner authorization (CLAUDE.md authorization gates).
- Nothing changes for projects that are not on the coordinator.

## 6. Owner rulings (2026-12-12)

- **A. Who may restore:** any member who can write the project.
- **B. Legacy projects:** migrate on first view (implemented as the explicit POST in 3.3, not a silent GET).
- **C. Retention:** the 500-event window from D15.M1.5 is the promised window.

**Ruling (lead):** a migration changes which store serves a bot's live files. Running it on a real project is a
production data change under CLAUDE.md's authorization gates. Owner approval covers building the migrate-on-view
path and running it on staging. Running it on any production project needs a separate, explicit authorization.
Cost if wrong: a migration runs earlier than intended. Mitigation: the flag stays off outside staging.

**Ruling (lead, 2026-12-12): migrate-on-view versus the existing admin rule.** The current
`workspace/migrate` route allows only owner and admin (`space_admin_required`). Owner ruling B says migrate on first
view. Decision: keep the admin check on the migrate POST. The first view by an owner or admin starts the migration.
A member who opens Versions on a legacy project sees "An admin can turn on versions for this bot" with no action.
Cost if wrong: a member may need to ask an admin once. This keeps the existing migration authority unchanged.

## 6a. Implementation steps (each committed and pushed on its own)

1. Read-only history route and its tests (3.1). **Done in this commit:** agents internal route, Spaces route and
   handler (`workers/spaces/src/workspace-versions.ts`, 13 tests), flag `WORKSPACE_VERSIONS_ENABLED` off by default.
2. Restore route with fence, idempotency and tests (3.2).
3. Migrate-on-view POST for legacy projects, behind the flag (3.3, B).
4. Shell Versions panel and the legacy notice (3.3).
5. Staging T2 journey with the flag on, against a canonical project.

## 7. Done when

- Sections 3–4 pass on staging with the flag on, against a canonical project.
- The LP7 Files board's restore list is live, with the legacy notice visible for legacy projects.
- The plan's LP7 blocker is replaced by the staging evidence.
