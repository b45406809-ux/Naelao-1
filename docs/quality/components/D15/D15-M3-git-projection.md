# Component Record: D15.M3 Git projection (artifact worker)

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M3, lines 5804-5813). Leaves: M3.1 Repository DO commit/reconcile (5805-5807), M3.2 mount token (5808-5810), M3.3 artifact CRUD (5811-5813).

```yaml
id: D15.M3
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M3.1 Git projection equals canonical manifest at a revision (verifyWorkspaceProjection) (spec 5805-5807)
  - D15.M3.2 typed repo-mount token (typ "repo-mount"), 5 min, read-only, scoped to tenant/space/project, HKDF-derived key (spec 5808-5810)
  - D15.M3.3 space in path verified against token tenant (spec 5811-5813)
callers:
  - artifact worker index.ts:210-387 (spec 5812)
stores:
  - Repository DO (spec 5738)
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
  - M3.1: T0 reconcile after interrupted handoff → projection hash == manifest hash (spec 5806-5807). Not run.
  - M3.2: T0 token for project P used on `/repos/Q/tree` → 401; expired → 401 (spec 5809-5810). Not run.
  - M3.3: T0 tenant A token with tenant B spaceId → 404; multipart 100 MB → 413 (spec 5812-5813). Not run.
- Extreme scenarios and expected outcomes: none named beyond the above.
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `workers/artifact/src/RepositoryDO.ts` contains `verifyWorkspaceProjection` (grep). `workers/artifact/src/repository-token.ts` exists. Spec says the mount token has no type tag today (spec 5738), and `repo-mount` appears only in the spec (grep), so the typed contract is not implemented. Spec says `artifact/src/index.ts` has no tests (spec 5738, 5812).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Projection hash mismatches after reconcile | not measured | 0 | — | T0 (spec 5807) |
| Cross-tenant artifact access | not measured | 0 | — | T0 (spec 5812) |

## Defects and rulings

- Open defects: spec-reported untagged mount token (spec 5738); spec-reported artifact worker trusts path `spaceId`/`projectId` after tenant-only HMAC (spec 5738). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: none recorded.
- Resume conditions for blockers: none named in spec for M3.

## Competitors and claims

- Competitors read and comparison result: none recorded. isomorphic-git is the named projection reference (spec 5862).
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
