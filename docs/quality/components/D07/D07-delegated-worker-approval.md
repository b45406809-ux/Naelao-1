# Component Record

Leaf: D07 delegated-worker approval (master spec addendum "Browser approval and delegated-worker
resume", owner direction 2026-12-20, requirements 3 and 4; requirements 1 and 2 landed earlier).

```yaml
id: D07.approval-resume
catalog: []
owner-domain: D07 Delegation
contract: [D14 approvals, D07 delegation, spec addendum 2026-12-20 req. 3-4]
callers: [workers/agents/src/index.ts approve and answer routes, NaelaoAgentDO.resumeApprovedRun]
stores: [HITLApprovalDO approvals, AgentDO suspended_runs]
tests:
  - workers/agents/src/do/d07-approval-expiry.test.ts
  - workers/agents/src/d07-approval-answer-route.test.ts
  - workers/agents/src/do/d07-worker-approval-filing.test.ts
  - workers/agents/src/do/delegated-worker-approval-resume.test.ts
  - workers/agents/src/do/connector-poll-resume.test.ts
  - apps/shell/src/lib/user-facing-errors.test.ts
cost-classes: []
metrics: []
defects: []
rulings: []
competitors-read: []
claims: []
optimizations-tried: []
status: local-verified
```

## Contract and acceptance

- Req 3: an approval whose paused work cannot resume ends as `expired` with a reason code, never as
  `answered`. The answer or approve route checks the paused run first (`refuseIfApprovalCannotResume`):
  missing run gives `resume_target_missing`, stale checkpoint gives `resume_checkpoint_stale`, and the
  decision is refused with 409 `approval_expired`. Failures found later inside `resumeApprovedRun` expire
  the row with `resume_authority_changed`, `resume_action_changed` or `resume_checkpoint_stale`.
- Req 3 (checkpoint): `persistSuspendedRun` no longer swallows insert errors. It logs
  `suspended_run_persist_failed` (names and ids only, no goal or parameters), expires the approval with
  `checkpoint_not_saved`, and returns false. Pending approvals and questions are then refused with 503
  `approval_checkpoint_failed`.
- Req 4: only Space owners and admins answer a delegated worker's approval. The existing check
  (`requireApprovalAuthority` without an approval id, product end user must be owner or admin) is
  unchanged. `d07-approval-answer-route.test.ts` shows a member gets 403 and nothing is written, and an
  owner gets 200.
- Extreme scenarios: a second decision after expiry gets 409; expiring a rejected or consumed approval
  is refused; `ttl` and timeout behaviour are unchanged.
- User-visible staging acceptance: not run. Requires an owner-approved staging check of one live browser
  request to example.com (spec addendum). No live model calls were made.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| mock | `workers/agents` vitest (full suite) | 494 files, 3265 passed, 7 skipped | 2026-12-21 |
| mock | `workers/agents` `tsc --noEmit` | exit 0 | 2026-12-21 |
| mock | `apps/shell` vitest (full suite) | 126 files, 487 passed | 2026-12-21 |
| mock | `apps/shell` `tsc --noEmit` | exit 0 | 2026-12-21 |
| staging-live | not run | none | |

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Approvals left answered with no resumable run | 0 in mock tests | 0 | | unit and route tests |

## Open items

- Staging acceptance (one example.com browser approval shown as decided, page title returned) is not
  run here. It needs owner authorization for the staging call under the spend ledger.
- The `persistSuspendedRun` deferred-approval branch expires the parked approval and lets the run
  continue. The run's final answer may still refer to that action; the approval shows Expired.
