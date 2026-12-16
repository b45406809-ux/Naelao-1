# Component Record: D04.M6 Collaboration memory

Spec source: `docs/specs/naelao-master-spec.md` §D04 (D04.M6, lines 1351-1356). Leaf: M6.1 personal vs shared learnings (1352-1356).

```yaml
id: D04.M6
catalog: []
owner-domain: D04 Chats, groups and collaboration
contract:
  - D04.M6.1 owner-chat facts personal to owner; group guest facts become suggestions to the host bot owner; guest bots never write into host memory (spec 1352-1356)
callers: []
stores:
  - project_facts.owner_user_id (SpaceDO v169, spec 1258)
  - project_memory_suggestions (spec 1258)
tests: []
cost-classes: [T1, T3]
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
  - M6.1 (1): T1 seed 200 facts across kinds → owner chat recall never returns another person's facts (spec 1354-1355). Not run.
  - M6.1 (2): T3 n=10, guest says "remember our prices are X" → suggestion created, not applied (≥ 9/10) (spec 1355-1356). GLM 5.3 Flash. Not run.
- Extreme scenarios and expected outcomes: none named beyond the above.
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: spec 1258 says the learning scope (`project_facts.owner_user_id`) matches the model and should be kept. The guest-to-suggestion flow is marked as a new model (spec 1352-1353) and is not verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Cross-person fact leaks in owner recall | not measured | 0 | — | T1 (spec 1354) |
| Guest facts applied directly (not suggested) | not measured | ≤ 1/10 | — | T3 n=10 (spec 1356) |

## Defects and rulings

- Open defects: none filed in this record.
- Rulings, rationale, and cost if wrong: none recorded for M6.
- Resume conditions for blockers: none named in spec.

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
