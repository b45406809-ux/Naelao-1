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
status: open — local limits, provider-error contract, RTL/Japanese extraction (T1 fixture `rtl.html`), late profile save after revoke (T0) and the per-Space session cap with queue (T0, D-071) verified; staging and model-judged rows remain.
blocked: live prompt-injection outcomes, 2FA/revoke races, CAPTCHA user handoff, Arabic/Japanese provider page ordering, and 50-session per-Space capacity need T1/T2 runtime fixtures, approved browser capacity and T3 model evaluation. Per-Space admission now exists (BrowserAdmissionDO, default 5 sessions per Space, FIFO queue with `browser_capacity_queued` + retry hint); the 50-session T2 load run on staging remains.
resume condition: create licensed local site fixtures; implement a per-Space durable admission/queue contract before load testing; use approved staging browser binding for in-flight revoke, idle cleanup and provider quota cases; obtain OpenRouter admission for untrusted-page and no-results model tests.
- 2026-12-14: rulings — per-Space cap default 5 (`BROWSER_SESSIONS_PER_SPACE`, 1–50): the spec names no number and Cloudflare's per-account browser concurrency limit is unverified here — cost if wrong: a busy Space waits more than needed, or the account limit is hit before the Space cap; a full Space answers 429 with a queue position rather than holding the request open — cost if wrong: agents must retry (the message says so).
