id: D08.M4.c              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Hydrate the Project container from an exact checked Workspace Coordinator head; move files only through explicit workspace routes and checked publication, with content hashes and conflict detection.
callers: `SandboxRuntimeBase.fetch` → `hydrateWorkspace` on cold start / `/exec` / workspace operations; `/workspace/write`, `/workspace/delete`, `/shell`, and `/exec` → `publishWorkspaceChanges` → WorkspaceCoordinatorDO checked publication. Replacement allocation hydrates from the checked Project workspace.
stores: Workspace Coordinator branch heads and hashed R2 content; per-DO workspace session/hash metadata; container filesystem is an execution cache.
tests: `SandboxRuntimeBase.test.ts` — route writes to a run branch and record bytes/hash; pin worker hydration to exact branch head and reject stale heads; reject implicit hydration before migration; replay a pending checkpoint after DO reconstruction without partial main state; merge only after checked completion; suspension destroys active runtime without publishing beyond its checked branch; `DynamicSandboxDO.test.ts` — replacement hydrates from checked Project workspace after discarding an old-image snapshot; `r2-workspace.test.ts` and `r2-workspace-cas.test.ts` — manifest-verified sync, hash/CAS checks and checked publisher path.
cost classes used: T0 local Vitest
metrics: focused workspace/replacement suites = 117/117; stale head accepted = 0; unverified / half-published canonical writes in checked-publication fixtures = 0.
defects: none opened in this slice.
rulings: container filesystem remains a disposable cache and every successful workspace mutation is explicitly checked before it is reported as committed; do not imply recovery of unsynchronized guest-only bytes after eviction — cost if wrong: the user must rerun work whose bytes had not reached a checked workspace operation.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: reuse the manifest-pinned hydration and explicit route-level publication rather than adding an implicit filesystem snapshot writer.
status: open — local checked sync, hash/CAS, replacement hydration and recovery tests pass; T2 staging proof for container write → publish → Tier 1 read and eviction-before-publish loss messaging remains blocked on the approved staging container workflow and credentials.
