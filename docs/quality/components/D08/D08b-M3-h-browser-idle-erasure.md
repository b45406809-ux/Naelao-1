id: D08b.M3.h          catalog: C0648      owner-domain: D08b Browser and web access
contract: Browser Durable Object alarms close idle/expired sessions; cancel/erasure stops active work, closes provider resources, deletes private screenshots/state, and retains only a non-sensitive tombstone.
callers: BrowserSessionDO fetch updates idle alarm → `alarm()` → `closeSession`; explicit cancel, profile revoke and project erasure use the same close path.
stores: session DO state, provider session, exact R2 screenshot prefix and profile lease.
tests: `BrowserSessionDO.test.ts` idle alarm purges the record and writes only a closed tombstone; `index.test.ts` project erasure closes exact scope and empties screenshot prefix; profile revoke failure returns retryable 503 instead of claiming completion.
cost classes used: T0 local Vitest
metrics: Browser DO, route and state suites 19/19; Browser typecheck passes.
defects: none opened in this slice.
rulings: cleanup tombstone is retained after sensitive state removal so stale session IDs cannot reopen — cost if wrong: a reset requires a new session ID.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: one close path shared by idle timeout, explicit cancel, revoke, and erasure.
status: open — local idle/erasure cleanup verified; active provider cancellation and orphan-session metrics remain staging/live checks.
blocked: T2 idle+1 minute provider-session enumeration and cancellation during active provider action require approved Browser binding and account.
resume condition: execute the staging idle and in-flight revoke cases; verify zero provider sessions, no surviving exact-prefix artifacts, and the subsequent operation fails closed.
