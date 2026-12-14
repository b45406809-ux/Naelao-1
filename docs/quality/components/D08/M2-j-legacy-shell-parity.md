id: D08.M2.j              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Retire `virtual-posix.ts` only after Just-Bash is enabled everywhere. While both routes exist, common supported commands must pass the same differential compatibility corpus.
callers: `code-exec` uses Just-Bash when `JUST_BASH_ENABLED`; otherwise legacy `executeVirtualPosix` fallback.
stores: Shared project workspace R2.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — deterministic differential subset for pwd, redirect/read, printf/wc, mkdir/append/read with isolated identical filesystem fixtures; outputs and file state match.
cost classes used: T0 local Vitest
metrics: differential mismatches in the shared smoke subset = 0; D08-B1 GNU Bash corpus Just-Bash 300/300 and virtual-posix 67/300 (233/300 mismatches), category counts captured by the test reporter.
defects: fixed legacy `printf` interpreting escaped newlines and missing `mkdir` support in its Tier 1 command set; D-055 tracks the measured full-corpus legacy gap.
rulings: (2026-12-14, W1 run) do not remediate the legacy `virtual-posix` shell toward the 300-command corpus: the contract retires it once Just-Bash is enabled everywhere, and Just-Bash already carries the parity corpus, so fixing 233 legacy gaps is work the retirement deletes — cost if wrong: if the production `JUST_BASH_ENABLED` rollout stalls, legacy users keep the 67/300 shell longer. Retirement waits on the owner-gated production flag. retain both shells until the D08-B1 corpus passes and every Wrangler environment enables Just-Bash — cost if wrong: removing the fallback while a disabled environment remains would make Bash unavailable there.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: fixed the two observed legacy parity gaps and reran both engines against separate copies of the same fixture.
status: blocked — smoke subset parity passes; full legacy parity 67/300 is not remediated by ruling (retire instead); retirement waits on the owner-gated production `JUST_BASH_ENABLED` enablement.
blocked: retirement of `virtual-posix.ts` needs production `JUST_BASH_ENABLED` (owner-gated rollout flag).
resume condition: owner enables `JUST_BASH_ENABLED` in production and Just-Bash serves all shell traffic; then delete the legacy fallback and its parity lane.
