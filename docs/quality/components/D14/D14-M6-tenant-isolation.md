# Component Record: D14.M6 Tenant isolation

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M6, lines 5592-5602). Leaves: M6.1 static tenant-predicate check (5594-5597), M6.2 cross-tenant probe suite (5598-5600), M6.3 DO naming (5601-5602).

```yaml
id: D14.M6
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M6.1 every D1 statement touching a tenant table binds tenant_id or joins through a row that does (spec 5594-5597)
  - D14.M6.2 for every route in docs/quality/inventory/routes.json (999 rows), tenant A with B's ids → 403/404, no B data (spec 5598-5600)
  - D14.M6.3 every DO name contains the tenant or derives from a verified id that does (spec 5601-5602)
callers: []
stores:
  - D1 tenant tables (spec 5594)
  - Durable Object names via idFromName (spec 5602)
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
  - M6.1: T0 parse every `.prepare("…")` in `workers/**` and flag statements without tenant predicate not on a justified allowlist. Metric: 0 unjustified (spec 5596-5597). Static check is "missing" per spec (5595).
  - M6.2: T2 with two seeded tenants, 999 routes; metrics 999/999 covered, 0 leaks (spec 5599-5600).
  - M6.3: T0 static list of every `idFromName(` and its template (spec 5602).
- Extreme scenarios and expected outcomes: cross-tenant ID guessing on every route → 404 with no timing difference > 20 ms (proposed) (spec 5651).
- User-visible staging acceptance (if applicable): SEC-TENANT on staging (spec 5672).

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `docs/quality/inventory/routes.json` is named by the spec. It was not opened by this record. Spec says the tenant predicate check is missing (spec 5595).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Unjustified tenant-less D1 statements | not measured | 0 | — | T0 static check (spec 5597) |
| Cross-tenant route leaks | not measured | 0 (999/999 covered) | — | T2 staging (spec 5600) |

## Defects and rulings

- Open defects: none filed in this record.
- Rulings, rationale, and cost if wrong: none recorded.
- Resume conditions for blockers: none named in spec for M6.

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
