# D08.M2.j legacy shell retirement plan — 2026-12-13

Status: **local review plan only; not a cutover, flag change, rollout, or deployment.** This plan records the owner correction that ends legacy parity work while preserving the historical D08-B1 report and all NPR6/NPR7/staging gates.

## Verified caller and configuration inventory

- `workers/agents/src/script-engine/prebuilt/code-exec.ts:32-33,347-377,485-486` is the production `executeVirtualPosix` call path. With `justBashEnabled` true, `executeJustBash` may return `null`; the current code then tries `canRunVirtually` and silently runs the legacy interpreter. With the flag false, the current path invokes legacy directly.
- `workers/agents/src/script-engine/just-bash-shell.ts:35` imports `VirtualFileSystem`, `VirtualPosixOptions`, and `VirtualShellResult` as types from `virtual-posix.ts`; move these types to a neutral module before deleting the runtime file.
- `workers/agents/src/script-engine/tool-surface.ts:1067-1108` changes shell admission/routing under Just-Bash. `workers/agents/src/do/NaelaoAgentDO.ts:2209-2210` sets the execution flag only for the exact string `JUST_BASH_ENABLED === "true"`; the field is optional in `script-engine/types.ts:1013-1015`.
- Repository Wrangler configuration is false for default/development (`workers/agents/wrangler.toml:372-377`), true for staging (`:441-456`), and false for production (`:518-532`). The environment-specific `vars` replace top-level variables (`:444-445`). These are repository values only; no live deployed configuration was queried.
- No persisted Project/Agent engine-selection setting was found. Run state holds working directory/environment but does not choose the engine (`script-engine/types.ts:1269`). `infra/environment/resource-map.json:2776,2843` inventories the environment flag.
- Other direct legacy references are `virtual-posix.test.ts`, `write-guard.test.ts`, `tests/plan/10-virtual-shell.test.ts`, and the historical differential tests in `just-bash-shell.test.ts`. The current flag-off test explicitly expects a legacy write to succeed. Preserve the write-guard contract when migrating coverage.
- `r2-workspace.ts:99` exports `executeVirtualShell` for Tier-1 virtual filesystem `read/write/delete/list/grep`; `execution-ladder.ts:151` calls it for those operations. This is not the Bash interpreter and is **not** part of legacy-shell deletion.

## Reversible cutover patch sequence

1. Keep the owner amendment local. Freeze new `virtual-posix` parity fixes; retain existing counts only as history.
2. Do not change any flag while default/development and production are false. First complete the existing NPR6 staging-live proof at its authorized deployed SHA and allowance; preserve its original owner/NQA02/spend gates. NPR7 production flag change still requires recorded approval. Verify every environment's actual deployed setting; Wrangler source values alone do not prove deployment state.
3. In a separate, unshipped implementation patch, move shared types to a neutral module; remove the `executeVirtualPosix` import/fallback from `code-exec.ts`; do not invoke legacy behavior when Just-Bash returns `null`; either route through the existing authorized escalation path or return a clear unsupported/configuration error. When the flag is false, fail explicitly with a configuration error rather than silently using legacy.
4. Keep `inspectMutation`, authorization, workspace file scope, staged writes, cancellation, output/time limits, project isolation, and existing container escalation rules unchanged. Do not add new command capabilities or alter admission policy.
5. Replace legacy-only tests with focused tests for: flag-enabled supported benign command through Just-Bash; flag-disabled explicit error and zero writes; Just-Bash unsupported command with no legacy fallback; and write-guard/path isolation on the Just-Bash path. Keep historical D08-B1 metrics as a dated record, not as an invitation to rerun unreviewed fixtures.
6. Only after authorized rollout evidence and one week without escalation regressions remove `virtual-posix.ts`, `shell-parser.ts` if unused, obsolete legacy tests, and stale symbol inventory. If any environment is still false or unknown, do not remove the implementation.

## Exact resume conditions

- Authorized NPR6 staging-live proof is completed and reconciled at its exact deployed SHA with the existing approved allowance.
- NPR7 production flag change has explicit recorded approval; no flag change is authorized by this local plan.
- Every environment configuration and deployed setting is verified on; all `vars` replacement behavior is accounted for.
- Focused migration tests show explicit fail-closed behavior, no virtual-posix fallback, no write on disabled config, preserved authorization/isolation, and correct Just-Bash routing.
- The authorized production rollout is observed for one week with no escalation regression before deleting the legacy implementation.

No code removal, test rewrite, flag update, staging action, push, or deployment is included in this plan.
