id: D08.M4.a              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Reserve capacity before container start, prewarm the Project-scoped container before the first Bash escalation, and route all threads/branches in one Project to its shared runtime identity.
callers: `code-runner.runContainer` → `sandboxInstanceName`/`toolSandbox` → `/prewarm` then `/exec`; DO `ensureMeter` reserves capacity before start.
stores: DurableSandbox DO allocation and container meter/capacity reservation.
tests: `code-runner-capacity.test.ts`, `execution-ladder.test.ts`, `sandbox-routing.test.ts` — prewarm precedes first Bash execution; both requests use same Project DO; branches share Project identity; explicit execution ID is retained across warm and exec requests; capacity wait retries are bounded and reauthorize.
cost classes used: T0 local Vitest
metrics: first Bash escalation request order = `/prewarm`, `/exec`; Project DO identities per test = 1; unauthorized starts = 0 in capacity fixtures.
defects: fixed first Tier 6 Bash escalation dispatching directly to `/exec` without a separate prewarm step.
rulings: prewarm per Bash invocation unless the same operation already prewarmed for lockfile rehydration; the DO returns quickly for a warm container and keeps capacity checks authoritative — cost if wrong: a redundant warm request adds one internal call.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: reuse the lockfile rehydration prewarm instead of issuing a second warm request.
status: open — local allocation identity and request order pass; staging cold/warm latency n=10 and capacity service observation remain.

### Compute hold refusal (2026-12-10)

Parent checkpoint `433fc0ca`, W1/D08.M4.a and D10.M3. Evidence: local T0,
real DynamicSandboxDO admission code with mocked Billing and Container
bindings. The fixed project shell route receives a 402 or 503 from the
compute reservation, rejects the invocation, starts zero containers, and
does not settle any usage. The project runtime generation stays at zero.
59/59 focused tests and Agents typecheck passed. No runtime or policy change.
Live Cloudflare execution remains open; see the [staging smoke admission
checklist](../../../operations/staging-container-smoke.md). Next: verify the
signed-in model-free launch path and live headroom before dispatching.
