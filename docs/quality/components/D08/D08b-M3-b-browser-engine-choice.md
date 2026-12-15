id: D08b.M3.b          catalog: C0648      owner-domain: D08b Browser and web access
contract: Read-only DOM observations use Kitesurf; visual/WebGL/login requirements use Chromium only when Tier 5 is allowed; an open Chromium session never downgrades.
callers: `browserEngineFor` → BrowserSessionDO `operate` → persistent session record.
stores: session engine persisted in BrowserSessionRecord.
tests: `packages/agent-sdk/src/browser-runtime.test.ts` — default/visual/WebGL/login matrix plus below-ceiling refusal; `workers/browser/src/browser-session-state.test.ts` — current Kitesurf can elevate and current Chromium stays Chromium when requested needs fall.
cost classes used: T0 local Vitest
metrics: browser session state + DO suites 11/11; engine matrix 1/1; Browser and Agent SDK typechecks pass.
defects: none opened in this slice.
rulings: preserve the existing engine for the life of a session — cost if wrong: higher Chromium resources remain allocated until close/expiry after the task no longer needs them.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: no duplicate Chromium session is created when requirement decreases.
status: open — local engine policy verified; no provider-backed browser session run.
