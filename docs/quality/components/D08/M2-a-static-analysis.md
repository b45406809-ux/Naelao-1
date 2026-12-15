id: D08.M2.a              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Tier 1 accepts only scripts whose command words resolve to registered Just-Bash commands, safe builtins, platform words or registered extensions. Dynamic execution and wrappers containing unknown executables fail closed before interpretation.
callers: `code-exec` Bash preflight calls `analyzeJustBashCommand` before `executeJustBash`.
stores: None.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — existing adversarial coverage plus a deterministic 1,000-script grammar corpus covering direct calls, xargs, timeout, env, command, nohup, command substitution and function bodies. Every unknown generated executable is reported in analysis and refused; generated known commands remain accepted.
cost classes used: T0 local Vitest
metrics: false accepts in the generated unknown-command corpus = 0/1,000; D08-B1 known-command preflight false escalations = 0/300.
defects: fixed `COMMAND_WRAPPERS` omitted unknown executable words after wrapper options, allowing the analyzer to accept a script whose runtime lookup would fail.
rulings: reject all `find -exec` / `-execdir` invocations because their command can be dynamically expanded and no bounded parser can prove the target statically — cost if wrong: some safe find execution requires container escalation.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: wrapper argument parsing now extracts the executable for xargs, timeout, env, time, command, builtin and nohup; find execution remains fail closed.
status: open — deterministic analyzer and D08-B1 preflight corpus pass; parser differential instrumentation and competitor comparison remain.
