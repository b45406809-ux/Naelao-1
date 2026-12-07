id: D08b.M3.g          catalog: C0648      owner-domain: D08b Browser and web access
contract: Screenshots store only under `.perception/<tenant>/<space>/<run>/<session>/`; ordinary observations return a scoped path/metadata; image bytes are loaded only by explicit `see`.
callers: BrowserSessionDO screenshot → `browserScreenshotPath` → BROWSER_ARTIFACTS; browser.use screenshot receipt / `see` image loading.
stores: session-scoped BROWSER_ARTIFACTS prefix; project/session erasure deletes and verifies only that prefix.
tests: `browser-session-state.test.ts` pins URL-encoded exact artifact path; Browser worker `index.test.ts` verifies exact-prefix deletion and empty recheck; Agent code-runner returns image data only on explicit `see`.
cost classes used: T0 local Vitest
metrics: Browser state + route suites 12/12; Browser and Agents typechecks pass.
defects: none opened in this slice.
rulings: keep screenshot paths separate from workspace files and inject image bytes only on `see` — cost if wrong: callers need a separate image inspection action.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: one exact prefix helper shared by screenshot writes and storage key encoding.
status: open — local path, erasure and opt-in image route verified; screenshot bytes/provider behavior not tested live.
