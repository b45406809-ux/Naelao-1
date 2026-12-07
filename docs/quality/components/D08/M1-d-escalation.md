id: D08.M1.d              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: When Just-Bash refuses an unknown/native command, discard its staged Tier 1 writes and execute the original complete script once in the approved container. If the container execution fails, do not replay it on another engine.
callers: `code-exec` Bash preflight through `executeJustBash`, then the Tier 6 container fallback.
stores: StagedWorkspaceFs in memory; workspace R2 is only changed by a successful Tier 1 commit or the container publication path.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — whole-script fallback receives `echo staged > file; git status`, successful fallback count is one, failed fallback count is one, and neither publishes the staged Tier 1 file.
cost classes used: T0 local Vitest
metrics: fallback dispatch count = 1; uncommitted Tier 1 writes after fallback = 0 in both success and failure fixtures.
defects: none opened in this slice.
rulings: include known shell builtins in `isDeclaredNativeCommand` so a mixed script containing `echo` plus native `git` remains an approved complete Tier 6 shell script — cost if wrong: an unlisted builtin still fails closed instead of silently running in another engine.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: none.
status: open — local fallback transaction behavior is covered; staging container behavior, full compatibility corpus and competitor comparison remain.
