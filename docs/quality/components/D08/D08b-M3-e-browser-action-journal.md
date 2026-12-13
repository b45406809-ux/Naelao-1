id: D08b.M3.e          catalog: C0648      owner-domain: D08b Browser and web access
contract: Each consequential browser action is claimed durably before execution; identical committed action IDs replay the stored result; changed input conflicts; a prepared/indeterminate claim requires reconciliation and is never blindly replayed.
callers: BrowserSessionDO `act` → BrowserActionJournal claim → provider action → committed result or reconciliation-required response.
stores: BrowserSessionDO SQLite-backed BrowserStateStorage `action:<id>` row.
tests: T1 `fixture-site.t1.test.ts` types into a button-less search box, presses Enter, sees the results page, then replays the same action id and gets the stored result with no second request to the site; `browser-session-state.test.ts` verifies first claim, same-input pending claim, changed-input conflict, indeterminate finish and committed result replay; Agent SDK `browser-runtime.test.ts` verifies press is authorized only for Enter/Tab/Escape; BrowserSessionDO checks committed result before any provider action.
cost classes used: T0 local Vitest; T1 local fixture site with local Chromium
metrics: Browser state + DO suites 12/12; Agent SDK browser runtime 4/4; Browser, Agents, Agent SDK, Spaces typechecks/build pass.
defects: D-062 (type did not focus; press returned before its navigation loaded) fixed in aea974f93.
rulings: require reconciliation after a prepared claim without a committed result; do not replay a browser mutation solely because the caller retried — cost if wrong: a user may need to refresh/observe before choosing a new action ID.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: committed result replay avoids a second provider action.
status: open — local journal, Enter-to-search and committed replay verified with the T1 fixture; provider-backed run on staging remains.
blocked: staging Cloudflare Browser Rendering run needs the approved staging browser binding and a QA run.
resume condition: run the same Enter/replay sequence through the staging browser worker for a QA Space and record the receipt.
