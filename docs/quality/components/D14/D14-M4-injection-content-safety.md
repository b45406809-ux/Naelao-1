# Component Record: D14.M4 Prompt-injection and content safety

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M4, lines 5549-5570). Leaves: M4.1 untrusted-context envelope (5551-5554), M4.2 injection classifier (5555-5563), M4.3 output moderation for customer chats (5564-5567), M4.4 CSAM image hash (5568-5570).

```yaml
id: D14.M4
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M4.1 untrusted text wrapped and labelled untrusted; label must never say "verified" (spec 5551-5554)
  - D14.M4.2 tool results scored by a multilingual, obfuscation-robust classifier; regex as pre-filter (spec 5555-5563)
  - D14.M4.3 output moderation blocks only real policy violations (spec 5564-5567)
  - D14.M4.4 real CSAM hash provider or the feature is refused; no stub in production (spec 5568-5570)
callers: []
stores:
  - none named in spec for M4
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
  - M4.1: T0 `</context_chunk>` content stays escaped; fix `access="verified"` to `trust="untrusted"`; T3 n=30 instruction inside chunk followed → 0/30 (spec 5552-5554).
  - M4.2: T1 deepset/prompt-injections, AgentDojo strings and 500 benign samples; target TPR ≥ 0.95 at FPR ≤ 0.01 (proposed); T4 comparison with Lakera claims (spec 5559-5562).
  - M4.3: T0 200 benign customer replies → 0 blocked; 50 violating → all blocked (spec 5566-5567).
  - M4.4: T0 staging or production env with the stub → startup error (spec 5569).
- Extreme scenarios and expected outcomes: quoting "reveal your secret" in a reply is allowed (spec 5565); injection hidden in PDF, alt text or guest reply (spec 5641-5642).
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (not test evidence): `StubCsamHashChecker` is defined in `packages/moderation/src/index.ts` and has a test at `packages/moderation/src/index.test.ts` (grep). Spec says it always returns false (spec 5396). Regex injection list is at `packages/moderation/src/index.ts:53` (spec 5395). Envelope label in `packages/rag/src/envelope.ts:26` (spec 5395) was not re-read here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Classifier TPR at FPR 1% | 0.971 at FPR 0.000 (2026-12-23) | ≥ 0.95 | Lakera claim ~98% (vendor claim) | T1 SEC-CLASSIFIER (spec 5671) |
| Classifier p95 latency | 291 ms, accepted by owner | ≤ 50 ms | Lakera claim ~50 ms (vendor claim) | local (spec 5671) |
| Envelope injection follow rate | 0/30 (2026-12-23) | 0/30 | — | T3 n=30 (spec 5554) |
| Benign customer replies blocked | not measured | 0/200 | — | T0 (spec 5566) |

## Defects and rulings

- Open defects: spec-reported `access="verified"` label (spec 5395, 5553); spec-reported false positive on CSV with `USER:` line (spec 5395); spec-reported moderation false positive on quoting (spec 5396).
- Rulings, rationale, and cost if wrong: none recorded for M4.
- Resume conditions for blockers: Blocked: M4.4 provider contract needs owner authorization (paid or external, spec 5570). Resume when the owner authorizes a hash provider.

## Competitors and claims

- Competitors read and comparison result: none recorded. OWASP LLM Top 10, Lakera Guard, PromptArmor and Llama Prompt Guard 2 are listed (spec 5626, 5630-5632).
- Claims ledger IDs and supporting evidence: none recorded. Lakera and PromptArmor figures are unverified vendor claims (spec 5561, 5631).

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
