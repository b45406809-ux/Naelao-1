id: D08.M6.a              catalog: C0647      owner-domain: D08 Model tool exposure
contract: Every capability in a worker brief is either a native model tool or an operation registered in the current prebuilt registry and has an exact callable interface. Capability dispatch still uses the normal host authorization/tier checks.
callers: `workerBrief` emits native tools separately from prebuilt operation names; native operations use `Naelao` Bash syntax `naelao op <operation> --params '<JSON object>'` → parsed operation → normal `tools.run`; role prebuilt restrictions remain applied by `constrainRosterCapabilities`.
stores: no new persistent state.
tests: `worker-roster.test.ts` — every roster capability maps to a current native tool or registered prebuilt op and every nonnative name has exact command syntax; `virtual-cli.test.ts` — exact op dispatch, missing params, and recursive native Bash dispatch rejected; reasoner schema tests confirm offered native tool names.
cost classes used: T0 local Vitest
metrics: roster/virtual CLI/reasoner tests = 32/32; roster unknown/unregistered capability names = 0.
defects: fixed false roster advertisements: `Write`, dotted web-search/browser-use names, business-email aliases and nonexistent document conversion; added the missing guarded generic operation invocation syntax.
rulings: expose generic operation invocation only as a Bash CLI route and let the normal operation registry enforce availability, scope, authorization and tier — cost if wrong: unsupported operation requests return the registry's bounded unknown-operation error.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: distinguish native tools from callable operation capabilities in the brief and use one generic JSON command form rather than per-operation duplicate parsers.
status: open — local naming and dispatch syntax pass; T3 model completion-rate sample n=10 per worker remains blocked on the shared inference campaign admission/remaining budget and approved model routing.
