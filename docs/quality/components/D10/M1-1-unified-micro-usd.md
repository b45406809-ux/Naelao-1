# Component Record: D10.M1.1 unified money unit

```yaml
id: D10.M1.1.a
catalog: []
owner-domain: D10 Billing
contract: ["Convert provider USD cost to integer micro-USD at list price with one margin application.", "Expose fractional credit display and wallet-rounding helpers.", "Persist optional nonnegative integer charge/provider-cost micros on usage rows without rewriting historical credits.", "Decision provider receipts populate both micro fields and no longer write new usage_events.cost_credits; reports read legacy values only when micros are absent."]
callers: ["packages/billing-core/src/rate-card.ts public billing helpers", "workers/billing/src/usage-event-dao.ts", "workers/billing/src/decision-usage.ts", "workers/billing/src/index.ts decision settlement", "workers/billing/src/usage-summary.ts"]
stores: ["usage_events.charge_micros", "usage_events.provider_cost_micros", "decision_call_reservations.charge_micros", "decision_call_reservations.provider_cost_micros"]
tests: ["packages/billing-core/src/rate-card.test.ts", "workers/billing/src/usage-event-dao.test.ts", "workers/billing/src/decision-usage.test.ts", "workers/billing/src/decision-settlement-micros.test.ts", "workers/billing/src/usage-summary.test.ts", "infra/scripts/test_qa_lab_migration.py"]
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
| local | Decision settlement, receipt validation, usage summary, billing-core tests | 14/14 focused tests pass; Agents/Billing typechecks pass; provider cost $0.005 stores as 5,000 micros, charge as 5,750 micros, legacy usage credits stay NULL, report shows 0.575 credits; duplicate settlement returns the same micros. | 2026-12-07 |
| local | Audio admission 23/23 (with STT), STT settle route 12/12 incl. new USD-only test, billing `tsc --noEmit` clean, agents `tsc` unchanged (7 pre-existing `@agentport/sdk` errors) | Dictation STT and audio admission settle with `cost_usd`/`provider_cost_usd` only; the STT settle route accepts USD without `cost_credits` and writes `charge_micros = ceil(c × 1e6 × 1.15)` (spec T0-1). Legacy credit input still converts. | 2026-12-12 |

## Defects and rulings

- Evidence (2026-12-12): the agent's plan-metered reservation settle sends no `cost_credits` when the run is billed from an OpenRouter provider cost; billing already takes `provider_cost_usd` precedence. Local: agents typecheck at the 7 known `@agentport/sdk` baseline errors; `decision-usage-reconciliation`, `managed-service-cost-budgets` suites pass where they load (the latter needs the missing `@agentport/sdk` dependency, pre-existing).
- Evidence (2026-12-12, local): `tokenChargeMicrosAtPrice` in billing-core implements the spec T0-1 formula `ceil(c × 1e6 × margin)` with no floor; 4 tests pass and billing-core passes 38 files / 366 tests. No caller uses it yet.
- Decision needed (owner): the token-credit fallback rounds to 1 credit ($0.01) minimum (`CREDITS_PER_USD = 100`, `Math.max(1, …)` in `credits.ts`), so tiny calls are charged $0.01 where the spec formula gives micros. Wiring the spec formula changes customer charges and reservation caps; not wired until ruled.
- Evidence (2026-12-12, local): catalog-priced OpenRouter token calls now charge `ceil(c × 1e6 × margin)` via `tokenChargeMicrosAtPrice` and send `charge_micros` on the reservation settle; billing stores it as sent. Billing 18 files/177 tests; agents settle-path suites 6 files/43 tests; billing and agents typecheck clean.
- Ruling (owner decision delegated 2026-12-12): drop the one-credit ($0.01) floor for catalog-priced OpenRouter calls to follow the spec T0-1 formula — cost if wrong: tiny calls are charged less than before, which lowers revenue on them; the fixed-rate path keeps its floor until it is migrated.
- Evidence (2026-12-12, local): fixed-rate models now charge `ceil(provider micro-USD x margin)` via billing-core `tokenChargeMicros` and send `charge_micros`; the one-credit floor no longer applies to them. billing-core 40 files/372 tests; billing 18 files/177 tests; billing typecheck 0; agents typecheck at the 7 known errors.
- Open defects: LLM fallback writers that still send `cost_credits` when no provider cost exists (token-credit path, `NaelaoAgentDO`), the deferred generation settlement, infra and generic usage-event writers, and summaries still need migration; no staging migration has been applied.
- Ruling: cap one provider receipt at $1,000,000 until callers establish a reconciled larger-value path; cost if wrong: an exceptional high-cost receipt needs explicit handling.
- Done 2026-12-12: STT and audio-admission writers send USD only; STT settle accepts USD without `cost_credits`.
- Re-read 2026-12-14 (source, `NaelaoAgentDO.ts` ~12456–12488): the plan-run token settle and its `llm_tokens` usage event now always carry `charge_micros` when a price exists — `llmChargeMicros` falls back to `tokenCredits × 10,000`, leaving `cost_credits` only for a non-safe-integer credit count, which no bounded run reaches. The remaining `cost_credits` reads are of Billing's settlement *response* and the activity feed, not writers.
- Remaining: `NaelaoAgentDO` `cost_credits` fallbacks (token settle when `llmChargeMicros` is undefined, and the zero-cost job row), generic writers, and the summaries that still bucket credits. Apply additive schemas only through the approved staging workflow.

## Closure

- Zero open S0/S1 defects: not assessed
- S2/S3 disposition: not assessed
- Contract clauses pinned by tests: conversion and rounding helpers
- Extreme scenarios run: numeric bounds and 10,000-receipt accumulation
- Metrics target met or plateau recorded: conversion bound covered locally; daily settlement metric not measured
- Competitor comparison recorded: not applicable to arithmetic helper
- Staging-live evidence for user-visible behavior: none
- Commit: 8124a0dc (conversion), a99ffb94 (usage schema/DAO), next checkpoint pending
- Closed date: open
