id: D08b.M3.d          catalog: C0648      owner-domain: D08b Browser and web access
contract: Browser observations carry one 4,000-code-point page of untrusted page text (`textPage {page, pages}`, `page=n` up to 50 pages, out-of-range → `browser_text_page_invalid`; D08b.7 item 2 ruling replaces the old 1,200 cap), revision-scoped actionable handles, and a maximum 30-second expiry bounded by scope expiry.
callers: BrowserSessionDO `operate` → AX tree collection → BrowserObservation → scoped action validation.
stores: revision-keyed element references in BrowserSessionDO storage.
tests: Agent SDK `browserTextPage` test (code-point paging, invalid pages); Agents `execution-ladder.test.ts` forwards `page` and returns `text_page`/`text_pages`; T1 fixtures `form.html` (labelled textbox, combobox, button all listed) and `article.html` (3 pages, page 3 holds the end marker, page 4 refused) in `workers/browser/fixture/fixture-site.t1.test.ts`; `browser-observation-bounds.test.ts` covers 1,200 code-point text cap without surrogate corruption and bounded accessibility/frame traversal; Agent SDK `browser-runtime.test.ts` verifies stale revision and expired observation refusal; BrowserSessionDO writes handles under the current revision key and marks observations untrusted.
cost classes used: T0 local Vitest; T1 local fixture site with local Chromium
metrics: Browser observation + DO suites 10/10; SDK browser runtime suite 3/3; Browser typecheck and Agent SDK build pass.
defects: none opened in this slice.
rulings: pages are cut by code point at 4,000 and at most 50 pages (200k code points) are addressable — cost if wrong: very long pages are truncated after page 50. Bound by Unicode code points rather than UTF-16 units — cost if wrong: the output can contain slightly more UTF-8 bytes for CJK or emoji, still bounded at 1,200 user-perceived characters.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: visit at most 16 frames/64 nodesets and 8,192 AX nodes while producing at most 80 actionable elements.
status: open — local limits, paging, stale revision and T1 form fixture verified (a13e3ee9d); real provider observation on staging remains (needs the approved staging browser binding).
