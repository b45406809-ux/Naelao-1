# D10.M3.5 — Hold expiry

## Contract

Master Spec D10.M3.5: chat reservations have a maximum two-hour hold; long runs may renew an active lease; expired holds are swept to `expired` every five minutes. T0-23 requires a hold past expiry to stop counting in admission and the sweep to mark it expired. Late provider usage remains settleable because completed usage is a fact.

## Implementation and local evidence

- `workers/billing/src/quota.ts` builds the LLM admission predicate so only `status='held'` reservations with `julianday(expires_at)>julianday('now')` count toward quota.
- `workers/billing/src/index.ts` exports `expireLlmTokenReservations`, which updates only due held rows, accepts a deterministic `now`, and limits each pass to 1,000 rows. The scheduled handler invokes it; `workers/billing/wrangler.toml` includes `*/5 * * * *`.
- `workers/billing/src/llm-reservation-trim.test.ts` uses fixed elapsed/future expiry values and an explicit sweep time to prove elapsed hold exclusion, normal future hold counting, sweep transition without expiring the future hold, and late settlement with `charged_after_release`.
- Evidence command: `npx --yes --package=node@22.24.0 --package=pnpm@9.12.0 -c 'pnpm --dir workers/billing exec vitest run src/llm-reservation-trim.test.ts --reporter=dot'` — 1 file, 23 tests passed on 2026-12-13 in `/tmp/naelao-w1-current`; `git diff --check` passed.

## Acceptance state

Local model-free T0-23 coverage is present. This is not staging-live, scheduler-in-production evidence, or a full leaf close under Master §2.10. The test calls the authorized expiry function directly; the Worker cron wiring and five-minute schedule are source-inspected, not invoked in a staging environment. No admission, expiry, scheduler, billing, or schema production code changed in this checkpoint. W1 remains open under §12.1.

## Remaining evidence and resume conditions

- For deployed scheduler behavior, resume only with the authorized staging SHA and approved QA tenant/Space evidence; verify the scheduled invocation and persisted transition without duplicate seed/prepare operations.
- Complete the remaining §2.10 evidence for this leaf and update this record with exact result labels before closing.
- Continue with the next ordered local D10 contract, M4.1/T0-24, after inspecting its current test coverage. Keep D10.M1.1 recorded-provider and staging gates, W0 receipts, and D08 NPR6/NPR7 retirement gates distinct.
