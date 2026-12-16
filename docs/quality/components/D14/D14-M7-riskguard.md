# Component Record: D14.M7 RiskGuardDO (decide: finish or delete)

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M7, lines 5604-5610). Leaves: M7.1 evaluate (5605-5608), M7.2 freeze (5609-5610).

```yaml
id: D14.M7
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M7.1 equity and loss come from a connected broker ledger, not the caller; orders immutable once decided; empty limits → 422 limits_not_configured; re-evaluating a rejected id → 409 (spec 5605-5607)
  - D14.M7.2 freeze idempotent, owner-only unfreeze, honest response (ordersMarked:n) (spec 5609-5610)
callers:
  - NaelaoAgentDO.ts:10130 calls /emergency-freeze only (spec 5400)
stores:
  - RiskGuardDO risk_limits and orders (spec 5400)
tests: []
cost-classes: [T0]
metrics: []
defects: []
rulings: []
competitors-read: []
claims: []
optimizations-tried: []
status: partial
```

## Contract and acceptance

- Contract clauses and their test/evidence references:
  - M7.1: T0 empty limits → 422 `limits_not_configured` (spec 5606); T0 re-evaluate rejected id → 409 (spec 5607). Not run.
  - M7.2: T0 freeze idempotent, unfreeze owner-only, honest response (spec 5610). Not run.
- Extreme scenarios and expected outcomes: none named.
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `workers/agents/src/do/RiskGuardDO.ts` exists. Spec-reported defects (spec 5400, not re-verified here): `/orders/evaluate` trusts caller equity; `.one()` on empty `risk_limits` throws (spec says verify T0); `INSERT OR REPLACE` lets a re-evaluation approve a rejected order; freeze says `positionsLiquidated:true` without liquidating; scorer uses `legacyProvider jev/laya/clef`; no unfreeze.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Empty-limits response | not measured | 422 `limits_not_configured` | — | T0 (spec 5606) |
| Re-evaluation of rejected id | not measured | 409 | — | T0 (spec 5607) |

## Defects and rulings

- Open defects: spec-reported list in the Source observations above (spec 5400). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: Ruling R-D14-3: hide behind a flag and remove `/orders/evaluate` from the route surface until a trading template exists (spec 5607-5608). Cost if wrong: an unfinished trading path stays reachable.
- Resume conditions for blockers: none named in spec for M7. Decision finish-or-delete is open (spec 5604).

## Competitors and claims

- Competitors read and comparison result: none recorded.
- Claims ledger IDs and supporting evidence: none recorded.

## Optimization history

| Hypothesis | Measurement | Decision |
|---|---|---|
| none recorded | none recorded | none recorded |

## Closure

- Zero open S0/S1 defects: not evaluated.
- S2/S3 disposition: not evaluated.
- Contract clauses pinned by tests: none recorded.
- Extreme scenarios run: none recorded.
- Metrics target met or plateau recorded: no.
- Competitor comparison recorded: no.
- Staging-live evidence for user-visible behavior: none recorded.
- Commit: none.
- Closed date: none (open).
