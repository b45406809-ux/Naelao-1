id: D08.M3.a              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: `code.run_js` executes an exported `run(args, ctx)` module in a fresh Tier 2 isolate with no ambient imports, no outbound networking, bounded input/output and an explicit wall deadline (30 s default, maximum 30 s).
callers: `code-exec` `code.run_js` admission → `runTier` → `buildCodeRunner` → `runIsolate`.
stores: None beyond compiled immutable module cache and explicit scoped RPC capabilities.
tests: `prebuilt/code-exec-run-js.test.ts`, `dynamic-code.test.ts`, `isolated-runtime.test.ts` — fetch rejected before dispatch; dynamic imports denied; Worker Loader config has `globalOutbound:null`, no raw host secrets; valid module Tier 2; 1 s requested timeout kills a hung isolate; invalid timeout rejected.
cost classes used: T0 local Vitest
metrics: ambient network dispatches = 0; valid module Tier = 2; requested 1 s deadline kills hung isolate; default deadline = 30 s.
defects: fixed missing explicit `code.run_js` wall timeout (isolate default was 15 s versus spec's 30 s) and added bounded timeout input validation.
rulings: cap run_js timeout at 30 seconds so untrusted code has a clear default/maximum wall budget — cost if wrong: longer CPU tasks need a durable workflow or approved container.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: pass an explicit per-call wall limit to the isolate runner while retaining its CPU and memory enforcement.
status: open — local isolation boundary covered; Cloudflare Worker Loader enforcement and latency benchmark remain.
