# Component Record: D15.M7 Portal domains

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M7, lines 5848-5851). Leaves: M7.1 host → space resolution (5849), M7.2 proxy (5850-5851).

```yaml
id: D15.M7
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M7.1 host resolves to space; unknown or spoofed host → null; uppercase host normalized (spec 5849)
  - D15.M7.2 all paths proxied; x-naelao-* and API-domain cookies stripped; redirect manual (spec 5850-5851)
callers:
  - workers/portal-router/src/index.ts (spec 5849)
stores:
  - none named in spec for M7
tests: []
cost-classes: [T0, T2]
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
  - M7.1: T0 `evil.naelao.app.attacker.com` → null; uppercase host normalized (spec 5849). Not run.
  - M7.2: T0 `/about` proxied; client `x-naelao-user-id` removed (spec 5851). Not run.
- Extreme scenarios and expected outcomes: none named beyond the above.
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (spec-reported, not re-verified here): `app.get("/")` matches only the root, so `/about` on a custom domain returns 404 unless routed via `/proxy` (spec 5743, "verify T2"). `proxyToPortal` forwards every client header and uses `redirect:"follow"` (spec 5743). Contract M7.2 requires `redirect:"manual"` (spec 5850).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Spoofed-host resolutions | not measured | 0 | — | T0 (spec 5849) |
| Forwarded x-naelao-* headers | not measured | 0 | — | T0 (spec 5851) |

## Defects and rulings

- Open defects: spec-reported `/about` 404 on custom domains (spec 5743, verify T2); spec-reported header forwarding (spec 5743).
- Rulings, rationale, and cost if wrong: none recorded.
- Resume conditions for blockers: none named in spec for M7.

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
