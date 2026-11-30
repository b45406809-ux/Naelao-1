# Naelao usage billing model (proposal, 2026-11-30)

Status: proposal for owner review. Nothing here moves money until the owner approves the numbers and
the rollout flag (authorization gate: paid purchases / rollout enablement).

## 1. What exists today (audit summary)

- 1 credit = US$0.01 (`CREDITS_PER_USD = 100`). Tokens → credits at provider cost × 1.15
  (`tokensToCredits`, `tokensToCreditsAtPrice`). The 1.15 margin is hard-coded in four places.
- There is **no wallet or balance**. Credits are a metering and cap unit. The org gate is a token
  quota per plan (daily/weekly/monthly) plus reservation holds; `usage_events.cost_credits` is
  observability only.
- Plan tables exist three times and drift: `@naelao/entitlements` (free/growth/business/enterprise),
  `workers/billing/src/quota.ts` (hand copy), and billing-core `PLANS` (FREE/STARTER/PRO/ENTERPRISE,
  $0/29/99/299, `monthlyCredits` that nothing enforces).
- **Template builders cannot set a price.** `pricingConfig` is a legacy stub; `memberBilling` exists
  only in comments. End-user checkout sells Naelao-priced growth/business allowances.
- Metered today: LLM tokens, isolate runs, workflow steps, container hours (flat 5 credits/h, and a
  separate size-based `executionProfileCreditsPerHour` that disagrees), STT seconds, managed phone,
  SMS and AgentMail via quotes. **Not priced:** browser minutes, Chromium snapshots, voice minutes,
  phone line monthly fee, storage bytes, email sends, connector calls.
- Platform-paid OpenRouter "extra" models (added 2026-11-30) are recorded at live price but only
  consume the raw token quota, so an expensive model costs the plan the same as a cheap one.
- Nothing reacts to a configuration change with a price change, and nothing shows the cost of a
  setting before it is saved.

## 2. Proposed model in one paragraph

Every billable action becomes a **meter event in credits** from one versioned rate card (cost ×
margin). Credits are debited from a **wallet**. The template builder sets a **retail price** for a
template that includes an **envelope**: the credits that the template's default configuration is
expected to use per month. A Space that keeps the template defaults never pays more than the price
the builder set (overage only beyond the envelope, at a rate the builder chose). When a Space user
changes a setting beyond the template defaults (bigger model, phone line, more containers, a
scheduled workflow), the settings screen shows the **price delta before saving**, and the change adds
an **add-on line** to that Space's bill. Naelao bills the builder wholesale for all resource use.

## 3. Three parties, two invoices

| Who pays whom | What | Price set by |
|---|---|---|
| Builder → Naelao (wholesale) | Every credit consumed by Spaces created from the builder's templates, plus Naelao's platform fee | Naelao rate card + builder's own Naelao plan (included credits) |
| Space customer → Builder (retail) | Template price (includes envelope) + add-ons + overage | Builder, with a floor of wholesale cost of the default envelope + platform fee (`validatePriceFloor` already exists) |
| Owner's own Spaces (no builder) | Same as retail with Naelao as builder | Naelao plans |

Naelao collects the retail payment (Lemon Squeezy / Whop, already integrated), keeps wholesale + fee,
and pays the builder through the existing payout/settlement code.

## 4. One meter and one rate card

`packages/billing-core/src/rate-card.ts` (new, replaces the scattered constants):

```ts
type MeterKind =
  | "llm_tokens"          // per model, input and output separately, live or snapshot price
  | "container_vcpu_hour" | "container_gb_hour"   // by size profile; replaces flat 5/h
  | "workflow_step" | "isolate_run"
  | "browser_minute" | "browser_snapshot"
  | "stt_second" | "tts_character" | "voice_minute"
  | "phone_line_month" | "sms" | "call_minute"
  | "email_send" | "storage_gb_month" | "kb_index_page" | "connector_call";

interface RateCardEntry { kind: MeterKind; unitCostUsd: number; margin: number; version: string }
function toCredits(kind: MeterKind, quantity: number, ctx?: { model?: string; priceEvidence?: ... }): number
```

- One margin per kind (default 1.15, LLM extras may differ), one version string, written on every
  `usage_events` row (already has `rate_card_version`, `cost_credits`, `payer_kind`).
- Add `input_tokens` / `output_tokens` to the LLM rows (today they are summed).
- Unpriced meters (browser, voice, storage, email, connector calls) get real prices; until then they
  are recorded with `cost_credits = 0` and `decision = 'not_billable'` so the gap is visible.

## 5. Template envelope and price

