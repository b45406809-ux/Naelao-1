# Component Record: D15.M5 Desk Drop

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M5, lines 5829-5840). Leaves: M5.1 challenge (5830-5831), M5.2 phone confirmation (5832-5835), M5.3 redeem (5836-5838), M5.4 session cookie (5839-5840).

```yaml
id: D15.M5
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M5.1 bounded challenge body; rate limit 10/min/IP (proposed); returns command and deep links (spec 5830-5831)
  - D15.M5.2 owner phone reply YES required before ticket issued; anti-phishing (spec 5832-5835)
  - D15.M5.3 SameSite=Lax challenge cookie; redeem needs cookie and token or CSRF nonce; double redeem → 410 (spec 5836-5838)
  - D15.M5.4 __Host- prefix, HttpOnly, Secure, 24 h, server-verified session cookie (spec 5839-5840)
callers:
  - workers/spaces/src/routes/desk-drop.ts (spec 5740)
stores:
  - D1 challenge rows (spec 5740)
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
  - M5.1: T0 1 MB body → 413; 11th request → 429 (spec 5831). Not run.
  - M5.2: T2 attacker browser challenge, owner replies NO → no ticket (spec 5835). Not run.
  - M5.3: T0 cross-site form post with foreign token rejected; double redeem → 410 (spec 5838). Not run.
  - M5.4: T0 tampered base64 → null; expired → null (spec 5840). Not run.
- Extreme scenarios and expected outcomes: Desk Drop link previewed by WhatsApp crawler → GET shows click page only, no ticket burned (spec 5876).
- User-visible staging acceptance (if applicable): M5.2 T2 anti-phishing flow (spec 5835).

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `workers/spaces/src/routes/desk-drop.ts` and `packages/http/src/desk-drop-cookie.ts` exist (grep). Spec-reported risks (spec 5740): consent phishing via `desktop dd_<id>`, login CSRF on `POST /desk-drop/redeem` with `SameSite=None`, unbounded JSON on challenge. M5.2 is "Code: missing" (spec 5834).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Attacker ticket issuance after owner NO | not measured | 0 | — | T2 (spec 5835) |
| Challenge requests over 10/min/IP | not measured | 429 at 11th | — | T0 (spec 5831) |

## Defects and rulings

- Open defects: spec-reported consent phishing, login CSRF and unbounded challenge body (spec 5740). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: M5.2 is a new contract (spec 5832). No ruling id given.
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
