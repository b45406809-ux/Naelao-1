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

Found and fixed by this run:
- The bot's `mcp.list_tools` had no `search` argument, so the server's search was never used.
- Keyword search alone misses everyday wording (30% right at 504 tools in a 10-task trial). A search now also returns
  the names of the other tools, without their schemas.
