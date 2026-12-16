# Component Record: D15.M1 Canonical workspace (WorkspaceCoordinatorDO)

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M1, lines 5747-5792). Leaves: M1.1 session (5748-5752), M1.2 stage (5753-5755), M1.3 checkpoint (5756-5770), M1.4 merge (5771-5774), M1.5 read/history (5775-5777), M1.6 restore (5778-5779), M1.7 GC (5780-5783), M1.8 erasure (5784-5787), M1.9 migration barrier (5788-5789), M1.10 live single writer handoff (5790-5792).

```yaml
id: D15.M1
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M1.1 session binds actor, runtime, branch, mode, fence, allocation generation; stale fence never writes (spec 5748-5752)
  - D15.M1.2 stage bytes checked by hash; limits 100 changes, 64 MB per bot workspace (spec 5753-5755, 5733)
  - D15.M1.3 checkpoint atomic and idempotent on (branch, idempotencyKey) with change-set hash (spec 5756-5770)
  - D15.M1.4 three-way merge, bounded-lcs-lines-v1 for text, conflict for binary (spec 5771-5774)
  - D15.M1.5 reads from immutable manifest; history_truncated explicit past retention (spec 5775-5777)
  - D15.M1.6 restore is a new forward revision (spec 5778-5779)
  - D15.M1.7 GC never deletes referenced objects (spec 5780-5783)
  - D15.M1.8 erasure: tombstone, queued deletions, 410 after erased (spec 5784-5787)
  - D15.M1.9 migration dual-read: 0 content_mismatch (spec 5788-5789)
  - D15.M1.10 live single writer handoff only with verified evidence; default off (spec 5790-5792)
callers:
  - checked publication = /v1/checkpoint (spec 5733)
stores:
  - R2 content objects, upload-intent records, DO head and manifest (spec 5756-5762)
tests: []
cost-classes: [T0, T1, T2]
metrics: []
defects: []
rulings: []
competitors-read: []
claims: []
optimizations-tried: []
status: partial
```

## Contract and acceptance

- Contract clauses and their test/evidence references: see leaves above. Per leaf tests quoted from spec:
  - M1.1: T0 two sessions one branch, both stage, only base-revision winner publishes; T0 expired lease → `writer_lease_expired`; adversarial other bot's DO sessionId → 404 (spec 5750-5752).
  - M1.2: T0 101 changes → `invalid_stage`; > 64 MB → 413; duplicate path → invalid (spec 5754-5755).
  - M1.3: T0-1 3rd of 5 files over 20 MB → no R2 objects or intent left; T0-2 replay key with different body → 409 `idempotency_conflict`; T0-3 crash between R2 put and transaction → head unchanged; T1 2 writers × 1,000 interleavings no lost update (spec 5765-5768).
  - M1.4: T0 property merge(base, a, base) == a; CRLF, BOM, 1 MB line, emoji splits; T1 500 real merge pairs (spec 5773-5774).
  - M1.5: T0 revision older than retention → `history_truncated` (spec 5776-5777).
  - M1.6: T0 and T2 UI restore of 3-day-old revision (spec 5779).
  - M1.7: T0 chaos GC with 50 checkpoints → no dangling manifest entry (spec 5782-5783).
  - M1.8: T0 checkpoint racing erase; T2 erased bot R2 prefix empty within 24 h (target, proposed) (spec 5786-5787).
  - M1.9: T1 dual-read drift on 1,000 synthetic projects → 0 `content_mismatch` (spec 5789).
  - M1.10: T0 flush receipt older than 30 s → `handoff_flush_unverified` (spec 5792).
- Extreme scenarios and expected outcomes: 10,000 files / 64 MB, owner asks 65 MB (spec 5868); two writers same file (spec 5869); DO evicted mid-checkpoint (spec 5870); R2 slow 5 s per put (spec 5871); erase during GC (spec 5873).
- User-visible staging acceptance (if applicable): M1.8 R2 listing empty within 24 h (spec 5787); M1.6 T2 UI restore (spec 5779).

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `workers/agents/src/workspace/WorkspaceCoordinatorDO.ts` is present (grep). Spec reports 3,475 lines and the listed routes (spec 5733). `LiveRuntimeControlDO.ts` and `live-capability-verifier.ts` exist per spec (spec 5735). Not re-verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Checkpoint p95, 10 files × 100 KB, staging | not measured | ≤ 400 ms (proposed) | — | staging (spec 5769) |
| Orphan bytes after chaos suite | not measured | 0 | — | T0 chaos (spec 5769) |
| Dangling refs after GC | not measured | 0 | — | T0 chaos (spec 5783) |
| Restore of last revisions | not measured | ≤ 5 s for last 50 (proposed) | Replit checkpoints (spec 5857) | staging |

## Defects and rulings

- Open defects: spec-reported orphan objects on early-return paths in checkpoint (spec 5759-5762, "verify T0"); stale intents may pin objects against GC (spec 5762); whole change set in DO memory, isolate limit risk (spec 5763-5764). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: default stays `checked_handoff`; `live_single_writer` needs `LIVE_WORKSPACE_ENABLED=true` and verifier evidence (spec 5735, 5792). CLAUDE.md rule is cited in spec 5792.
- Resume conditions for blockers: none named in spec for M1. Live mode requires runtime evidence per repo rules.

## Competitors and claims

- Competitors read and comparison result: none recorded. Replit Agent checkpoints are the named reference (spec 5857).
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
