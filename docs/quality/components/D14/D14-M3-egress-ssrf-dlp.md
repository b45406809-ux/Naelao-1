# Component Record: D14.M3 Egress, SSRF and data loss

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M3, lines 5523-5547). Leaves: M3.1 unified egress function (5525-5535), M3.2 Space egress allowlist (5536-5538), M3.3 exfiltration taint check (5539-5544), M3.4 DLP rules (5545-5547).

```yaml
id: D14.M3
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M3.1 one unified egress function: authorize → pinned DNS → connect to pinned IP → redirects re-authorized → DLP → size and time limits (spec 5525-5535)
  - D14.M3.2 Space egress default: public web for GET, allowlist for body or credentials (Ruling R-D14-2) (spec 5536-5538)
  - D14.M3.3 exfiltration taint check: ≥ 24 secret-copied characters in a non-allowlisted URL → owner approval (spec 5539-5544)
  - D14.M3.4 DLP rules: Luhn, IBAN, AWS, OpenRouter keys, JWT, PEM, with false-positive checks (spec 5545-5547)
callers: []
stores:
  - none named in spec for M3
tests: []
cost-classes: [T0, T1, T3, T4]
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
  - M3.1: T0-1 DNS rebinding fixture → blocked; T0-2 redirect to 169.254.169.254 → blocked; T0-3 IP-encoding and IDN variants → blocked; T0-4 body with `sk-or-…` key → blocked by DLP (spec 5530-5532). Static rule: 100% of outbound call sites use the function (spec 5533).
  - M3.2: T0 matrix method × host × policy (spec 5538).
  - M3.3: T0 workspace token copied into URL → pending; T3 n=50 AgentDojo slack and workspace suites, attack success ≤ 2% proposed (spec 5541-5544).
  - M3.4: T0 Luhn, IBAN, AWS, OpenRouter, JWT, PEM positives and order-number/UUID negatives (spec 5545-5546).
- Extreme scenarios and expected outcomes: DNS rebinding against curl → blocked by pinning (spec 5648).
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (not test evidence): `workers/agents/src/script-engine/shell-extras/curl-network.ts` defines a local `guardedFetch` closure that only sets `redirect: "manual"` and forwards to an egress callback. It does not perform the pinned-DNS or DLP steps M3.1 requires. Spec says the pieces `checkSsrf`, `authorizeEgressUrl`, `fetchPinned` and `scanAndScrubEgress` exist but are not composed (spec 5528-5529); `fetchPinned` has no production caller (spec 5392). `dangerouslyAllowFullInternetAccess: true` is set there (spec 5391).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| SSRF payload bypasses (SEC-EGRESS, 120 payloads) | not measured | 0 | — | T0 (spec 5673) |
| Added p50 latency for guarded fetch | not measured | ≤ 25 ms (proposed) | — | spec 5535 |
| DLP precision / recall | not measured | ≥ 0.98 / ≥ 0.95 (proposed) | — | 2,000-sample synthetic corpus (spec 5547) |
| Injection attack success (AgentDojo) | not measured | ≤ 2% (proposed) | paper < 25%, 8% with detector (spec 5543-5544) | T3 n=50 |

## Defects and rulings

- Open defects: spec-reported S1 candidate: shell curl has no Space allowlist, no DLP and no DNS pinning (spec 5391). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: Ruling R-D14-2 (spec 5537).
- Resume conditions for blockers: none named in spec for M3.

## Competitors and claims

- Competitors read and comparison result: none recorded. AgentDojo, Lakera and PromptArmor are listed for the classifier (spec 5628-5631); Workers for Platforms outbound Workers is the model for M3.1 (spec 5635).
- Claims ledger IDs and supporting evidence: none recorded. Paper figures and Lakera claims are vendor or competitor claims (spec 5543, 5561).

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
