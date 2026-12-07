id: D08.M5.d              catalog: C0647      owner-domain: D08 External computers / Modal
contract: Modal host accepts only a signed tenant/Space/Project request, exact digest-pinned image, allowed region/GPU/resource profile and body ≤16 KiB; deterministic operation naming recovers uncertain create through lookup before any retry; provider IDs are resolved against the signed scope before inspect/delete.
callers: separately hosted Node Modal host `createModalHostServer` → `createModalHostHandler` → Modal SDK provider. Agents worker currently has no Modal host binding or runtime caller.
stores: Modal provider sandboxes and deterministic name metadata; signed operation identity is request-scoped. No provider call or live resource used in this slice.
tests: `workers/modal-host/src/host.test.ts` — request signature binds method/path/scope/operation/idempotency/body; cross-scope denial; create dedupe and uncertain-create lookup; exact configured image digest, allowed region/GPU, CPU/memory/time limits; >16 KiB refusal; provider-ID ownership before inspect/terminate.
cost classes used: T0 local Vitest
metrics: Modal host tests = 9/9; provider effects on invalid signature/spec/oversize/cross-scope input = 0.
defects: extended acceptance tests for unsupported GPU, malformed image digest pin and oversize body, which had not been asserted in the host suite.
rulings: keep the host independently gated and do not bind it into Agents while private SDK/runtime acceptance is absent — cost if wrong: dormant code cannot satisfy product availability, but prevents unaccepted provider dispatch.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: deterministic operation identity and read-only lookup avoid duplicate Modal allocation after a lost response.
status: open — local signature/spec/identity validation passes; staging acceptance is blocked because Agents has no Modal binding, and host deployment secrets/beta/private-gRPC acceptance/provider allowance are not admitted here. No provider or live deployment action occurred.
