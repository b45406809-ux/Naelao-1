# D11 benchmarks

## B2 tool selection at scale (2026-12-29, direct OpenRouter, DeepSeek V4.1 Flash 1214, $0.035)

`scripts/qa/tool-selection-bench.mjs`: 200 tasks against one app's tools (42 record types × 12 actions). Above 30
tools the model writes a search query for the product's own search (`workers/mcp-hub/src/tool-search.ts`), then picks.
Task wording uses everyday words, not the tool's words ("possible customer" for `lead`).

| Tools | Right tool first | Right tool among the 10 search matches |
|---|---|---|
| 20 (all shown) | 99.5% | — |
| 100 | 93.5% | 34.5% |
| 504 | 84% | 29% |

Target: 90% or more at 504. **Missed by 6 points.** Most misses are near-synonyms (payout/payment, lead/contact,
meeting/event).

### 2026-12-30: rank by meaning ($0.031): target met, 95.5% at 504 tools

The search is ranked by `baai/bge-m3` similarity (`script-engine/tool-ranking.ts`), falling back to word matching.

| Tools | Right tool first | Right tool among the 10 matches |
|---|---|---|
| 100 | 98% (was 93.5%) | 95% (was 83.5%) |
| 504 | **95.5%** (was 88%) | 93% (was 83.5%) |

Not run against a real app's tool list on staging.

### 2026-12-30: ask for synonyms in the search ($0.047): 88% at 504 tools, still under target

The search argument now asks for the action and the thing with a few synonyms each.

| Tools | Right tool first | Right tool among the 10 search matches |
|---|---|---|
| 100 | 93.5% | 83.5% (was 34.5%) |
| 504 | 88% (was 84%) | 83.5% (was 29%) |

Most of the 24 misses have the right action and a look-alike record (payout/payment, lead/contact) that the search
words did not name. On the same searches, 20 matches would hold the right tool 87.5% of the time and 30, 90%; not
taken, because every match is a full schema on the bot's context. A meaning-based ranker is the next lever.

Found and fixed by this run:
- The bot's `mcp.list_tools` had no `search` argument, so the server's search was never used.
- Keyword search alone misses everyday wording (30% right at 504 tools in a 10-task trial). A search now also returns
  the names of the other tools, without their schemas.