A template gains `billing` in its manifest (builder-edited in the dashboard):

```jsonc
"billing": {
  "retail": { "monthlyUsd": 29, "currency": "USD" },
  "envelope": {                       // what the price includes
    "creditsPerMonth": 1500,          // computed from defaults, builder may raise it
    "defaults": {                     // the template's configured defaults
      "model": "openrouter/z-ai/glm-5.3-flash",
      "agents": 2, "containers": 0, "phoneLines": 0,
      "workflowRunsPerDay": 10, "storageGb": 1
    }
  },
  "overage": { "mode": "block" | "charge", "usdPerCredit": 0.012 },
  "addons": {                         // builder's retail price per add-on unit (≥ wholesale)
    "phoneLine": { "monthlyUsd": 5 },
    "container": { "monthlyUsd": 12, "sizeProfile": "standard-1" },
    "model": { "mode": "metered" }    // model upgrades bill the price difference per token
  }
}
```

- **Floor check** (existing `validatePriceFloor`): `monthlyUsd ≥ estimate(envelope.defaults) ×
  wholesale + platform fee`. The dashboard shows the builder the estimate and margin.
- **Estimate** reuses `template-cost-estimate.ts` (today partial by design) with the rate card.

## 6. Configuration changes and the price delta

New pure function in billing-core:

```ts
priceConfigDelta(template: TemplateBilling, current: SpaceConfig, proposed: SpaceConfig, rateCard)
  → { lines: { setting, fromValue, toValue, monthlyUsdDelta | perUseNote }[], totalMonthlyUsdDelta, requiresConfirmation }
```

Rules:
1. A setting at or below the template default → **no price change** (included).
2. Above default with a fixed add-on (phone line, container slot, extra agent) → `+$X/month` line.
3. Model above the default → metered: "about +$Y per 1M tokens (≈ +$Z/month at your last 30 days'
   usage)". Back to the default → line removed.
4. Turning features off never lowers below the template price (the price is the envelope).

Settings UI: every save goes through `PATCH …/config?preview=1` first. When `totalMonthlyUsdDelta > 0`
the shell shows "This change adds $X/month to your plan" with Confirm/Cancel; without a delta it saves
directly. The server re-computes the delta on save (never trusts the client) and records accepted
add-ons in `space_billing_addons`.

## 7. Wallet, debits and limits

- New `credit_wallets` (owner: org or Space) and `credit_ledger` (append-only: grant, purchase,
  debit, refund, adjustment) in the billing worker. Monthly grants = plan or template envelope.
- `settleRunBilling` / `/reservations/settle` debit the wallet by `cost_credits` (not raw tokens),
  so expensive models drain faster. Reservation holds stay as they are.
- At 80% of the envelope: warning (existing session-ceiling UX). At 100%: `overage.mode` decides,
  block (clear message + top-up link) or charge (ledger line at the overage price).
- Payer kinds already allowed: `space_wallet`, `consumer_credits`, `plan_quota`, `platform`.

## 8. What a Space user sees

- **Usage page** (shell `/usage`, missing today): credits used this month vs envelope, by category
  (models, containers, workflows, phone, storage), by member, and the add-on lines.
- **Model picker**: each model shows "Included" or "+$Y / 1M tokens over your plan".
- **Settings**: the price delta banner described above.

## 9. Rollout (each step is shippable alone)

| Step | Change | Money moves? |
|---|---|---|
| B1 | Single rate card + plan table unification (one source, two consumers) | No |
| B2 | Price every meter; LLM rows split input/output; record extras by cost | No (records only) |
| B3 | `/usage` page from `usage_events` | No |
| B4 | Template `billing` manifest + floor check + estimate in dashboard | No |
| B5 | `priceConfigDelta` + settings preview banner | No (shows prices only) |
| B6 | Wallet + ledger, debit by credits, behind `CREDIT_WALLET_ENABLED` | Yes, needs owner approval |
| B7 | Retail checkout for template price and add-ons, builder payouts | Yes, needs owner approval |

Testing: every live LLM check uses `openrouter/z-ai/glm-5.3-flash` with cheapest-provider routing and
tiny prompts. A billing test asserts: one run → one `usage_events` row with input/output tokens,
price evidence, `cost_credits = ceil(cost × margin × 100)`, and the right payer.

## 10. Decisions the owner needs to make

1. Margin per meter (default 15% everywhere?), and Naelao's platform fee on builder retail (code
   default 500 bps).
2. Overage default for new templates: block or charge.
3. Whether the owner's own Spaces use the same envelope model (recommended) or flat plans.
4. Prices for the unpriced meters (browser, voice, storage, email, connector calls).
