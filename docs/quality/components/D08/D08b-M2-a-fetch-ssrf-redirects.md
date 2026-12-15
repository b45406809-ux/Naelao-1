id: D08b.M2.a          catalog: C0648      owner-domain: D08b Browser and web access
contract: Public page GETs validate every redirect destination against SSRF policy, stop after five redirects, reject unsafe schemes/credentials, and bound response text.
callers: Knowledge `/internal/web-search/fetch` → `fetchSsrfGuarded` → Agents `web-search.fetch_page` / `fetch-md`.
stores: none.
tests: `workers/knowledge/src/web-fetch.test.ts` — public redirect rechecked, public→private denied before second request, redirect loop stops at five hops, streamed response caps at 100 KiB and reports `truncated`, invalid scheme and overlong URL rejected. `readBoundedText` consumes the already-decoded Fetch response stream, so compressed expansion is covered at the application byte cap.
cost classes used: T0 local Vitest
metrics: Knowledge web-fetch suite 17/17; Knowledge typecheck passes.
defects: none opened in this slice.
rulings: retain the stricter 100 KiB extraction cap under the spec's 4 MiB proxy maximum; measure decompressed response bytes — cost if wrong: callers receive shorter page excerpts and may need another bounded fetch.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: reject at redirect hop before outbound request; cancel response body once the cap is reached.
status: open — local redirect and bound behavior verified; T1 real-page replay remains unmeasured.
blocked: 50-page real-world extraction snapshot and readability comparison require a licensed snapshot corpus and recorded source set.
resume condition: provide the redistribution-cleared 50-page corpus and compare extracted main text against the fixed reference/readability baseline.
