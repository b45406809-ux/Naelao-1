---
id: D10.M5.4
catalog: []
owner-domain: D10 Billing, plans and usage
contract:
  - Each group mention chain has a server-minted chain ID and verified originator.
  - Signed hop context carries depth and reply count; depth is capped at 3 and replies at 10.
  - All dispatched hops retain the authenticated initiating user.
  - A bounded chain reports "chain limit reached" when another reply would exceed a limit.
  - Verified chain ID is pinned to Billing holds and the settled canonical usage event.
callers:
  - workers/agents/src/index.ts mention-run and agent/run
stores:
  - group transcript
tests:
  - workers/agents/src/group-mention-run.test.ts
cost-classes: [T0]
metrics:
  - max_group_chain_depth: 3
  - max_group_chain_replies: 10
defects: []
rulings:
  - Existing stricter one-nested-hop/four-reply behavior was replaced with the explicit D10.M5.4 limits; project and tenant spend caps remain in force.
competitors-read: []
claims: []
optimizations-tried: []
status: open
---

## Contract and acceptance

- Mention dispatcher creates one UUID per group request and signs `{chainId, depth, replyCount, originatorUserId}` into each hop token.
- Agent run accepts chain context only after HMAC verification tied to tenant, Space, session and authenticated originator.
- Billing reservation retry rejects a changed chain ID; settlement copies the held chain ID onto the single canonical usage row.
- Cycle regression confirms a repeated bot can run at the next depth but stops after depth 3.
- Fanout regression confirms the tenth reply is the ceiling and the response says `chain limit reached`.
- Caller wallet selection and durable usage linkage remain open under D10.M5.1/M6; this record does not claim wallet payer enforcement.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| local | `workers/agents/src/group-mention-run.test.ts` | 1/1 passed; exercises depth, chain identity, originator, and 10-reply cap | 2026-12-08 |
| local | Agents TypeScript check | passed | 2026-12-08 |
| local | `workers/billing/src/llm-reservation-trim.test.ts` | 20/20 passed; reservation replay conflict and settlement preserve chain attribution | 2026-12-08 |
| local | Billing and Agents TypeScript checks | passed | 2026-12-08 |
| local | Release and deployment manifest validators | passed at schema version `0343_llm_usage_chain_attribution` | 2026-12-08 |
| local | Shell TypeScript check | blocked by stale generated `.next/types` imports for absent app routes | 2026-12-08 |

## Closure

- Remaining: route actual wallet payer through the verified originator; add staging acceptance after approved migration path.
- No provider calls, staging writes, or production actions were performed.
