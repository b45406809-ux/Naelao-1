id: D10.M2–M4 (T0 rows)   catalog: —          owner-domain: D10 Billing admission
contract: Spec §10 D10.M2 metering, D10.M3 admission/reservations, D10.M4 limits — T0 tests T0-9…T0-29.
callers: agents `NaelaoAgentDO` reserve/trim/release/settle → billing `/internal/usage/llm-tokens/reservations/*`, `/billing/usage`; SpaceDO `/projects/:id/spend` for bot caps.
stores: `usage_events`, `llm_token_reservations`, SpaceDO project spend tally.
tests (T0-n → test; "new" = added 2026-12-14):
- T0-9, T0-10 → `workers/billing/src/llm-reservation-trim.test.ts` "records ten concurrent posts of one idempotency key as a single row under the header tenant" (new)
- T0-11 → `usage-event-dao.test.ts`, `settlement.test.ts`, `credit-ledger.test.ts` (2^53 rejections)
- T0-12 → `llm-reservation-trim.test.ts` "settles a released reservation … with attribution", "persists caller, guest-owner and group attribution …"
- T0-13, T0-14 → `workers/agents/src/do/usage-event-outbox.test.ts`
- T0-15 → `workers/billing/src/billing-queue.test.ts` "acks redelivery by canonical event_id …"
- T0-16, T0-17 → `llm-reservation-trim.test.ts` "admits 1,000 concurrent reservations only within the daily limit and returns structured denial details", "rejects reuse of a reservation ID …"
- T0-18 → "lowers a held call to its actual tokens, never raises it …"; T0-19 → "does not trim a reservation after the run has settled"
- T0-20 → "records a late provider result after release as charged_after_release"
- T0-21 → "settles concurrent duplicate receipts once and sends one meter event"; T0-22 → "settles a zero-token run …"
- T0-23 → "caps holds at two hours …", "sweeps expired holds, excludes them from admission …"
- T0-24 → `llm-quota-reservations.test.ts` "admits against actual usage plus live holds …" (35 used + 40 held + 25 = limit admitted; 26 refused)
- T0-26 → `workers/spaces/src/do/project-spend-reservations.test.ts` "admits only five of ten parallel 20-credit runs at a 100-credit daily cap"
- T0-27 → `workers/agents/src/goal-credit-ceiling.test.ts` "allows dispatch under the ceiling and blocks at it …", "keeps the run ceiling hard even when quota overage is enabled"
- T0-29 → `project-spend-reservations.test.ts` "refuses a reservation at the bot cap even when the caller claims quota overage" (new)
cost classes used: T0 local Vitest
metrics: billing llm-reservation-trim 24/24; spaces project-spend 8/8; billing and spaces typecheck clean.
defects: none opened; every audited row behaved as specified.
rulings: (1) T0-25 — windows stay UTC, the default in Ruling R-D10-4; a per-Space billing time zone needs a Space setting that does not exist yet — cost if wrong: owners outside UTC see the day window reset at UTC midnight. (2) T0-28 per-member caps (D10.M4.4, "missing" in the spec) are a team-Space feature with no admin surface yet; not built in W1 — cost if wrong: a team Space cannot cap one member's spend. (3) Composed limits stay off (`MANAGED_LIMITS_COMPOSED_ENABLED="false"` in staging and production): the spec work list says enable on staging, but flag enablement needs owner authorization under the run rules.
status: open — T0 rows pinned except T0-25 (UTC only) and T0-28 (missing feature); T2-1 staging two-chat cap check not run.
blocked: staging composed-limit enablement (owner authorization); T2-1 needs composed limits on staging.
resume condition: owner authorizes `MANAGED_LIMITS_COMPOSED_ENABLED="true"` on staging; then run T2-1 (two chats on one bot reach the cap together).
