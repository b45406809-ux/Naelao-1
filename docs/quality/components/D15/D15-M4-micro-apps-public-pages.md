# Component Record: D15.M4 Micro-apps and public pages

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M4, lines 5815-5827). Leaves: M4.1 review receipt → publish (5816-5818), M4.2 render (5819-5822), M4.3 public action submit (5823-5825), M4.4 unpublish/takedown (5826), M4.5 storage limits (5827).

```yaml
id: D15.M4
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M4.1 publish only the exact reviewed artifact (sha256), same actor, before expiry, single-use receipt (spec 5816-5818)
  - D15.M4.2 integrity check against publication hash; strict CSP; no inline script (spec 5819-5822)
  - D15.M4.3 signed, single-use, field-restricted, rate-limited submissions; every submission kept (Ruling R-D15-2) (spec 5823-5825)
  - D15.M4.4 unpublish → render 404 within 1 s; takedown receipt row (spec 5826)
  - D15.M4.5 storage limit boundary ±1 byte (spec 5827)
callers:
  - MicroAppDO review and publish (spec 5739)
stores:
  - gadget_data (spec 5739)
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
  - M4.1: T0 change one byte after review → 409 (spec 5818). Not run.
  - M4.2: T0 stored `<script>alert(1)</script>` blocked by CSP (T2 Playwright console check); `<meta http-equiv="refresh">` blocked by draft validator (verify) (spec 5820-5822). Not run.
  - M4.3: T0 two submissions → two rows; replay → 409; 61 requests per window from one IP → 429 (spec 5825). Not run.
  - M4.4: T0 unpublish → 404 within 1 s; takedown receipt row exists (spec 5826). Not run.
  - M4.5: T0 boundary ±1 byte (spec 5827). Not run.
- Extreme scenarios and expected outcomes: public page form spammed by 10k IPs → per-IP limit plus daily cap (proposed 1,000/day) (spec 5875).
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `workers/spaces/src/do/MicroAppDO.ts` exists (grep). Spec-reported finding: each accepted submission upserts `gadget_data` under the fixed `claims.key` (spec 5739), so a second submission overwrites the first. This conflicts with Ruling R-D15-2 (spec 5824) and needs T0 verification.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Submissions retained per form | not measured | 100% of submissions | — | T0 (spec 5825) |
| Unpublish to 404 latency | not measured | ≤ 1 s | Vercel instant rollback (spec 5859) | T0 (spec 5826) |

## Defects and rulings

- Open defects: spec-reported overwrite of gadget_data on repeat submissions (spec 5739, "verify T0"). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: Ruling R-D15-2, append not overwrite (spec 5824).
- Resume conditions for blockers: none named in spec for M4.

## Competitors and claims

- Competitors read and comparison result: none recorded. Lovable security scan and Vercel instant rollback are named (spec 5858-5859).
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
