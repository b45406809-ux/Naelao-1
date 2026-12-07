id: D08.M4.e              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Authenticated project erasure requires the Workspace Coordinator tombstone, aborts and destroys the local container, clears local workspace/checkpoint/control state, and denies later execution. Project cleanup removes canonical and bridge R2 workspace objects in bounded retryable pages.
callers: workspace project cleanup → Coordinator erase barrier → registered `SandboxRuntimeBase`/`DynamicSandboxDO` `/_internal/workspace/erase` → local purge receipt; cleanup then pages through Project workspace and bridge staging prefixes.
stores: local container disk and DO workspace/session/checkpoint/secret state; project scoped canonical and bridge R2 objects; provider runtime snapshots have separate retention receipts.
tests: `SandboxRuntimeBase.test.ts` — tombstone blocks execution and clears cached workspace; late tombstone aborts active execution and removes pending checkpoint; `specialized-workspaces.test.ts` — erase serializes behind an in-flight artifact write and clears transfer receipts/control secrets; `DynamicSandboxDO.test.ts` — erasure removes local snapshot/selection pointers and prevents restore; `workspace-project-cleanup.test.ts` — bounded R2 page deletion, retry after delete failure/lost response, bridge staging removal and tombstone cursor recovery.
cost classes used: T0 local Vitest
metrics: focused local erasure/runtime-cleanup suites = 129/129; post-tombstone execution starts = 0 in local tests; cleanup retry preserves cursor and completes without deleting sibling-owned objects.
defects: none opened in this slice.
rulings: an erased Project remains execution-blocked (410) instead of being reused as an empty workspace; blank-workspace execution requires creating a new Project — cost if wrong: a caller expecting an in-place reset needs a separate owner-authorized reset lifecycle.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: bounded paged deletion with persisted cursors and idempotent runtime notification instead of an unbounded R2 prefix delete.
status: open — local tombstone, local runtime purge, R2 cleanup and retry behavior pass; T2 staging container erase run remains blocked on approved workflow bindings. Cloudflare provider snapshots cannot currently be purged; retention ledger records them as unsupported/unverified and the runtime exposes that status rather than claiming complete remote erasure.
