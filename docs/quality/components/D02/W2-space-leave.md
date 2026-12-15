# Component Record

```yaml
id: D02.W2
catalog: [space-membership-authority]
owner-domain: D02 Spaces and membership isolation
contract: [spec §10 D02.W2 / D02.M2.7 — POST /spaces/:id/leave; non-last member may leave; owned bots block with a list]
callers: [workers/spaces/src/index.ts (POST /spaces/:spaceId/leave)]
stores: [PLATFORM_DB space_members, audit_log; SpaceDO projects and project_members (owned-bot read), SpaceDO space_members (projection)]
tests: [workers/spaces/src/member-leave.test.ts, workers/spaces/src/member-leave-route.test.ts]
cost-classes: []
metrics: []
defects: []
rulings:
  - "Ruling: block leave when the member still owns active bots and list them, rather than transferring them — transfer is D03; cost if wrong: members must resolve bots before leaving."
  - "Ruling: D1 is written first, then the Space DO member projection; a failed projection returns projection=pending, since D1 already denies access — cost if wrong: DO member list can lag until reconciled."
competitors-read: []
claims: []
optimizations-tried: []
status: local
```

## Contract and acceptance

- A non-last-owner member can leave. The last active owner gets 409 `last_owner_required`.
- A member who owns active bots gets 409 `owned_bots_block_leave` with the bot list.
- A non-member gets 404. Only `product_end_user` callers with a tenant and user ID are accepted.
- The leave deletes the D1 row (last-owner rule re-checked in the batch) and writes one `space_member_left` audit row.

## Evidence

- Local: `member-leave.test.ts` (decision rules) passes; with the membership suites, 83/83. Spaces typecheck 0 errors. Inventory check passes.
- Route-level: `member-leave-route.test.ts` 4/4 through the real worker `fetch` with a SQLite D1 and a stub Space DO (leave applied with audit and DO projection; last owner refused; owned bots listed and membership kept; non-end-user refused).
- Gap: owned-bot read exists in the DO (`GET /members/:userId/owned-projects`), but is not covered by a DO test.
- Not closed: staging-live evidence; D03 transfer and archive paths that would clear the blocking list.

## Metrics

- none recorded

## Defects and rulings

- Open: DO-side test for the owned-bot read.
- Open: D03 transfer/archive so owned bots can be cleared.

## Closure

- Zero open S0/S1 defects: no (route test missing)
- S2/S3 disposition: D03 transfer open
- Contract clauses pinned by tests: decision rules and route behaviour
- Staging-live evidence for user-visible behavior: none yet
- Commit: pending
- Closed date: not closed
