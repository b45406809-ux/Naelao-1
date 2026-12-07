id: D08b.M2.b          catalog: C0648      owner-domain: D08b Browser and web access
contract: `fetch-md` responses are bounded and report truncation honestly; HTML is converted to Markdown before it is labeled Markdown.
callers: Knowledge `/internal/web-search/fetch` → bounded JSON validation → virtual `fetch-md` output.
stores: none.
tests: Knowledge fetch tests cap streamed text and expose `truncated`; `html-to-markdown.test.ts` checks main/article extraction, script removal, safe absolute links, and UTF-8 output cap; endpoint test verifies converted format; `code-exec-fetch.test.ts` rejects oversized service responses/content; `virtual-cli.test.ts` confirms truncated output is explicitly annotated.
cost classes used: T0 local Vitest
metrics: Knowledge HTML converter + fetch suites 20/20; Knowledge typecheck passes. Agents virtual CLI + fetch response suites 28/28; Agents typecheck passes.
defects: none opened in this slice.
rulings: strip active/embed content, resolve only http(s) page links, and cap converter output by UTF-8 bytes — cost if wrong: some legacy link forms or content are omitted.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: retain the stricter 100 KiB input cap, select main/article where available, and surface the truncation flag to the model.
status: open — local conversion, bounds and truncation verified; real-page extraction quality remains unmeasured.
