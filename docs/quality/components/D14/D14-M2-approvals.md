# Component Record: D14.M2 Approval store and UX

Spec source: `docs/specs/naelao-master-spec.md` §D14 (D14.M2, lines 5497-5521). Leaves: M2.1 HITLApprovalDO lifecycle (5499-5503), M2.2 approval authority (5504-5509), M2.3 listing privacy (5510-5512), M2.4 inline card (5513-5518), M2.5 approval channels (5519-5521).

```yaml
id: D14.M2
catalog: []
owner-domain: D14 Security, safety, approvals and policy
contract:
  - D14.M2.1 pending → approved|rejected|timeout|consumed; one decision per row; bounded answers (spec 5499-5503)
  - D14.M2.2 approver of a bot action is the bot owner; approve URL sessionId must match row (owner decision 2; spec 5504-5509)
  - D14.M2.3 approval list returns only chats the caller can read (spec 5510-5512)
  - D14.M2.4 inline approval card: exact action, input diff, cost, policy, "always allow" as structured rule (spec 5513-5518)
  - D14.M2.5 approve from web, push, WhatsApp/Telegram, email via signed one-time link (spec 5519-5521)
callers: []
stores:
  - HITLApprovalDO (one DO per Space, spec 5397)
tests: []
cost-classes: [T0, T1, T2]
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
  - M2.1: T0 double approve → 409; T0 approve after expiry → timeout; T0 10 MB answer → 413 (after fix); T1 10k pending list ≤ 200 ms (spec 5502-5503).
  - M2.2: T0-1 bot owner (member) approves → 200; T0-2 admin approves private-chat action → 403; T0-3 approve via other session's URL → 404; T2 two-account staging flow (spec 5507-5509).
  - M2.3: T2 member B lists member A's private-chat approvals → empty or 403 (spec 5511-5512).
  - M2.4: T0 RTL tests (truncate with expand, RTL recipient, keyboard approve); T2 approve from card resumes run < 3 s, proposed (spec 5516-5518).
  - M2.5: T2 approve via channel reply → same receipt as web; adversarial replay → 410 (spec 5521).
- Extreme scenarios and expected outcomes: approval clicked from two devices → one decision, second 409 (spec 5645); 1,000 pending approvals paginate and group by bot (spec 5644); provider outage during approval → stays suspended, no auto-approve (spec 5654); approval card on 320 px with screen reader (spec 5653).
- User-visible staging acceptance (if applicable): M2.2 and M2.3 two-account staging flows (spec 5509, 5512).

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (spec-reported, not re-verified here): approval routes in `workers/agents/src/index.ts` (list `:5189`, approve `:5216`, reject `:5305`) use Space owner/admin authority (`requireApprovalAuthority` `:5202`), which conflicts with owner decision 2 (spec 5397). `InlineApprovalCard.tsx` has no tests (spec 5407, 5515). `approval-decisions.ts` is tested (spec 5398).

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Approval-card resume time | not measured | < 3 s (proposed) | — | T2 Playwright (spec 5517) |
| Pending-list p95 at 10k rows | not measured | ≤ 200 ms | — | T1 miniflare (spec 5503) |

## Defects and rulings

- Open defects: spec-reported approval authority conflict (spec 5397); spec-reported list route tenant-only check (spec 5397); approve route does not match `sessionId` (spec 5397). Not filed in `docs/quality/defects.jsonl` by this record.
- Rulings, rationale, and cost if wrong: owner decision 2 (spec 163-168) is the authority rule used here.
- Resume conditions for blockers: none named in spec for M2.

## Competitors and claims

- Competitors read and comparison result: none recorded. Cloudflare Agents HITL is the named parity reference (spec 5634).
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
