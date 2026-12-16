# Component Record: D04.M1 Chat kind model

Spec source: `docs/specs/naelao-master-spec.md` §D04 (D04.M1, lines 1262-1279). Leaves: D04.M1.1 (1263-1269), D04.M1.2 (1270-1272), D04.M1.3 (1273-1279).

```yaml
id: D04.M1
catalog: []
owner-domain: D04 Chats, groups and collaboration
contract:
  - D04.M1.1 chat_kind enum owner|group|customer on threads, legacy mapping (spec 1263-1269)
  - D04.M1.2 fail-closed createThread default to owner (spec 1270-1272)
  - D04.M1.3 visibility rule per chat kind (spec 1273-1279)
callers: []
stores:
  - SpaceDO threads (thread_tier, thread_kind, created_by) per spec D04.1 (spec 1251)
tests: []
cost-classes: [T0, T1]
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
  - M1.1 `chat_kind` column and migration mapping: no `chat_kind` column found in the repo (grep: spec only). Tests (1) T0 migration over 12 legacy shapes, (2) T1 5,000-thread DO, zero tier_2 with 2+ human authors become owner chats. Not run.
  - M1.2 fail-closed default: tests (1) T0 POST thread without tier from API key / assistant / workflow → owner, invisible to admin. Not run.
  - M1.3 visibility: tests (1) T0 generated probe over `routes.json` × 3 kinds × 7 personas, 0 mismatches; (2) T0 FTS/`conversation.search` cannot return owner-chat text from another thread. Not run.
- Extreme scenarios and expected outcomes:
  - Misclassifying a shared tier-2 thread as owner hides it from users who used it; the reverse exposes it (spec 1267-1268).
- User-visible staging acceptance (if applicable): none named in spec for M1.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (not test evidence):
- `apps/shell/src/lib/chat-kinds.ts` defines `ChatKind = owner | group | customer` and a tier-derived `chatKind()` function. This differs from spec D04.1 (spec 1252, which says `private|group`). The mapping is client-side from `thread_tier`, not the M1.1 stored column.
- `apps/shell/src/lib/chat-kinds.test.ts` exists (spec 1252 cites it).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Legacy-mapping table coverage | not measured | 12 of 12 shapes | — | T0 table test (spec 1268) |
| Tier-2 threads with ≥2 human authors misclassified as owner | not measured | 0 | — | T1 on 5,000-thread DO (spec 1269) |
| Visibility probe mismatches | not measured | 0 | — | T0 generated probe (spec 1278) |

## Defects and rulings

- Open defects: none filed in this record. Spec-noted risk: `createThread` default tier is `tier_2_task` (spec 1251), which the M1.2 fail-closed rule would change.
- Rulings, rationale, and cost if wrong: Ruling R1 (spec 1637) sets the default for omitted kind to owner (private). Cost if wrong: shared threads hidden from non-creators (spec 1637 cites).
- Resume conditions for blockers: none named in spec for M1.

## Competitors and claims

- Competitors read (`repo@commit` or URL) and comparison result: none recorded by this record. Spec D04.3 (lines 1360-1369) lists Grok Team Bots, Slack Connect, LobeHub, Open WebUI, LibreChat, ChatGPT projects, Chatwoot, Discord; not read here.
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
