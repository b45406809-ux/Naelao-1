id: D08.M2.b              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Tier 1 filesystem writes are staged in memory up to 8 MiB, then committed through SHA-256 compare-and-swap; cancellation or a conflict refuses publication, and workspace root deletion is forbidden.
callers: `executeJustBash` mounts `StagedWorkspaceFs`; `code-exec` connects its callbacks to project workspace R2 CAS.
stores: Workspace R2 under the project/tenant workspace prefix.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — concurrent writer conflict, 9 MiB direct staged write rejected before durable writer, recursive root removal leaves existing content unchanged, deadline cancellation publishes no files; Just-Bash integration verifies successful writes.
cost classes used: T0 local Vitest
metrics: lost updates in covered conflict case = 0; 9 MiB write committed = 0; root removal committed = 0; cancelled writes committed = 0.
defects: none opened in this slice.
rulings: the 8 MiB budget is per shell command as specified; a script that exceeds it gets a clear ENOSPC error and does not escalate to another engine — cost if wrong: callers must split large outputs or explicitly use a higher tier.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: exercised the limit directly through the staged filesystem to avoid generating a multi-megabyte command string.
status: open — local CAS, budget, root guard and cancellation boundaries covered; multi-file publication fault injection, staging parity and competitor comparison remain.
