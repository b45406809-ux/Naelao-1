# D10.M9.2 — Space Usage page

**Status:** Local implementation complete; staging journey blocked pending an authorized QA account and a seed path that can represent the required data without expanding billing authority.

## Contract

- The active `/p/[slug]/usage` route reads the existing tenant- and Space-scoped usage summary.
- The `window_usage` response renders 5-hour, daily, weekly and cycle rows with accessible labels, exact used/held/limit values, reset/expiry timestamps, and honest partial or unavailable states.
- Unknown allowance, missing counters, estimated charges, and rows without `priced` provenance remain unavailable; the page does not substitute estimates or change spend caps/admission.
- Existing by-bot and CSV views remain on the same page.

## Local evidence

- Billing window fixtures cover exact rolling/UTC boundaries, tenant and Space isolation, active LLM/Decision/workflow/managed-service holds, expired holds, missing plan data, unavailable source tables, unpriced/estimated/unknown-provenance events and the cycle attribution gap.
- Shell API/normalization/component fixtures cover populated, partial and unavailable values. The existing page CSS uses two columns on desktop and one column at the 900 px narrow breakpoint.
- `next build` completed and regenerated route type output; subsequent `tsc --noEmit` passed.
- These are synthetic local fixtures. They do not establish the T2-3/T2-4 route acceptance.

## Required staging acceptance

- T2-3: authenticate to the approved seeded account created at least one year ago, with 100,000 usage rows, load `/p/[slug]/usage` in under 2 seconds, and capture the measured result.
- T2-4: verify mobile rendering and the window/reset values, per-bot view and CSV export on the actual route.
- Keep the seeded rows and account within the QA lab; capture seed/unseed receipts and remove the fixture after evidence collection.

## Blocker and resume condition

The current guarded Billing QA seed endpoint requires the staging QA secret and `org.qa_lab`, accepts at most 500 rows per request, and inserts only non-billable `payer_kind=unknown` rows without project attribution or exact price provenance. It cannot populate authoritative window counters or a per-bot breakdown. No staging QA account credentials or alternative approved 100,000-row seed mechanism were available in this checkout. Resume when the staging owner supplies access to the approved QA lab account and supported seed/unseed mechanism (or approves a separately reviewed, bounded QA-only extension); then run T2-3 and T2-4 against the actual route. No production data, wallet debit, provider request, or external call is part of this acceptance.

## Evidence level

Local unit/build evidence only. Real D1, staging route, mobile/browser, full CI, and T2-3 latency evidence remain open. Do not mark D10.M9.2 or Wave 1 closed until the staging criteria and the other §12 closure gates pass or are explicitly blocked under §12.1.

Checkpoint `68df7de2`: [staging deployment 48025012967 succeeded](https://github.com/b45406809-ux/Naelao-1/actions/runs/48025012967), [CI 48025012971 failed outside this component](https://github.com/b45406809-ux/Naelao-1/actions/runs/48025012971), and [general browser-plan 48025013207 failed outside this Usage journey](https://github.com/b45406809-ux/Naelao-1/actions/runs/48025013207). Staging Pages deployment: https://1fb8b4c0.naelao-shell-staging.pages.dev. These links do not constitute T2-3/T2-4 evidence.

Follow-up checkpoint `e6798107`: [staging deployment 48027403423 succeeded](https://github.com/b45406809-ux/Naelao-1/actions/runs/48027403423), with shell at https://e85ca788.naelao-shell-staging.pages.dev. [CI 48027403588](https://github.com/b45406809-ux/Naelao-1/actions/runs/48027403588) confirms lint and typecheck pass; the full test job still fails outside this component. This follow-up changed only the Sweeper release-manifest test and evidence records; it did not exercise the Usage journey.
