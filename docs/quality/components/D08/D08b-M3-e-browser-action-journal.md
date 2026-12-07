id: D08b.M3.e          catalog: C0648      owner-domain: D08b Browser and web access
contract: Each consequential browser action is claimed durably before execution; identical committed action IDs replay the stored result; changed input conflicts; a prepared/indeterminate claim requires reconciliation and is never blindly replayed.
callers: BrowserSessionDO `act` → BrowserActionJournal claim → provider action → committed result or reconciliation-required response.
stores: BrowserSessionDO SQLite-backed BrowserStateStorage `action:<id>` row.
tests: `browser-session-state.test.ts` verifies first claim, same-input pending claim, changed-input conflict, indeterminate finish and committed result replay; Agent SDK `browser-runtime.test.ts` verifies press is authorized only for Enter/Tab/Escape; BrowserSessionDO checks committed result before any provider action.
cost classes used: T0 local Vitest
metrics: Browser state + DO suites 12/12; Agent SDK browser runtime 4/4; Browser, Agents, Agent SDK, Spaces typechecks/build pass.
defects: none opened in this slice.
rulings: require reconciliation after a prepared claim without a committed result; do not replay a browser mutation solely because the caller retried — cost if wrong: a user may need to refresh/observe before choosing a new action ID.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: committed result replay avoids a second provider action.
status: open — local journal and keyboard action authorization verified; provider-backed Enter form fixture remains.
blocked: T1 browser provider form interaction requires the local fixture site and approved browser runtime binding; no provider call made in this slice.
resume condition: implement the T1 form fixture through the approved browser test environment, submit with `browser.press` Enter, and verify action journal replay and resulting page state.
