id: D08b.M3.d          catalog: C0648      owner-domain: D08b Browser and web access
contract: Browser observations carry at most 1,200 Unicode characters of untrusted page text, revision-scoped actionable handles, and a maximum 30-second expiry bounded by scope expiry.
callers: BrowserSessionDO `operate` → AX tree collection → BrowserObservation → scoped action validation.
stores: revision-keyed element references in BrowserSessionDO storage.
tests: `browser-observation-bounds.test.ts` covers 1,200 code-point text cap without surrogate corruption and bounded accessibility/frame traversal; Agent SDK `browser-runtime.test.ts` verifies stale revision and expired observation refusal; BrowserSessionDO writes handles under the current revision key and marks observations untrusted.
cost classes used: T0 local Vitest
metrics: Browser observation + DO suites 10/10; SDK browser runtime suite 3/3; Browser typecheck and Agent SDK build pass.
defects: none opened in this slice.
rulings: bound by Unicode code points rather than UTF-16 units — cost if wrong: the output can contain slightly more UTF-8 bytes for CJK or emoji, still bounded at 1,200 user-perceived characters.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: visit at most 16 frames/64 nodesets and 8,192 AX nodes while producing at most 80 actionable elements.
status: open — local limits and stale revision contract verified; real provider observation and T1 form fixture remain.
