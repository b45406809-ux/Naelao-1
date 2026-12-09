id: D08.M2.j              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Retire `virtual-posix.ts` only after Just-Bash is enabled everywhere. While both routes exist, common supported commands must pass the same differential compatibility corpus.
callers: `code-exec` uses Just-Bash when `JUST_BASH_ENABLED`; otherwise legacy `executeVirtualPosix` fallback.
stores: Shared project workspace R2.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — deterministic differential subset for pwd, redirect/read, printf/wc, mkdir/append/read with isolated identical filesystem fixtures; outputs and file state match.
cost classes used: T0 local Vitest
metrics: differential mismatches in the shared smoke subset = 0; D08-B1 GNU Bash corpus Just-Bash 300/300 and virtual-posix 67/300 (233/300 mismatches), category counts captured by the test reporter.
defects: fixed legacy `printf` interpreting escaped newlines and missing `mkdir` support in its Tier 1 command set; D-055 tracks the measured full-corpus legacy gap.
rulings: retain both shells until the D08-B1 corpus passes and every Wrangler environment enables Just-Bash — cost if wrong: removing the fallback while a disabled environment remains would make Bash unavailable there.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: fixed the two observed legacy parity gaps and reran both engines against separate copies of the same fixture.
status: open — smoke subset parity passes; full legacy D08-B1 parity is 67/300 and requires ordered remediation or approved retirement; the production flag gate also remains.
