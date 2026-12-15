# D10 M6.3 synthetic shadow replay

**Evidence class:** local SQLite fixture; no live billing rows or D1 data were read.

The deterministic replay used 1,550 usage rows across three tenants and four Spaces, plus two active reservations. It mixed plan-quota LLM charges with top-up charges, which must not consume plan windows.

| Tenant / Space | Plan charges | Top-up charges | Held ceiling | Requested | 5h/day/week result |
|---|---:|---:|---:|---:|---|
| org-a / space-a | 900,000 µUSD | 400,000 µUSD | 50,000 µUSD | 100,000 µUSD | Would refuse all three windows |
| org-b / space-b | 200,000 µUSD | 0 µUSD | 100,000 µUSD | 100,000 µUSD | Allowed in all three windows |
| org-c / space-c | 0 µUSD in this Space | 0 µUSD | 0 µUSD | 100,000 µUSD | Allowed in all three windows |

`org-c` also had 1,000,000 µUSD of plan usage in a different Space, which did not affect `space-c`. Each decision was persisted in `billing_shadow_decisions`; shadow refusal did not change admission. The replay test is `workers/billing/src/credit-window-shadow-replay.test.ts`.

This replay verifies synthetic calculation and persistence only. It does not establish the live D1 query latency or validate real production distributions.
