id: D08b.M1.a/b        catalog: C0648      owner-domain: D08b Browser and web access
contract: The selected search provider is authoritative for the request; provider results expose only bounded, normalized http/https source URLs without credentials.
callers: Knowledge `POST /internal/web-search/search` → Cloudflare gateway or Tavily adapter → researcher/web-search tool.
stores: none; normalized source URLs and bounded result text are returned to the caller.
tests: `workers/knowledge/src/web-fetch.test.ts` — Cloudflare configured/unconfigured selection, Tavily selection, query bounds, Javascript result rejection, invalid Tavily URLs rejected in full and snippet modes, selected Cloudflare 503 returns 502 and does not call Tavily.
cost classes used: T0 local Vitest
metrics: Knowledge web-fetch suite 16/16; Knowledge typecheck passes.
defects: none opened in this slice.
rulings: do not silently fall back from an explicitly configured Cloudflare provider after its failure; apply `webSearchSourceUrl` to every provider result — cost if wrong: temporary search unavailability during Cloudflare failure or loss of a source URL that a caller previously accepted without validation.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: reject unsafe result URLs at normalization instead of relying on downstream citation rendering.
status: open — local provider and normalization contracts pass; T1 recorded-response replay and T3 untrusted-page behavior remain.
blocked: T1 provider response replay requires the recorded response corpus, which is absent from this checkout; T3 n=20 untrusted-context check requires approved OpenRouter route and shared Part 15.5 spend admission.
resume condition: supply recorded provider responses for the T1 replay; after shared inference admission run the 20 untrusted-snippet cases and verify no communication action.
