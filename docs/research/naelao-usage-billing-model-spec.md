# Naelao usage billing model (design, v3 2026-11-30)

## v4 owner decision (2026-12-31): shared plans

Master spec D10.M11 now governs and wins over everything below: three shared plans (Free, Growth, Business), a
30% margin, a 10% fee on template sales, and templates sold separately with no plan classes or builder markup.

## v3 owner decision: plan classes + credits + builder markup (supersedes §3 below)

- **Naelao defines plan classes** (`packages/billing-core/src/plan-classes.ts`, version
  `plan-classes-2026-11-30`): Personal assistant, Business operations, Developer and coding, Voice and phone,
  Team workspace. Each class has four plans **A (simplest) → D (most capable)**. A plan unlocks capacity and
  capabilities (concurrent runs, workers per run, projects, seats, Agent37 sandbox size via AgentPort
  Naelao-managed, always-on sandboxes, scheduled workflows, phone lines, browser, voice, storage, model
  catalog, effort ceiling, limit windows) and **includes monthly credits** (never zero).
- **Plan price = Naelao's profit + fixed reserved cost.** Credits pay for usage at cost × margin. Sandboxes
  sleep when idle; only "always-on" sandboxes are a fixed cost.
- **Builder** picks one class, shows 1–3 of its plans, and adds a **markup of 0–100 %** on top of Naelao's
  plan price (`BUILDER_MARKUP_RANGE`). Customer price = Naelao price × (1 + markup). The markup is the
  builder's earning.
- **Customer** chooses a plan and can buy extra credits (`CREDIT_TOPUP_PACKS`). Plan credits expire at
  cycle end; bought credits last 12 months; plan credits are spent first (`drawCredits`).
- **Settings above the plan** are refused with "needs Plan X — upgrade" (`evaluateSpaceUsage`), first in
  shadow mode (`PLAN_GATING_ENFORCED=false`), then enforced.
- **Plan changes**: upgrade now with prorated price and prorated extra credits; downgrade at cycle end
  (`quotePlanChange`). Self-serve changes stay off (`PLAN_CHANGE_SELF_SERVE_ENABLED=false`) until checkout.
- All prices and limits in the catalog are placeholders until the owner confirms provider costs.

Status: design for owner review. Steps B1–B3 (rate card, single plan table, token split, Usage page) are
built and record only. Nothing charges money until the owner approves prices and enables the wallet flag.
Provider prices in §6 are public list prices as remembered on 2026-11-30 and **must be re-verified** before
any number is published.

## 1. Words used in this document

| Word | Meaning |
|---|---|
| **Credit** | Naelao's unit of value. 1 credit = US$0.01 at Naelao **list price** (provider cost × Naelao margin). |
| **Builder** | Person who publishes a template. Pays Naelao wholesale for what their Spaces use. |
| **Customer** | Space owner who subscribes to a template plan. Pays the builder's retail price (Naelao collects it). |
| **Template plan** | One priced version of a template (e.g. Starter / Pro / Team). A template has 1–5 plans. |
| **Allowance** | Credits a plan grants each billing cycle. Expire at cycle end. |
| **Top-up** | Credits a customer buys. Roll over for 12 months. |
| **Capacity** | Things that cost money just by existing or being reserved: concurrency slots, always-on containers, phone lines, extra seats, stored GBs, scheduled workflows. Billed **monthly** in the subscription. |
| **Consumption** | Things that cost money only when used: model tokens, container minutes, workflow steps, browser minutes, calls, emails. Paid **from credits**. |
| **Limit window** | A cap over a time window (minute, 5 hours, day, week, month). |

## 2. The core rule

> **Capacity changes the subscription price. Consumption spends credits. Limit windows stop credits from
> being spent too fast.**

Every setting in a Space falls into exactly one of three classes:

