id: D08.M1.b              catalog: C0736      owner-domain: D08 Tools / shell / code execution
contract: Route analyzable stdlib-only Python to the isolate. Route non-stdlib imports, process/socket/native modules, pip, oversized source, dynamic code, and supported dynamic OS process calls to the project container. Only known isolate capability/runtime failures may escalate; ordinary user errors and successful runs do not. Remember successful/fallback tier by salted script hash with bounded LRU.
callers: `runtime-commands.ts` classifies Bash Python commands before `runSpec`; `shouldEscalate` and `TierMemory` govern fallback and repeat-run routing.
stores: process-local bounded `TierMemory` (512 default); no external provider or persistent store.
tests: `workers/agents/src/script-engine/shell-extras/python-router.test.ts`; `runtime-commands.test.ts`.
cost classes used: T0 local Vitest
metrics: targeted router/runtime regression suite 77/77; specified import corpus and dynamic-code/process/network cases pass. 256 KiB upper bound and LRU size covered. Full 10,000-run property test and real isolate/container latency not measured.
defects: none opened in this slice.
rulings: treat `exec`, `eval` and `compile` as container-only because the source cannot be statically bounded — cost if wrong: safe dynamic scripts incur container startup and runtime cost.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: none.
status: open — local route contract and escalation boundaries covered; property scale, measured isolate/container performance and competitor comparison remain.
