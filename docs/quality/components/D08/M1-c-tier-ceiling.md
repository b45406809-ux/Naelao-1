id: D08.M1.c              catalog: C0647, C0736      owner-domain: D08 Tools / shell / code execution
contract: Enforce the current project maxTier before script creation, tier elevation on update, prebuilt operation execution and stored-script execution. Tier 6 dispatch is refused when the ceiling is lower; Tier 2 Python remains allowed at a Tier 2 ceiling. Just-Bash wrappers cannot allocate a stronger runtime without its own ceiling check.
callers: `ScriptToolSurface.create`, `update`, `run` prebuilt/stored-script paths; `code-exec` rechecks Tier 6 during native fallback.
stores: SkillLibrary R2 objects; no new persistence or provider calls.
tests: `workers/agents/src/script-engine/script-tier-ceiling.test.ts`; existing `prebuilt/code-exec-python.test.ts`.
cost classes used: T0 local Vitest
metrics: author/run ceiling assertions and adversarial xargs wrapper refusal pass; Tier 6 runner dispatches under a Tier 2 ceiling = 0 in the test. Isolate Python under a Tier 2 ceiling passes.
defects: none opened in this slice.
rulings: allow Just-Bash commands that remain virtual or use the bounded Tier 2 Python isolate; reject unsupported xargs wrapper syntax before native dispatch — cost if wrong: some valid host xargs flags require an approved higher tier.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: none.
status: open — local ceiling boundaries covered; T2 customer-facing acceptance, broader wrapper fuzzing and competitor comparison remain.