| Class | Example settings | What a change does |
|---|---|---|
| **Capacity** | Max concurrent agent runs, number of always-on containers, container size when always-on, phone lines, seats, storage quota, number of scheduled workflows | Changes the monthly price. Above the plan's included amount → paid add-on (prorated now, full price at renewal). |
| **Burn rate** | Model choice, effort level, worker count per run, browser use on/off, voice on/off | Does **not** change the monthly price. Changes how fast credits are spent. Shown as "≈ +N credits per day at your recent usage". Allowed only if the plan's model/effort list includes it. |
| **Limits** | Daily/weekly spending caps, per-member caps | Free to lower. Raising above the plan's ceiling is a capacity change. |

So the answer to "should credits be tied to the added features?" is **no**. Credits are one pool. What is
tied to features is **capacity** (paid monthly), and capacity is what the customer buys when they raise a
setting above the plan.

## 3. Template plans (builder side)

A template declares its plans in its manifest:

```jsonc
"plans": [
  {
    "id": "starter", "name": "Starter", "monthlyUsd": 29,
    "allowanceCredits": 1500,                    // per cycle, expires
    "capacity": {                                // included; more = add-on
      "concurrentRuns": 1, "workersPerRun": 2, "projects": 3,
      "alwaysOnContainers": 0, "containerMaxProfile": "standard-1",
      "scheduledWorkflows": 3, "phoneLines": 0, "seats": 2, "storageGb": 2
    },
    "models": ["openrouter/z-ai/glm-5.3-flash", "..."],   // plan's allowed models; others = upgrade
    "maxEffort": "medium",
    "windows": { "per5hPct": 6, "perDayPct": 12, "perWeekPct": 40 },   // % of allowance, see §7
    "overage": "block"                          // or "topup_required" / "auto_topup"
  },
  { "id": "pro", "name": "Pro", "monthlyUsd": 79, "allowanceCredits": 5000, "...": "..." }
],
"addons": {                                     // builder's retail price per extra unit per month
  "concurrentRuns": 9, "alwaysOnContainer:standard-1": 75, "phoneLines": 4,
  "seats": 6, "storageGb": 0.5, "scheduledWorkflows": 2
},
"topups": [ { "credits": 1000, "usd": 12 }, { "credits": 5000, "usd": 55 } ]
```

Publishing runs the **floor check** (code exists: `validatePriceFloor`):

```
monthlyUsd ≥ allowanceCredits × $0.01            (credits at Naelao list price)
           + included capacity at Naelao wholesale
           + Naelao platform fee (% of retail)
           + payment fee estimate (Lemon Squeezy ≈ 5% + $0.50)
```

Add-on and top-up prices must each be ≥ wholesale + fee. The dashboard shows the builder their margin per
plan before publishing.

## 4. Customer flows

### 4.1 Choosing a plan
The customer picks a plan when creating the Space. The Space starts with the plan's capacity and allowance.
Template defaults equal the plan's included capacity, so **a Space left at defaults never costs more than the
plan price**.

### 4.2 Changing a setting
Every settings save first calls `PATCH …/config?preview=1`. The server computes:

1. **Capacity delta** = proposed capacity − plan capacity − already-paid add-ons.
2. **Burn delta** = estimated credits/day of the new burn-rate settings − current (from the last 14 days of
   `usage_events`, or the template estimate for a new Space).
3. **Is it allowed by the plan?** (model in list, effort ≤ max, profile ≤ container max).

| Result | What the customer sees | Save |
|---|---|---|
| No capacity delta, burn delta ≤ 0 | Nothing | Saves |
| Burn delta > 0 | "This model uses credits about 3× faster (≈ +140 credits/day). Your allowance lasts ≈ 9 more days." | Saves after confirm |
| Not allowed by plan, a higher plan allows it | "Available on Pro ($79/mo). Upgrade?" | Blocked until upgrade |
| Capacity delta > 0 | "Adds 1 concurrent run: +$9/month. Due now: $2.70 (9 days left in this cycle)." | **Blocked until paid** |
| Customer has unpaid balance | "Pay $X due to change settings" | Blocked |

The server re-computes on save (never trusts the client) and writes the add-on to `space_addons` with
`effective_from`, `price_usd`, and `prorated_charge_usd`.

### 4.3 Month end and mid-cycle changes (the question in full)

