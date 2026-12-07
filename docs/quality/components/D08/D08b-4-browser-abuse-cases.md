id: D08b.4             catalog: C0648      owner-domain: D08b Browser and web access
contract: Browser sessions stop after 32 actions; unavailable provider requests return `browser_provider_unavailable` with a retry hint; page content remains untrusted and out-of-scope origins are blocked.
callers: BrowserSessionDO action counter/provider error mapping → Agent SDK origin policy → researcher/browser tool protocol.
stores: action count and durable browser-session state.
tests: `browser-session-state.test.ts` covers the 31/32 action boundary; `BrowserSessionDO.test.ts` confirms provider unavailability returns HTTP 503 with `Retry-After: 5`; Agent SDK browser runtime tests cover blocked origins/count.
cost classes used: T0 local Vitest
metrics: Browser state + DO suites 16/16; Browser typecheck passes.
defects: none opened in this slice.
rulings: use a bounded five-second retry hint only for unavailable provider errors; do not retry actions internally — cost if wrong: clients retry too quickly, or a transient action remains pending until an explicit retry.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: specific retry hint avoids a silent engine/provider fallback.
status: open — local limits and provider-error contract verified; other extreme scenarios remain.
blocked: live prompt-injection outcomes, 2FA/revoke races, CAPTCHA user handoff, Arabic/Japanese provider page ordering, and 50-session per-Space capacity need T1/T2 runtime fixtures, approved browser capacity and T3 model evaluation. No concurrency admission implementation is present for 50 sessions.
resume condition: create licensed local site fixtures; implement a per-Space durable admission/queue contract before load testing; use approved staging browser binding for in-flight revoke, idle cleanup and provider quota cases; obtain OpenRouter admission for untrusted-page and no-results model tests.
