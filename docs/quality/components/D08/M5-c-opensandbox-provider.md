id: D08.M5.c              catalog: C0647      owner-domain: D08 External computers / OpenSandbox
contract: OpenSandbox must use a credentialed HTTPS control-plane endpoint with no URL userinfo/query/fragment; provider requests use bounded JSON and stable idempotency keys. Runtime invocation remains denied until its execution endpoint is verified.
callers: OpenSandbox connection validation in `workers/sandboxes/src/index.ts`; `OpenSandboxProvider` implements allocate/inspect/start/pause/delete. Provider catalog keeps OpenSandbox unavailable; `invoke` fails closed.
stores: credentials are encrypted in the connection record; provider allocation receipts are handled by Sandboxes operation journals; no live OpenSandbox allocation performed.
tests: `providers/opensandbox.test.ts` — reject HTTP, missing key, credential-bearing/query endpoint; verify API key, fixed `/v1` path and idempotency metadata; encode sandbox ID; interpret inspect states; reject oversized/malformed JSON; fail closed for unverified runtime invocation; `provider-deletion-reconciliation.test.ts` — inspect-only deletion recovery.
cost classes used: T0 local Vitest; provider HTTP behavior simulated
metrics: focused OpenSandbox/Agent37/deletion suites = 25/25; provider invocation dispatches = 0 by contract.
defects: fixed provider adapter constructor accepting URL userinfo/query/fragment even though the connection route rejected those forms.
rulings: keep OpenSandbox unavailable until exact endpoint/runtime behavior and owner/provider admission are accepted; do not route an allocated sandbox to an unverified execution plane — cost if wrong: a provisioned but unusable allocation could incur provider charges.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: added a focused provider suite and aligned adapter endpoint validation with route-level credential-safe URL validation.
status: open — local adapter checks and typecheck pass; live HTTPS/key acceptance, provider billing consent/allowance, runtime execution contract, checked workspace sync and deletion evidence remain unverified. Provider rollout remains unavailable.
