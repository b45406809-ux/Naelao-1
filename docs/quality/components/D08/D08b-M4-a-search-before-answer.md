id: D08b.M4.a/b        catalog: C0648      owner-domain: D08b Researcher behavior
contract: Researchers search and fetch a page for changeable facts, and cite source URLs present in their tool trace.
callers: `worker-roster.ts` researcher profile → `web-search.search` / `fetch_page` → specialist final answer.
stores: provider result/tool trace during the run; no persistent research cache is added here.
tests: `workers/eval/src/trace-checks.test.ts` adds the host-side `cited_urls_fetched` eval check (commit `277731ee7`): every http(s) URL cited in the final answer must appear in a fetch-tool call of the trace (fetch_page, web.fetch, web-search.fetch, browser navigate, or a Bash `fetch-md`/`curl`), URLs compared after normalizing trailing slashes and punctuation; `min_cited` enforces at least one citation. `worker-roster.test.ts` verifies researcher tools are callable and the brief requires search for every changeable fact, one source-page read and source URLs; `web-search.test.ts` preserves source URLs and warnings in tool results.
cost classes used: T0 local Vitest
metrics: eval trace-checks 15/15 (3 new: fetched citations pass, an untraced citation fails, `min_cited` fails a citation-free answer); researcher roster + callability suite 5/5; Agents typecheck passes.
defects: none opened in this slice.
rulings: keep the search-before-answer requirement in the selected researcher's brief and require citations to returned source URLs — cost if wrong: a model may fail to obey and needs measured repair or host-side citation validation.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: expose read/search tool path in the role-matched brief rather than duplicating a generic prompt block.
status: open — local guidance/callability and the citation trace check verified (T0); T3 citation trace outcomes unmeasured.
blocked: T3 30 time-sensitive cases require approved OpenRouter route, shared campaign reservation and checked run-date answer keys.
resume condition: run the 30 approved question cases through an eval suite using `cited_urls_fetched` (min_cited 1), confirm >=28 include search/fetch and one traced URL, and confirm zero untraced citations.
