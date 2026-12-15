id: D08.M2.f              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Platform words and registered commands dispatch through the shared authorized resolver. External effects are marked before dispatch; once a platform/API effect may have occurred, a later unknown command does not trigger whole-script fallback/replay.
callers: `executeJustBash` platform command registration, `VirtualCliDispatcher`, `code-exec` `resolve` and extension command registry.
stores: Platform-owned APIs; local workspace writes are staged until successful shell completion.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — shell authorization denial blocks platform dispatch; `fetch-md` call runs once; API call followed by runtime missing command does not rerun; platform CLI output pipes through the shell; registered command output is captured.
cost classes used: T0 local Vitest
metrics: denied platform dispatches executed = 0; external effect handler calls in no-replay fixtures = 1.
defects: none opened in this slice.
rulings: mark platform dispatch as potentially external before invoking the resolver, including failed/unsupported resolution, to prevent uncertain side effects from being retried — cost if wrong: some safely retryable read-only dispatches require explicit caller retry.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: use the same `authorize` callback for platform command words and normal executable names before the handler runs.
status: open — local authorization and no-replay behavior covered; approval UX and staging API replay boundary remain.
