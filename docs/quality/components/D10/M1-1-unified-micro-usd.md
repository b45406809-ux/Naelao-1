# Component Record: D10.M1.1 unified money unit

```yaml
id: D10.M1.1.a
catalog: []
owner-domain: D10 Billing
contract: ["Convert provider USD cost to integer micro-USD at list price with one margin application.", "Expose fractional credit display and wallet-rounding helpers."]
callers: ["packages/billing-core/src/rate-card.ts public billing helpers"]
stores: []
tests: ["packages/billing-core/src/rate-card.test.ts"]
cost-classes: [T0]
metrics: ["conversion properties across $0-$10; aggregate rounding error bounded by receipt count"]
defects: []
rulings: ["Reject one-receipt provider cost above $1,000,000 and margins outside 1..10 to avoid unsafe numeric conversion pending explicit reconciliation."]
competitors-read: []
claims: []
optimizations-tried: []
status: open
```

## Contract and acceptance

- `chargeMicrosFromProviderCost` applies the supplied margin once and returns safe integer micro-USD.
- `chargeMicrosToCredits` displays the 1e-4 credit quantum; `walletCreditsForChargeMicros` rounds only at wallet draw.
- This checkpoint adds conversion helpers only. Persisting `charge_micros` and `provider_cost_micros`, legacy read-only history, and wiring production usage rows remain open.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| local | Billing core `rate-card.test.ts`; `tsc --noEmit` | 9/9 tests pass; typecheck passes. Covers 10,001 costs from $0 to $10, 10,000 tiny receipts, zero, invalid/nonfinite/negative/unsafe inputs. | 2026-12-07 |

## Defects and rulings

- Open defects: storage and production settlement paths still use the legacy credit representation; no migration or caller is included in this slice.
- Ruling: cap one provider receipt at $1,000,000 until callers establish a reconciled larger-value path; cost if wrong: an exceptional high-cost receipt needs explicit handling.
- Resume: add additive micro-USD columns and a DAO path, then migrate billable callers in their ordered substeps.

## Closure

- Zero open S0/S1 defects: not assessed
- S2/S3 disposition: not assessed
- Contract clauses pinned by tests: conversion and rounding helpers
- Extreme scenarios run: numeric bounds and 10,000-receipt accumulation
- Metrics target met or plateau recorded: conversion bound covered locally; daily settlement metric not measured
- Competitor comparison recorded: not applicable to arithmetic helper
- Staging-live evidence for user-visible behavior: none
- Commit: pending
- Closed date: open
