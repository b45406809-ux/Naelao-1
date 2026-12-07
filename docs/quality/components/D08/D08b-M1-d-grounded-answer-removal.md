id: D08b.M1.d          catalog: C0648      owner-domain: D08b Browser and web access
contract: No native-provider `grounded_answer` implementation or callback remains; source-grounded work uses ordinary web search/fetch results and avoids a billing bypass.
callers: researcher uses `web-search.search` / `fetch_page`; grounded answer operation is retired.
stores: none.
tests: source audit on the fetched revision finds no `grounded_answer` or `callWithNativeWebSearch` references under Agents or Knowledge workers; D06.M8.2 removed the unsupported native-provider implementation and tests its absence.
cost classes used: T0 local source audit
metrics: active unsupported grounded-answer references = 0.
defects: none opened in this slice.
rulings: remove the native provider path rather than silently reimplementing it; ordinary citations come from the existing provider response and billing path — cost if wrong: specialized synthesized-answer UI remains unavailable.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: remove dead integration instead of introducing a second inference/billing surface.
status: closed — retired by D06.M8.2 commit and verified absent at current source.
