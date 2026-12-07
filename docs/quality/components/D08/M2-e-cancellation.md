id: D08.M2.e              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Cancellation/deadline aborts Tier 1 within one second, loop and command limits bound interpreter work, and aborted or failed scripts publish no staged files.
callers: `executeJustBash` deadline timer and abort signal; interpreter execution limits (5,000 commands / 20,000 loop iterations).
stores: Project workspace R2; only successful Tier 1 scripts commit.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — timed sleep abort, 200 ms infinite loop ends in <1 s via interpreter command cap, no staged file after either abort, and `echo > file; false` failure publishes no file.
cost classes used: T0 local Vitest
metrics: cancellation/loop termination <1 s; staged writes after cancellation or nonzero result = 0.
defects: fixed a nonzero interpreter result path that committed staged writes before `code-exec` raised the failure.
rulings: return bounded nonzero results to the caller without committing the overlay; the caller raises failure and does not fall back to another engine — cost if wrong: failed local work is discarded and must be retried explicitly.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: preserved explicit interpreter command/loop ceilings and made deadline abort share the same no-commit boundary.
status: open — local cancellation and failed-mutation boundaries pass; staging deadline observation and competitor comparison remain.
