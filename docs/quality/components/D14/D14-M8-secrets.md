# Component Record: D14.M8 Secrets

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M8, lines 5612-5620). Leaves: M8.1 vault proxy (5613-5615), M8.2 log scrubbing (5616-5617), M8.3 CI secrets (5618-5620).

```yaml
id: D14.M8
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M8.1 secrets injected at the egress edge; never in model context or logs (spec 5613-5615)
  - D14.M8.2 log scrubbing via scrubPii over keys and tokens (spec 5616-5617)
  - D14.M8.3 a worker holds the narrowest token; no deploy-scope token in a worker secret (spec 5618-5620)
callers:
  - script-engine/vault-proxy.ts (spec 5613)
stores:
  - credential vault (spec 5614)
tests: []
cost-classes: [T0, T1]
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
  - M8.1: T0 canary secret in no trace, ledger, log or compaction; T1 grep 10k replayed run ledgers for canaries (spec 5614-5615). Not run.
  - M8.2: T0 corpus of keys and tokens (spec 5617). Not run.
  - M8.3: T0 workflow lint: no deploy-scope token put into a worker secret (spec 5619-5620). Not run.
- Extreme scenarios and expected outcomes: none named.
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `vault-proxy` is referenced in the repo (grep). `scrubPii` is defined in `packages/logger/src/index.ts` with a test at `packages/logger/src/index.test.ts` (grep). Spec says `deploy.yml` copies the account-wide `CF_API_TOKEN` into the `naelao-workflows-staging` worker (spec 5618); not re-read here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Canary hits in traces, ledgers, logs | not measured | 0 | — | T0 + T1 grep of 10k ledgers (spec 5615) |
| Deploy-scope tokens in worker secrets | not measured | 0 | — | T0 workflow lint (spec 5620) |

## Defects and rulings

- Open defects: spec-reported CI finding on account-wide token (spec 5618). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: none recorded.
- Resume conditions for blockers: Blocked: D14-18 remove the account-wide CF token from the workflows staging worker, which needs a scoped token and is an owner action (spec 5713). Resume when the owner supplies a scoped token.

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
