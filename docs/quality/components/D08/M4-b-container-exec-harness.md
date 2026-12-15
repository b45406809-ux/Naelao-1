id: D08.M4.b              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Container execution preserves the guest exit code and stderr, bounds output, and kills the complete process group on timeout/cancel. Descendants that detach cannot survive; cleanup uncertainty fails closed.
callers: `code-exec.BASH_HARNESS` → `/exec` → `runGuest` process supervisor; `/shell` returns the explicit shell status.
stores: Container process state only; process supervisor keeps bounded output snapshots for active execution receipts.
tests: `container/process-supervisor.test.mjs` — mocked guest exits 7 with stdout preserved; deadline path sends SIGKILL to child process group and rejects within 2 s; `/proc` UID sweep tests verify detached guest cleanup and fail closed if cleanup cannot be confirmed. `just-bash-shell.test.ts` pins 15-line stderr tail in Tier 6 harness success/failure paths.
cost classes used: T0 local Vitest
metrics: exit code 7 preserved; timeout cleanup under 2 s; orphan cleanup unverifiable → fail closed; retained shell-harness stderr lines = 15.
defects: none opened in this slice.
rulings: expose `spawnImpl`, `killProcessGroup`, guest UID and proc root as internal runGuest test seams; production defaults remain fixed `setpriv`, UID 10001 and `/proc` — cost if wrong: test seams must never be wired from model input.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: kill process group then verify UID-scoped cleanup, retaining the container teardown fail-closed path.
status: open — local supervisor/harness contract tests pass; staging Container `/exec` integration, pids-limit fixture and live stderr tail observation remain.