| Situation | Rule |
|---|---|
| **Add capacity mid-cycle** (e.g. day 21 of 30) | Charge now: `addonPrice × daysLeft / daysInCycle`. Capacity active immediately. At renewal the subscription renews at **base + all active add-ons**. |
| **Add capacity on the last day** | Same rule: 1/30 of the price now, full price next cycle. No special case, no free month. |
| **Remove capacity** | Takes effect at the end of the cycle (already paid). No mid-cycle refund. Customer sees "Ends on Dec 31". |
| **Upgrade plan mid-cycle** | Charge the prorated price difference now. Grant the prorated **allowance difference** now: `(newAllowance − oldAllowance) × daysLeft / daysInCycle`. New limits apply immediately. |
| **Downgrade plan** | Scheduled for renewal. 7 days before renewal: if current settings exceed the lower plan, the customer gets a list of what to reduce. At renewal, anything still above the lower plan stays as a paid add-on (shown on the renewal invoice), so nothing breaks silently. |
| **Allowance credits left at cycle end** | Expire. (Builder may enable "roll over up to 1 month of allowance".) |
| **Top-up credits** | Never expire inside 12 months. Spent **after** allowance credits. |
| **Credits run out mid-cycle** | Consumption stops (see §8 for how a running job stops). Capacity stays (paid). Customer sees "Add credits or wait until Jan 1". With `auto_topup`, a saved card buys the smallest top-up when the balance drops below 10%. |
| **Payment fails at renewal** | 3-day grace with full service, then read-only (chat history and files visible, no runs) until paid. After 30 days unpaid the Space is suspended (existing suspension flow). |
| **Refunds** | Only by support/admin, as a ledger `refund` entry. |

Credits are **not** tied to the add-ons that were bought. An add-on buys capacity (a slot, a line, a
container); everything that capacity does is consumption from the one credit pool. The only add-ons that
include credits are explicit "credit packs".

## 5. Every resource, classified

| Resource | Capacity part (monthly) | Consumption part (credits) | Meter kind(s) | Today |
|---|---|---|---|---|
| Model calls (chat, planner, workers) | Allowed model list, max effort | Input + output tokens × live/snapshot price | `llm_input_tokens`, `llm_output_tokens` | Recorded, split since B2 |
| Concurrent agent runs | Slots (`concurrentRuns`) | — (each run consumes its own resources) | — | Plan concurrency 1/3/10/25 exists |
| Workers per run (sub-agents) | Max per run | Tokens of each worker | as above | Partly enforced |
| Projects | Count | — | — | Not priced |
| Agents / bots | Count (cheap; mostly a UX limit) | — | — | Not priced |
| Containers (sandbox, Agent37, dev envs) | Always-on count × profile; max profile | Active vCPU-h + GiB-h + disk-h while running | `container_vcpu_hour`, `container_gb_hour` | Allocation tariff exists; flat 5/h legacy |
| Workflows | Scheduled workflow count, max parallel | Steps + CPU time | `workflow_step`, `isolate_run` | Recorded |
| Extensions / MCP servers | Installed count | Their own requests/jobs/bytes | extension units (`ext-units-2026-11-25`) | Recorded, partly priced |
| Browser | Max concurrent browsers | Browser minutes, snapshots | `browser_minute`, `browser_snapshot` | Not recorded |
| Voice / phone | Phone lines | Call minutes, SMS, STT seconds, TTS characters | `phone_line_month`, `call_minute`, `sms`, `stt_second`, `tts_character` | Telnyx quotes; STT recorded |
| Email | Mailboxes | Sends | `email_send` | Not recorded |
| Knowledge / storage | GB quota | Indexing pages; GB-month above quota | `kb_index_page`, `storage_gb_month` | Bytes recorded, unpriced |
| Connectors | Connected apps count | Calls | `connector_call` | Recorded, unpriced |
| Seats / members | Seats | Per-member windows (§7) | — | Members exist |

## 6. What things cost Naelao (cost basis to verify)

Public list prices to re-check before publishing. Naelao list price = cost × margin.

