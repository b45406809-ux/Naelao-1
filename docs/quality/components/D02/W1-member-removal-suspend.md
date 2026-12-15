# Component Record

```yaml
id: D02.W1
catalog: [space-membership-authority]
owner-domain: D02 Spaces and membership isolation
contract: [spec §10 D02.W1 — member role change, removal and suspension with last-owner guard, audit row]
callers: [workers/spaces/src/index.ts (registerMemberRoleRoutes, registerMemberRemovalRoutes)]
stores: [PLATFORM_DB space_members, audit_log]
tests: [workers/spaces/src/member-role-change.test.ts, workers/spaces/src/member-projection.test.ts]
cost-classes: []
metrics: []
defects: []
rulings:
  - "Ruling: keep the shipped /spaces/:spaceId/memberships/:endUserId prefix for DELETE and POST .../suspend rather than the spec's /members/ prefix — one authority module serves PATCH, DELETE and suspend; cost if wrong: an alias route is needed for the spec path."
  - "Ruling: self-removal is refused here with use_leave_route — leave belongs to D02.W2 — cost if wrong: none until leave ships."
competitors-read: []
claims: []
optimizations-tried: []
status: local
```

## Contract and acceptance

- Only owners and admins act; only an owner acts on an owner; the last active owner cannot be removed or suspended (409).
- Removal deletes the `space_members` row; suspension sets `suspended_at` and is idempotent.
- Each applied change writes one `audit_log` row in the same D1 batch (`space_member_removed`, `space_member_suspended`).
- Actor and last-owner rules are re-checked inside the batch against current rows.

## Evidence

- Local: `member-role-change.test.ts` 16/16 (decision rules plus DELETE/suspend routes); Spaces typecheck 0 errors; 8 membership-related Spaces suites 79/79.
- Projection: after the D1 write, role change upserts the Space DO member role (`POST /members`); suspension and removal delete the DO row (`DELETE /members/:id`). Tests: `member-projection.test.ts` 3/3; a failed projection reports `projection: pending` and keeps the D1 change. Staging-live evidence not captured.
- Ruling: suspension projects as a DO removal because the DO has no suspended state — cost if wrong: un-suspending needs a DO re-add.
- Routes are internal-only (HMAC); the Router allowlist is not extended, so nothing is exposed publicly.

## Metrics

- none recorded

## Defects and rulings


## Closure

- Zero open S0/S1 defects: no (projection open)
- S2/S3 disposition: D02.W2 leave open
- Contract clauses pinned by tests: partial
- Extreme scenarios run: last owner, admin-vs-owner, self-target
- Metrics target met or plateau recorded: n/a
- Competitor comparison recorded: n/a
- Staging-live evidence for user-visible behavior: none yet
- Commit: pending
- Closed date: not closed
