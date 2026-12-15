id: D08.M2.h              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: sqlite3 routes SQL to a Durable Object scoped by tenant, project (or Space), and normalized database path. Database marker files stay in the workspace; `:memory:` and no-path databases use ephemeral DO instances. `-readonly` rejects writes.
callers: `createSqlite3Command` and `code-exec` `shellExtensions` using `SHELL_SQLITE` namespace.
stores: `ShellSqliteDO` SQLite storage; R2 marker in the scoped workspace for persistent databases.
tests: `shell-extras/sqlite3.test.ts`, `do/ShellSqliteDO.test.ts`, and `just-bash-shell.test.ts` — SQL modes/dot commands, imports, errors/readonly, ephemeral drop, Durable Object execution, and tenant/project/path distinct IDs.
cost classes used: T0 local Vitest
metrics: same database path across two tenants resolves to two distinct DO identities; SQL output and read-only checks pass.
defects: none opened in this slice.
rulings: keep tenant ID in the Durable Object name even when project IDs match — cost if wrong: cross-tenant database access.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: unchanged SQL execution; added an integrated scope identity assertion through the public Bash operation.
status: open — local tenant scoping and SQL contract covered; staging DO separation, migration/retention behavior and competitor comparison remain.
