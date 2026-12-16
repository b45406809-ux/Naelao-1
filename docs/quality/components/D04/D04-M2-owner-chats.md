# Component Record: D04.M2 Owner chats

Spec source: `docs/specs/naelao-master-spec.md` §D04 (D04.M2, lines 1281-1291). Leaves: M2.1 (1282-1283), M2.2 (1284-1287), M2.3 (1288-1289), M2.4 (1290-1291).

```yaml
id: D04.M2
catalog: []
owner-domain: D04 Chats, groups and collaboration
contract:
  - D04.M2.1 create/list/rename/archive/delete with cursor pagination, no silent LIMIT 200 (spec 1282-1283)
  - D04.M2.2 newest-first transcript, load-older by cursor, jump-to-date, search hits open in context (spec 1284-1287)
  - D04.M2.3 edit/regenerate/stop; stop cancels billing hold (spec 1288-1289)
  - D04.M2.4 resume after disconnect without duplicate bubbles (spec 1290-1291)
callers: []
stores:
  - SpaceDO threads and messages (spec 1251)
tests: []
cost-classes: [T0, T1, T2]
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
  - M2.1: T2 J3.1 on 4 viewports; T0 1,000 chats per bot paginated (spec 1282-1283). Not run.
  - M2.2: T1 100k-message chat opens ≤ 1 s, cursor pages of 100 ≤ 300 ms each; T2 virtualized list keeps DOM nodes ≤ 400 (spec 1285-1287). Not run.
  - M2.3: T2 J3.1 edit replaces exchange; stop cancels billing hold (spec 1289). Not run.
  - M2.4: T2 J3.2 `setOffline` 10 s mid-stream → no duplicate bubble, final text equals server transcript (spec 1291). Not run.
- Extreme scenarios and expected outcomes: year-old chat with 100k messages and 3 GB attachments (spec 1372-1373); offline reload and reconnect (spec 1290-1291).
- User-visible staging acceptance (if applicable): J3.1 and J3.2 journeys named in spec (1282, 1289, 1291). Not run.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (not test evidence): spec D04.1 (spec 1257) reports `getMessages` `limit=200` with no older paging and SSE only for own runs. This record did not re-verify those lines.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Open p95 (100k messages) | not measured | 1 s | LibreChat local (spec 1405, T4) | T1+T4 fixture |
| Page p95 | not measured | 300 ms | LibreChat local | T1 cursor pages |
| Search p95 | not measured | 500 ms | LibreChat local | T1 search fixture |
| DOM nodes in virtualized list | not measured | ≤ 400 | — | T2 |

## Defects and rulings

- Open defects: none filed in this record. Spec-noted: 1,000-chat list cut by `LIMIT 200` (spec 1283).
- Rulings, rationale, and cost if wrong: none recorded for M2.
- Resume conditions for blockers: none named in spec for M2.

## Competitors and claims

- Competitors read (`repo@commit` or URL) and comparison result: none recorded. Spec D04.6 names LibreChat as the local baseline (spec 1405).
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
