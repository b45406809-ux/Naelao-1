id: D08b.M3.c          catalog: C0648      owner-domain: D08b Browser and web access
contract: Every intercepted navigation/resource/frame is checked against the immutable authorized-origin set, HTTP(S)/credential rules, the 400-request first-party ceiling (D08b.M3 lever), and DNS-backed SSRF validation before it continues; denials fail the operation. Known tracker hosts (`BROWSER_TRACKER_HOSTS`) are aborted without counting and without failing the observation (D08b.8 item 6). The denial result is read after the page's network settles (≤3 s).
callers: BrowserSessionDO request interception → Agent SDK `browserSubrequestAllowed` → `checkSsrf`.
stores: none.
tests: `packages/agent-sdk/src/browser-runtime.test.ts` covers permitted origin, disallowed origin, credentials, protocol, the 400/401 boundary and tracker-host suffix matching; `workers/browser/fixture/fixture-site.t1.test.ts` (T1, real local Chromium driving the real DO) loads `tests/fixtures/web/assets-200.html` (200 first-party images + 3 trackers) and refuses `third-party.html` (unapproved non-tracker asset) on every run; BrowserSessionDO route/DO tests pass. Fetch and navigation tests cover repeated SSRF checks for redirects.
cost classes used: T0 local Vitest; T1 local fixture site with local Chromium
metrics: 200-asset fixture page loads (was browser_network_policy_denied, D-061); third-party refusal deterministic over 3 consecutive runs (was timing-dependent, D-063); security SSRF suite 127/127 after the change; SDK browser runtime tests 2/2; Browser Session DO tests 6/6; Agent SDK and Browser worker typechecks pass.
defects: D-061 (fixed aea974f93), D-063 (fixed aea974f93).
rulings: cap is 400 per the D08b.M3 lever text, not item 6's unspecified "raise" — cost if wrong: a page with 400+ first-party assets still fails; one constant. Tracker list is a fixed suffix list in the SDK, not a downloaded blocklist — cost if wrong: unlisted trackers still count and still fail the observation, as before. Earlier ruling: reject over-limit and unauthorized origin requests before DNS checks and network continuation — cost if wrong: pages with many authorized assets stop at 128 requests.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: one shared deterministic gate before the existing SSRF resolver; no silent third-party asset allowlist expansion.
status: open — local origin/count/tracker policy verified with T1 fixtures; Cloudflare Browser Rendering on staging not run (T2 false-denial sample on top-100 sites remains, needs the approved staging browser binding).