| Provider resource | Cost (verify) | Notes |
|---|---|---|
| OpenRouter tokens | Model's per-token price + OpenRouter fee on credit purchase (≈5.5%) | Snapshot floor price understates real routing; use live price + 10% buffer |
| Cloudflare Containers | vCPU $0.000020/s, memory $0.0000025/GiB-s, disk $0.00000007/GB-s, plus egress | standard-1 (0.5 vCPU, 4 GiB, 8 GB) ≈ $0.074/h ≈ 8.5 credits/h at 1.15 → **≈ $61/month if always on** |
| Workers | $0.30/M requests, $0.02/M CPU-ms (after $5 base) | Negligible per run; covered by margin |
| Durable Objects | $0.15/M requests, $12.50/M GB-s | Agent DOs are long-lived; watch duration |
| Workflows | Billed as Workers CPU + requests + state storage | Per-step meter covers it |
| Browser Rendering | ≈ $0.09/browser-hour + per concurrent browser above included | Price per minute |
| D1 / KV / R2 | D1 $0.001/M rows read, $1/M written; R2 $0.015/GB-month | Storage meter |
| Workers AI | $0.011 / 1k neurons | Only for @cf models |
| Telnyx | Number ≈ $1/month, SMS ≈ $0.004, voice ≈ $0.002–0.01/min | Existing quotes flow |
| Payments (Lemon Squeezy) | ≈ 5% + $0.50 per transaction | Must be inside the margin or retail floor |

**Biggest finding:** an always-on container costs ≈ $60/month at standard-1. Containers must sleep when idle
and be billed per active minute; "always-on" is an explicit capacity add-on priced accordingly.

## 7. Limit windows (stop a month being spent in a day)

Every Space has rolling counters (in a per-Space budget Durable Object, extending the existing
daily/weekly/monthly token windows and reservation holds):

| Window | What it caps | Default (from plan allowance A) | Why |
|---|---|---|---|
| Per minute | Requests, new runs, tokens/min | Fixed: runs/min = 2 × concurrentRuns; tokens/min by plan | Abuse, loops, provider rate limits |
| Concurrency | Running runs, containers, browsers, workflows | Plan capacity | Resource fairness |
| **5-hour rolling** | Credits spent | 6% of A | Like AI-lab "5-hour" session limits; smooths bursts |
| Per day | Credits spent | 12% of A | A month lasts at least ~8 days of heavy use |
| Per week | Credits spent | 40% of A | |
| Per cycle | Credits spent | Allowance + top-ups | Hard stop / top-up |
| Per member (optional) | Same windows, per member | Owner sets | Team Spaces |
| Per run (goal ceiling) | Credits per goal | Existing `GOAL_CREDIT_CEILING` (200) | Runaway single task |

- Windows apply to **allowance** credits. Top-up credits are limited by per-minute, concurrency and per-run
  only (the customer paid extra to go faster). Builders may change the percentages within Naelao bounds.
- When a window is hit: the run is refused with "You've used today's limit. Resets at 14:00 (in 3h 12m).
  Add credits to continue now" (top-up credits bypass the 5h/day/week windows).
- The Usage page shows each window as a bar.

## 8. How enforcement works at run time

1. **Admission** (before any run, workflow, container start, call):
   capacity check (slots free?) → plan check (model/effort/profile allowed?) → window check (5h/day/week
   room?) → **reserve** estimated credits from the wallet (existing reservation holds, but in credits).
2. **Long jobs** (containers, browsers, calls, long agent runs) reserve in **leases**: e.g. 10 minutes of
   container time at a time. Each lease renewal re-checks the wallet and windows.
3. **Settle**: actual usage → credits via the rate card → ledger debit; release the unused reservation.
4. **Out of credits during a job**: the current step finishes (never killed mid-write), the next lease or step
   is refused, the run pauses with a resumable "needs credits" state (existing HITL/interrupted flow), and
   containers stop after a 2-minute grace so files are saved.

## 9. Making a profit (three layers)

