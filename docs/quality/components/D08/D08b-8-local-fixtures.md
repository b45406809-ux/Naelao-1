# D08b.8 — Local browser fixture site and ordered fixture work

```yaml
id: D08b.8
catalog: [workers/browser/src/BrowserSessionDO.ts, workers/agents/src/script-engine/prebuilt/browser-use.ts, workers/eval/src/trace-checks.ts]
owner-domain: D08b Browser and web access
contract:
  - Use a deterministic local-only site with no external requests or model calls.
  - Pin ordinary button form submission and search submission with Enter through the existing browser path.
  - Keep page output labeled untrusted.
  - Record the 200-asset behavior at the unchanged per-operation request ceiling; do not relax request or SSRF policy to make the fixture pass.
  - Paginated observations retain revision-bound handles and preserve Unicode boundaries.
  - Citation URLs must be among successful fetched-page receipts.
callers: [BrowserSessionDO navigation/action, prebuilt browser use, offline trace evaluator]
stores: [browser session journal, fetched-page trace receipts]
tests:
  - workers/browser/src/d08b-local-fixture.test.ts
  - workers/browser/src/browser-observation-bounds.test.ts
  - workers/agents/src/script-engine/prebuilt/browser-use.test.ts
  - workers/eval/src/trace-checks.test.ts
cost-classes: [T0, T1 synthetic/local fixtures]
metrics:
  - Browser fixture and observation tests: 12/12 local
  - Agent browser pagination contract: 1/1 local
  - citation trace checks: 6/6 local
  - 200-asset site: fails closed after document plus 127 same-origin asset requests at the existing 128-request limit
defects: [D-056]
rulings:
  - Preserve the 128-request operation ceiling and existing origin validation; item 6's cap change is blocked until a bounded owner-approved policy is available.
competitors-read: []
claims: []
optimizations-tried: []
status: open
```

## Contract and acceptance

- The local fixture server is loopback-only and the BrowserSessionDO adapter denies non-fixture origins. The tests exercise the existing session navigation and action path.
- Ordinary form click and Enter submit through recorded browser actions; the marker fixture remains untrusted page data.
- The 200 first-party asset page returns `browser_network_policy_denied` at the existing 128 total-request cap after 127 asset requests plus the document. This is recorded as open S2 D-056, not a policy pass for the 200-asset capability.
- Pagination returns bounded, revision-scoped pages and Unicode-safe chunks. The offline citation trace check rejects URLs not present in successful `fetch_page` receipts.
- Local synthetic coverage is not recorded provider replay, authenticated staging, browser-provider acceptance or model-judged T3/T4 evidence.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| local synthetic | Node 22.24.0 / pnpm 9.12.0, Browser Vitest | 2 files / 12 tests passed | 2026-12-13 |
| local synthetic | Agents browser-use Vitest | 1 file / 1 test passed | 2026-12-13 |
| local synthetic | Eval trace-checks Vitest | 1 file / 6 tests passed | 2026-12-13 |
| local | Browser, Agents and Eval TypeScript checks; dependencies built in workspace order | passed | 2026-12-13 |

## Defects and rulings

- Open S2 D-056 records that 200 benign assets cannot complete within the current 128 request total. Resolve only after item 6 has an owner-approved bounded request/tracker policy and its SSRF/request-bound tests; no cap change is made here.
- Items 4, 5 and 7 have deterministic local evidence. Item 6 remains blocked on policy authorization and bounded safety proof. Browser provider, staging, recorded T1 and T3/T4 corpus gates remain open.

## Closure

- Zero open S0/S1 defects: not assessed for the full D08b leaf.
- S2/S3 disposition: D-056 remains open.
- Contract clauses pinned by tests: local fixtures listed above.
- Extreme scenarios run: benign 200-asset request sequence is bounded and denied at the unchanged ceiling; no adversarial payload run.
- Metrics target met or plateau recorded: no.
- Competitor comparison recorded: no.
- Staging-live evidence for user-visible behavior: no.
- Closed date: open.
