# Component Record: D14.M5 Identity propagation and internal trust

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M5, lines 5572-5590). Leaves: M5.1 internal token (5574-5577), M5.2 key separation (5578-5580), M5.3 router header allowlist (5581-5583), M5.4 constant-time compares (5584-5585), M5.5 WebSocket gateway authentication (5586-5590).

```yaml
id: D14.M5
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M5.1 internal token HMAC covers v2|tenant|user|role|method|path|sha256(body)|ts|nonce; 60 s window; single-use nonce (spec 5574-5577)
  - D14.M5.2 per-purpose keys via HKDF(PLATFORM_SECRET, purpose label) (spec 5578-5580)
  - D14.M5.3 router strips every x-naelao-* request header, then sets only verified ones (spec 5581-5583)
  - D14.M5.4 no ===/!== against *SECRET* values (spec 5584-5585)
  - D14.M5.5 WebSocket upgrade needs router-verified identity or signed ticket; workers_dev = false (spec 5586-5590)
callers: []
stores:
  - nonce store per receiving worker (DO or KV) (spec 5575)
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
  - M5.1: T0 role header swap with same token → 403; replay → 403; skew ±59 s OK, ±61 s 403 (spec 5577).
  - M5.2: T0 repo token presented as public-action token → rejected (spec 5580).
  - M5.3: T0 30 distinct `x-naelao-*` headers → downstream sees only verified set (spec 5583).
  - M5.4: T0 lint rule (spec 5585).
  - M5.5: T0 upgrade without ticket → 401; T2 (lead only) probe staging ws-gateway with forged tenant → 401 or not routable (spec 5589-5590).
- Extreme scenarios and expected outcomes: clock skew of 5 min on one worker → internal tokens fail closed and alert fires (spec 5647).
- User-visible staging acceptance (if applicable): T2 lead-only probe (spec 5589). Not run.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (spec-reported, not re-verified here): `verifyInternalToken` at `packages/http/src/middleware.ts:70` binds tenant and time only (spec 5403, 5576). `PLATFORM_SECRET` is used in the repo across many files (grep count is high), consistent with one raw secret (spec 5579). `workers/router/src/index.ts` denylist of 7 headers (spec 5404). Ws-gateway trusts `x-naelao-tenant-id` and query params (spec 5405).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Forged-role replays accepted | not measured | 0 | — | T0 (spec 5577) |
| Non-verified x-naelao-* headers forwarded | not measured | 0 | — | T0 30-header test (spec 5583) |
| Unauthenticated ws upgrades accepted | not measured | 0 | — | T0 (spec 5588) |

## Defects and rulings

- Open defects: spec-reported S0 candidate on ws-gateway trust (spec 5405, "verify T2"); spec-reported non-constant-time compares (spec 5403, 5584). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: none recorded for M5. Ordered work D14-01, D14-02, D14-07, D14-08 (spec 5689-5702).
- Resume conditions for blockers: none named in spec for M5.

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
