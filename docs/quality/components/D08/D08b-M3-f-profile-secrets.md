id: D08b.M3.f          catalog: C0648      owner-domain: D08b Browser and web access
contract: Website profile cookies and localStorage are restored only for authorized origins; values entered through private verification are sealed and redacted from observation text/title/URL; revocation cancels the live session.
callers: BrowserSessionDO profile load/save → WebsiteProfileDO encryption and registry → browser-session cancel; observation construction uses sealed session redactions.
stores: AES-GCM encrypted WebsiteProfileDO state and separately sealed transient verification redactions.
tests: `website-profile.test.ts` checks cookie domain and exact-origin localStorage filtering plus encryption/owner binding; `browser-observation-bounds.test.ts` verifies secret replacement; Browser worker index/DO tests verify revocation failure remains retryable and session closure semantics.
cost classes used: T0 local Vitest
metrics: Browser profile, observation and DO suites 17/17; Browser typecheck passes.
defects: none opened in this slice.
rulings: cookie domains may match the exact host or its subdomains; localStorage is exact-origin only — cost if wrong: parent-domain cookies may be omitted or shared to a narrowly authorized subdomain.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: allowlist filtering before browser restore and exact-origin check again inside the page initialization callback.
status: open — local policy verified; no live browser login, revoke-during-action or secret redaction integration trace.
blocked: T2 live revoke during active provider session requires approved browser runtime binding and test account.
resume condition: run the approved disposable test-account login, confirm cookie/localStorage scope, type an authorized verification secret and inspect all observation/log outputs, revoke mid-action and verify the next operation fails closed.
