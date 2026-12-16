# Component Record: D04.M4 Billing hooks in chat (caller-pays admission)

Spec source: `docs/specs/naelao-master-spec.md` §D04 (D04.M4, lines 1332-1340). Billing is owned by D10 and surfaced here (spec 1332).

```yaml
id: D04.M4
catalog: []
owner-domain: D04 Chats, groups and collaboration (billing owned by D10)
contract:
  - D04.M4.1 caller-pays admission: price estimate before a guest run; fallback model if affordable; else reply with price and balance, no run; host pool pays first when funded (spec 1333-1339)
  - D04.M4.2 every run row has caller_user_id, bot_owner_id, group_id, payer (spec 1340)
callers: []
stores:
  - billing ledger (D10) rows per run (spec 1340)
tests: []
cost-classes: [T0, T2]
metrics: []
defects: []
rulings: []
competitors-read: []
claims: []
optimizations-tried: []
status: not started
```

## Contract and acceptance

- Contract clauses and their test/evidence references:
  - M4.1: T0 table balance {0, < fallback, between, ≥ guest} × pool {none, funded, exhausted} → expected action (spec 1337). T2 guest with 0 credits → "This costs ~X credits; your balance is Y", no ledger row (spec 1338). T0 20 simultaneous mentions with balance for 3 → exactly 3 admitted (spec 1339). Not run.
  - M4.2: attribution fields on every run row. No test named in spec. Not run.
- Extreme scenarios and expected outcomes: concurrency reservation (spec 1339).
- User-visible staging acceptance (if applicable): T2 guest reply text (spec 1338). Not run.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: spec says "Code: missing" (spec 1334). Current Ruling in `collab-like-team-bots.md` (Space plan pays everything) is superseded by decision 5 (spec 1335-1336). Not re-verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Correct admission over balance × pool table | not measured | 100% | Grok (claim only, spec 1409) | T0 + T2 |

## Defects and rulings

- Open defects: none filed in this record.
- Rulings, rationale, and cost if wrong: decision 5 (spec 172-175) supersedes the collab Ruling (spec 1335-1336).
- Resume conditions for blockers: Blocked: D10 billing ownership (spec 1332) — resume when the D10 record defines the admission contract used here. The spec does not name a resume condition.

## Competitors and claims

- Competitors read and comparison result: none recorded. Grok Team Bots is a claim-only reference (spec 1362).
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
