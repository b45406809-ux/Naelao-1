id: D08.M3.b              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: `code.execute_python` runs pure computation in a fresh Python/Wasm isolate with no project filesystem, outbound network or dependency installation. Input/output are bounded; timeout is greater than zero and at most 30 seconds; unavailable packages report the required higher capability.
callers: `code-exec` `code.execute_python` → `buildCodeRunner` → `runIsolate` with Python Worker Loader module.
stores: None; each call starts with a fresh Python namespace.
tests: `prebuilt/code-exec-python.test.ts`, `shell-extras/python-router.test.ts`, `shell-extras/runtime-commands.test.ts` — arithmetic/input/stdout, fresh globals, no outbound binding or raw secrets, oversized output rejection, timeout/capacity release, invalid timeout, missing dependencies and no pip fallback.
cost classes used: T0 local Vitest
metrics: targeted suites pass 81 tests; Python Worker Loader `globalOutbound:null`; dependency installs = 0; timeout cap = 30 s.
defects: none opened in this slice.
rulings: do not install arbitrary packages or silently switch Python to native/container — cost if wrong: unsupported imports fail and require an explicitly approved higher-tier execution.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: pinned Python/Wasm runtime uses stdlib only and disables outbound access.
status: open — local provider-double tests pass; live Cloudflare Wasm behavior, warm latency target and staging acceptance remain.