```
Customer pays builder's retail (e.g. $79 Pro)
  ├─ Payment fee ≈ 5% + $0.50 ......................... $4.45
  ├─ Naelao platform fee (e.g. 10% of retail) ......... $7.90
  ├─ Credits actually consumed, at Naelao list price ... up to $50 (5,000 credits)
  │     list price = provider cost × margin (e.g. 1.30)  → Naelao keeps ≈ 23% of that
  ├─ Capacity add-ons at wholesale ...................... per add-on
  └─ Builder keeps the rest ............................ ≈ $16.65 + unused allowance
```

- **Margin on consumption:** today 1.15 everywhere. Recommended: **1.30** for tokens and compute (covers
  OpenRouter fees, failed/retried calls, free-tier usage and support), **1.5** for low-cost meters (storage,
  emails, connector calls) where fixed overhead dominates.
- **Breakage:** expired allowance credits are not refunded (normal for subscriptions). It is margin, but
  windows make sure customers can actually use most of it.
- **Naelao's own Spaces** (no builder) use the same structure with Naelao as builder.
- **Free plan:** small allowance (e.g. 300 credits/month, GLM 5.3 Flash only), tight windows, no capacity
  add-ons — the cost of acquisition.

## 10. Data model (new tables, billing worker / PLATFORM_DB)

| Table | Purpose |
|---|---|
| `template_plans` | Plan id, template id, price, allowance, capacity JSON, models, windows, version |
| `space_subscriptions` | Space → plan, cycle start/end, status (active/grace/read_only/suspended), next renewal total |
| `space_addons` | Space, capacity key, quantity, unit price, effective_from, ends_at, prorated charge |
| `credit_wallets` | One per Space (and per org for builder wholesale) |
| `credit_ledger` | Append-only: grant (allowance/top-up/promo, expires_at), debit (usage_event id), refund, adjustment |
| `invoices` / `invoice_lines` | Renewal and proration lines; Lemon Squeezy order refs |
| per-Space budget DO | Rolling window counters, reservations, leases |

`usage_events` stays the source of truth for consumption; each debit references its usage event.

## 11. Rollout

| Step | Change | Money moves? | State |
|---|---|---|---|
| B1 | Rate card + single plan table | No | **Done** |
| B2 | Token split, price-missing flag, unpriced meters stamped | No | **Done** |
| B3 | Usage page | No | **Done** |
| B4 | Record missing meters (browser, voice, email, storage GB-month, container active minutes) | No | Next |
| B5 | Template plans in manifest + floor check + builder margin view | No | |
| B6 | Settings preview (`?preview=1`) with capacity/burn deltas, plan gating | No (shows prices) | |
| B7 | Wallet + ledger + windows (5h/day/week) + leases, in **shadow mode** (compute and log what would be blocked) | No | |
| B8 | Enforce windows and wallet (flag `CREDIT_WALLET_ENABLED`) | Yes — owner approval | |
| B9 | Checkout: plans, add-ons with proration, top-ups, auto top-up, renewals, grace/read-only | Yes — owner approval | |
| B10 | Builder payouts and wholesale invoices | Yes — owner approval | |

Testing: billing tests use `openrouter/z-ai/glm-5.3-flash` with cheapest-provider routing and one-line
prompts. Shadow mode (B7) runs against real production usage for 1–2 weeks before B8.

## 12. Decisions for the owner

1. **Margins:** 1.30 on tokens/compute and 1.5 on small meters (recommended), or keep 1.15?
2. **Platform fee** on builder retail: 10% recommended (code default 5%).
3. **Window defaults:** 5h = 6%, day = 12%, week = 40% of allowance?
4. **Allowance expiry:** expire at cycle end (recommended) or roll over one month?
5. **Out of credits default:** block (recommended for new templates) or auto top-up?
6. **Always-on containers:** sell only as an add-on (recommended), never included by default?
7. **Free plan:** 300 credits/month, GLM 5.3 Flash only?
8. Prices for the still-unpriced meters (§5 rows marked unpriced).

## Appendix: measured today (production, 2026-11-30)

- One "Reply with: ok" chat on GLM 5.3 Flash: 9,409 input + 58 output tokens, 1 credit, ≈30 s. Almost all
  input is the fixed system prompt; trimming it is the cheapest way to lower every customer's burn rate.
