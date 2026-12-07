id: D08b.M3.c          catalog: C0648      owner-domain: D08b Browser and web access
contract: Every intercepted navigation/resource/frame is checked against the immutable authorized-origin set, HTTP(S)/credential rules, the 128-request ceiling, and DNS-backed SSRF validation before it continues; denials fail the operation.
callers: BrowserSessionDO request interception → Agent SDK `browserSubrequestAllowed` → `checkSsrf`.
stores: none.
tests: `packages/agent-sdk/src/browser-runtime.test.ts` covers permitted origin, disallowed origin, credentials, protocol and 128/129 boundary; BrowserSessionDO route/DO tests pass. Fetch and navigation tests cover repeated SSRF checks for redirects.
cost classes used: T0 local Vitest
metrics: SDK browser runtime tests 2/2; Browser Session DO tests 6/6; Agent SDK and Browser worker typechecks pass.
defects: none opened in this slice.
rulings: reject over-limit and unauthorized origin requests before DNS checks and network continuation — cost if wrong: pages with many authorized assets stop at 128 requests.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: one shared deterministic gate before the existing SSRF resolver; no silent third-party asset allowlist expansion.
status: open — local origin/count policy verified; live browser/provider navigation not run.
