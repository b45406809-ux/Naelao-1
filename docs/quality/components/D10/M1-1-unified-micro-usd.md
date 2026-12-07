# Component Record: D10.M1.1 unified money unit

```yaml
id: D10.M1.1.a
catalog: []
owner-domain: D10 Billing
contract: ["Convert provider USD cost to integer micro-USD at list price with one margin application.", "Expose fractional credit display and wallet-rounding helpers.", "Persist optional nonnegative integer charge/provider-cost micros on usage rows without rewriting historical credits."]
callers: ["packages/billing-core/src/rate-card.ts public billing helpers", "workers/billing/src/usage-event-dao.ts"]
stores: ["usage_events.charge_micros", "usage_events.provider_cost_micros"]
tests: ["packages/billing-core/src/rate-card.test.ts", "workers/billing/src/usage-event-dao.test.ts", "infra/scripts/test_qa_lab_migration.py"]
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
| local | Billing DAO tests; migration smoke test; release-manifest validation and tests | DAO 3/3, QA migration 4/4, release-manifest tests 5/5, release-migration tests 25/25; additive null-preserving columns verified. | 2026-12-07 |

## Defects and rulings

- Open defects: callers still do not populate the new fields; production settlement and usage reporting remain on the legacy credit representation. The staging migration has not been applied.
- Ruling: cap one provider receipt at $1,000,000 until callers establish a reconciled larger-value path; cost if wrong: an exceptional high-cost receipt needs explicit handling.
- Resume: migrate billable callers and usage reporting in their ordered substeps; apply the additive schema only through the approved staging workflow.

## Closure

- Zero open S0/S1 defects: not assessed
- S2/S3 disposition: not assessed
- Contract clauses pinned by tests: conversion and rounding helpers
- Extreme scenarios run: numeric bounds and 10,000-receipt accumulation
- Metrics target met or plateau recorded: conversion bound covered locally; daily settlement metric not measured
- Competitor comparison recorded: not applicable to arithmetic helper
- Staging-live evidence for user-visible behavior: none
- Commit: 8124a0dc (conversion); next checkpoint pending
- Closed date: open
