# Component Record

```yaml
id: D03.W1
catalog: [bot-owner-authority]
owner-domain: D03 Bots (single owner, transfer, oversight)
contract: [spec §10 D03.W1 — every bot has one owner; backfill project_members owner -> created_by -> Space owner]
callers: [workers/spaces/src/do/SpaceDO.ts (project create writes owner_user_id)]
stores: [SpaceDO projects.owner_user_id (migration v188), project_members (still written; retired in D03.W3)]
tests: [workers/spaces/src/do/owner-user-id-migration.test.ts, 80 project/bot suites]
cost-classes: []
metrics: []
defects: []
rulings:
  - "Ruling: the system Space bot keeps owner_user_id NULL — it has no creator and is system-owned by the Space assistant ruling — cost if wrong: the 'every bot has one owner' check must exclude system bots."
  - "Ruling: reads still use project_members until D03.W3 retires its writes; owner_user_id is written at creation and backfilled — cost if wrong: two owner sources can disagree until W3."
competitors-read: []
claims: []
optimizations-tried: []
status: local
```

## Contract and acceptance

- Migration v188 adds `owner_user_id` and backfills it in the order: owner row in `project_members`, then `created_by`, then the Space owner.
- A member-created bot writes `owner_user_id = created_by` at creation.
- The system Space bot has no owner and stays NULL.

## Evidence

- Local: migration test 1/1 (each backfill source, plus the system bot staying NULL); 80 project/bot Spaces suites, 494/494. Spaces typecheck 0 errors.
- Local (added 2026-12-16): `workers/spaces/src/do/owner-user-id-creation.test.ts` 2/2 — a member-created bot stores its creator as `owner_user_id`; a system-created project keeps NULL.
- D03.W2 owner guard (local, verified 2026-12-16): `index.ts` PATCH route calls `decideBotUpdate` (`bot-owner-authority.ts`) — owner: all fields; owner/admin: oversight fields only; others 403 `bot_owner_required`. `bot-owner-authority.test.ts` + `bot-owner-authority-route.test.ts` 14/14.
- Not yet: staging-live migration evidence.

## Closure

- Zero open S0/S1 defects: no
- Commit: pending
- Closed date: not closed
