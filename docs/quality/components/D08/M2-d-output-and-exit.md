id: D08.M2.d              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Tier 1 stdout and stderr are bounded by `maxOutputBytes` with an `output_limit` event; nonzero shell exit status is surfaced as failure. Container harness retains only the final 15 stderr lines on success and failure.
callers: `executeJustBash` output limiter; `code-exec` Tier 6 `BASH_HARNESS`.
stores: None.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — stdout and stderr each truncated at 100 bytes with an output-limit event; `false` rejects through public Bash operation; BASH_HARNESS source asserts the final 15 stderr lines are selected in both result paths.
cost classes used: T0 local Vitest
metrics: Tier 1 stdout/stderr bound = 100 bytes in fixture; retained container stderr lines = 15 by source invariant.
defects: fixed container BASH_HARNESS returned unbounded stderr text on normal completion and embedded all stderr lines into thrown failure text.
rulings: retain the newest 15 stderr lines for container diagnostics while stdout remains subject to the runner's existing output cap — cost if wrong: older context may be omitted from a failure report.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: one shared `tailStderr` function in the embedded harness success path plus the same tail bound in the exception path.
status: open — local output boundaries pass; container runtime integration, stderr fidelity and competitor comparison remain.
