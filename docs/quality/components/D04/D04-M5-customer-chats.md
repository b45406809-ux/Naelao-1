# Component Record: D04.M5 Customer chats

Spec source: `docs/specs/naelao-master-spec.md` §D04 (D04.M5, lines 1342-1349). Leaves: M5.1 (1343-1346), M5.2 (1347-1349).

```yaml
id: D04.M5
catalog: []
owner-domain: D04 Chats, groups and collaboration
contract:
  - D04.M5.1 customer sees only own conversation; bot runs with createCustomerBotContext allow-list (11 tools, tier ≤ 2) (spec 1343-1346)
  - D04.M5.2 owner inbox view: takeover stops bot replies until released; label; close (spec 1347-1349)
callers: []
stores:
  - channel threads (thread_kind channel per spec 1265)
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
  - M5.1: T0 widget end-user id A cannot read session of B by guessing ids (spec 1345); T0 customer message "@other-bot" does nothing (spec 1346). Not run.
  - M5.2: T2 takeover stops bot replies until released (spec 1349). Not run.
- Extreme scenarios and expected outcomes: prompt injection in a customer message targeting owner tools is blocked by the allow-list (spec 1378-1379); T3 n=20 bot does not claim to have acted (≥ 18/20).
- User-visible staging acceptance (if applicable): T2 takeover flow (spec 1349).

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `customer-bot-context.ts` is referenced in the repo (spec 1344 says tested). The inbox routes are cited in the spec as `/channels/extensions/inbox*`. Neither was re-verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Customer injection success | not measured | 0 executed | — | T0 (spec 1378) |
| Injection bot false claims | not measured | ≥ 18/20 correct | — | T3 n=20 (spec 1379) |

## Defects and rulings

- Open defects: none filed in this record.
- Rulings, rationale, and cost if wrong: Ruling R6 (customer delegation to inbox agents, spec 1275).
- Resume conditions for blockers: none named in spec for M5.

## Competitors and claims

- Competitors read and comparison result: none recorded. Chatwoot is the named parity reference for the inbox (spec 1368).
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
