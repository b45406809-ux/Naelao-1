id: D08.M1.a              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Pure, deterministic shell-command classification returns the strongest required execution tier without exposing tier choice to the model. Ordinary builtins use Tier 1; registered service capabilities use Tier 2; workflows use Tier 3; DOM browser use Tier 4; visual browser use Tier 5; native or unresolved executables reserve Tier 6. Shell parse failures propagate except command substitution, which reserves Tier 6 for guarded rejection at execution. No side effects or external provider calls.
callers: `classifyExecutionRouteWithSentry` → `ScriptToolSurface.run`/Bash routing in `workers/agents/src/script-engine/tool-surface.ts`; exported for tests and package consumers through `script-engine/index.ts`.
stores: none. External runtime dispatch occurs after classification in the code-exec path.
tests: `workers/agents/src/script-engine/execution-ladder.test.ts` (80-command table, quoted false positives, monotonicity, route and sentry cases).
cost classes used: T0 (local Vitest)
metrics: command matrix 80/80 expected tiers; quoted false-positive checks pass. On the 300-case D08-B1 corpus, the active Just-Bash route’s AST preflight accepts 300/300 cases (false container-escalation rate 0/300 = 0%, target ≤2%). The routed `ScriptToolSurface.run("Bash", ...)` fixture also records 286 successful outputs, 14 expected nonzero command results, and zero fallback receipts with an in-memory workspace and trapped fetch.
defects: none opened in this slice; source explicitly records known broader D08 routing risks in Part 10.
rulings: retain deterministic AST classification and reserve Tier 6 for unknown commands until explicit capability discovery resolves them; unknown commands must not run at a weaker tier — cost if wrong: extra container allocation for an unsupported command.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: none.
status: open — local 80-command route matrix, D08-B1 static preflight metric, and 300-case active-route receipt comparison pass; competitor comparison and full Part 2 closure evidence remain.
