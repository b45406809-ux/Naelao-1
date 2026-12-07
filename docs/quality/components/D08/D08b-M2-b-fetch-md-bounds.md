id: D08b.M2.b          catalog: C0648      owner-domain: D08b Browser and web access
contract: `fetch-md` responses are bounded and report truncation honestly; HTML source must be converted before it is labeled Markdown.
callers: Knowledge `/internal/web-search/fetch` → bounded JSON validation → virtual `fetch-md` output.
stores: none.
tests: Knowledge fetch tests cap streamed text and expose `truncated`; `code-exec-fetch.test.ts` rejects oversized service responses/content and validates the payload; `virtual-cli.test.ts` confirms truncated output is explicitly annotated and HTML source is explicitly called unconverted.
cost classes used: T0 local Vitest
metrics: Agents virtual CLI + fetch response suites 28/28; Agents typecheck passes.
defects: none opened in this slice.
rulings: preserve the current honest `source` label whenever a page provider does not return Markdown; do not pass raw HTML off as Markdown — cost if wrong: the researcher has more cleanup and fewer pages are immediately readable.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: retain the stricter 100 KiB Knowledge cap and surface the truncation flag to the model.
status: open — bounds/truncation verified; HTML-to-Markdown conversion is still missing and remains the next implementation action.
