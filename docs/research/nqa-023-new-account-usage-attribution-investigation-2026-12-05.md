# NQA-023 — new-account usage attribution investigation

Date: 2026-12-05  
Scope: read-only review of the owner-supplied staging screenshot and source code. No authenticated
staging usage response or D1 rows were available in this checkout.

## Finding

The screenshot does not establish cross-account usage leakage. It shows 948.7K against free-tier
limits of 1M/day, 2.5M/week, and 5M/month, while the current conversation estimate is 16
tokens, the latest run is marked failed, and provider usage says unavailable. These are different
metrics: the 16-token estimate measures only persisted text in the selected chat; the plan meter
aggregates settled token events for the entire organization account.

The UI explicitly labels plan usage “shared” and says it is shared across organization members and
Spaces. The per-session endpoint validates the authenticated tenant, verifies access to the Space
and chat, then asks Billing for a summary using an HMAC-bound tenant ID. The summary is therefore
organization scoped, not chat scoped. The signup handler creates a fresh random organization ID,
adds the registering user as its owner, and creates a free subscription. A successful new signup
through that handler should not inherit another organization's prior usage. An invited user or a
login into an existing organization would see that organization's shared usage.

No authenticated response, tenant ID, usage_events aggregate, reservation state, or run trace was
available to determine which events produced the screenshot's number. A failed run can still have
made model calls and settled usage; “Provider usage unavailable” is not proof that the plan meter
should be zero. Active reservations are not included in the displayed summary, so a held reservation
alone cannot explain the displayed 948.7K.

## Confirmed code discrepancy

The plan admission predicate counts legacy schema-v1 events and schema-v2 llm_tokens /
decision_tokens events only when payer_kind='plan_quota'. The plan usage summary instead sums
every event with the matching org_id and event_type, without filtering schema version or payer_kind.
The billing writer has schema-v2 llm_tokens events with payer_kind='platform' for service/automation
project runs. Those events can inflate the UI's “Plan usage” value while not counting against the
plan admission quota.

This is a confirmed display/admission mismatch in source. It may explain a value larger than
the user's own plan-paid model usage, but it does not prove that it caused this particular
948.7K screenshot.

## Evidence reviewed

- workers/auth/src/index.ts:285-288,314-335: signup creates new user, organization and
  subscription IDs, and makes the user the new organization owner.
- workers/agents/src/index.ts:4819-4854,4896-4903: context-usage endpoint requires a verified
  tenant and authenticated user, checks Space/chat access and tenant ownership, then requests the
  Billing summary using that tenant ID.
- workers/agents/src/index.ts:4856-4893: session context size is estimated from persisted
  transcript characters; it is not organization usage.
- workers/billing/src/quota.ts:64-78: quota admission includes schema-v1 legacy usage and
  schema-v2 plan-quota events, plus live holds.
- workers/billing/src/quota.ts:298-321,338-363: displayed summary aggregates by organization and
  event type, without filtering schema version or payer kind; it excludes active holds.
- apps/shell/src/components/ContextUsageMeter.tsx:225-246: UI calls it shared organization-plan
  usage and renders the three settled-usage windows.
- workers/agents/src/do/NaelaoAgentDO.ts:12917-12950: builder chat usage is recorded as
  plan_quota; non-person service/automation project usage is recorded as platform.

## Conclusion

- **Cross-account leakage:** not demonstrated; screenshot-only evidence is inconclusive. The
  fresh-signup path assigns a new organization, but the live token's tenant claim was not captured.
- **Shared plan behavior:** confirmed by product copy and implementation. Members/Spaces in one
  organization share usage and limits.
- **Displayed overuse accuracy:** a code-level mismatch is confirmed: the display includes
  non-plan payer events that enforcement excludes.
- **Specific screenshot cause:** inconclusive until read-only evidence for the screenshot's own
  organization is correlated.

## Recommended follow-up (not implemented)

1. **Implemented locally in NQA-023 substep 1:** the plan usage display now uses the same set as
   admission: schema-v1 legacy LLM/decision rows plus schema-v2 payer_kind='plan_quota' events.
2. **Implemented locally in NQA-023 substep 1:** a SQLite-backed regression covers legacy rows,
   schema-v2 plan_quota LLM and decision events, platform and unknown payers, and another org.
   Before the fix it returned 100 instead of the expected 35 plan tokens; after the fix the focused
   regression passes. The quota-windowed suite passes 12/12.
3. For a conclusive screenshot-specific answer, obtain an authenticated read-only response from
   that account showing the tenant scope, then a read-only aggregate of its usage rows grouped by
   schema version, payer kind, day and run ID. Do not expose other organizations' rows, edit the
   meter, change limits, create another account, or trigger model calls.

The old business-tier limit assertions were also corrected to current entitlements (100M daily,
350M weekly, 1B monthly). After that update, the whole billing-usage-summary file passes 6/6 and
quota-windowed passes 12/12 locally. Follow-up CI `47573437059` passes lint and workspace
typecheck and confirms `billing-usage-summary.test.ts` passes 6/6. The broad root unit suite remains
red (92 failed files / 375 tests; 254 files and 3,027 tests passed), contracts remain red (2/179),
and packages/workers remain red (11 files / 19 failures; 5,448 passed, 7 skipped). Root reported a
generated `externals.json` freshness mismatch although the local quality-inventory check passed;
classify it as unresolved environment/generated-inventory drift, not as proven product behavior.
Staging deployment `47573437049` passed schema verification, Workers, Pages and health. Both code
and test checkpoints are pushed (`a279e3f6`, `97874567`). Local package typecheck could not run
because this checkout lacks `@cloudflare/workers-types`; no packages were installed.

## Remaining live attribution question

The code mismatch is corrected and the focused tests/deployment pass. The exact 948.7K displayed in
the owner's screenshot remains un-attributed: no authenticated response identifying that account's
tenant scope or sanitized, own-tenant usage aggregates grouped by schema version, payer kind, day
and run ID were available. The screenshot alone does not prove another account's usage leaked into
this account. Keep this specific diagnosis blocked until the account owner can provide a safe,
read-only way to correlate the account's own tenant and usage rows. Do not create an account,
change plan limits, edit usage events, inspect another tenant, or trigger model usage to reproduce
the number.

## Limits

During the investigation, no live staging account was logged into, no Cloudflare D1 query was run,
no other user's data was accessed, and no model call, quota change, database write, or migration
occurred. The code correction changes only the Billing usage-summary query and its unit test; it
does not alter usage data or plan limits.
