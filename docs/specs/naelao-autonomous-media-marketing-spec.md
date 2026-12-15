# Naelao autonomous media and marketing template family

**Product direction recorded 2026-12-11.** This is a queued commercial template family, not an
implementation or release authorization. The [master spec](naelao-master-spec.md) governs wave
order, security, spend, provider admission, testing and deployment. No leaf is closed or reordered
by this addendum. Naelao sells a working, permissioned media operation, not a phone, an empty
automation builder, or a guarantee of income.

## 1. Product and portfolio

Customers install a template into a Naelao Space. It comes with configured Bots, a collaboration
Group, knowledge, skills, workflows, and the appropriate extensions and views. An onboarding
conversation asks for a goal, brand and rights, connected accounts, budget, success measures and
actions requiring review. It returns an editable operating plan before taking consequential action.
Customers do not build workflows, choose devices, or operate a mobile automation console.

| Template | Customer and outcome | Release scope |
| --- | --- | --- |
| AI Marketing Department | A business gets research, content and distribution for its own brand, measured in qualified interest or conversions. | Initial family; validate one owned-content workflow first. |
| AI Influencer Agency | An operator runs original virtual personalities, grows genuine audiences and pursues disclosed sponsorships or affiliates. | Initial family, after the shared publishing and rights checks are proven. |
| AI Clipping Agency | An operator turns licensed long-form content into original edits for a retainer or an authorized clipping campaign. | Initial family; start with owned or licensed material and one reviewable deliverable. |
| Social Media Marketing Agency | An operator delivers marketing across clients with isolated accounts, assets, budgets and reporting. | Expansion. |
| AI UGC Agency | An operator delivers authorized creator-style advertising assets and demos to businesses. | Expansion. |
| Affiliate Media Business | An operator runs a niche media property and earns from disclosed referrals. | Expansion. |

One shared implementation, not six applications. An influencer is a managed asset (persona,
rights/consents, content library, connected accounts, performance history), not a Bot. A shared
workforce can manage multiple separately permissioned assets. Virtual characters must not
impersonate real people or claim first-person product experiences that never happened.

## 2. Operating workflow

1. **Observe and propose.** Research authorized sources and existing performance. The Director
   keeps goals and constraints, delegates work and proposes milestones, cost bounds and the next
   set of external actions. Recommendations include evidence, freshness and uncertainty.
2. **Produce and review.** Plan content, obtain and record rights, produce a draft, and check
   captions, claims, brand, accessibility and any required synthetic-media disclosures. Keep
   source-to-output provenance and client approval where needed.
3. **Distribute and verify.** Use customer-authorized accounts and official integrations first.
   Check intended account, asset, channel, destination and approval at execution time. Distinguish
   queued, submitted, verified published and uncertain. Retrying an uncertain publish first
   reconciles the provider receipt; it never blindly posts again.
4. **Measure and adapt.** Use genuine account metrics, authorized attribution and verified
   commercial records. Separate proposed, pending and realized revenue. Compare cost, retention,
   qualified inquiries or conversions against a baseline; adapt or stop when evidence warrants it.
5. **Operate within a mandate.** The existing approval system governs what can run automatically
   within an approved plan. Material changes (new account, client, recipient, spend or scope)
   require a revised approval under the master spec, not a retry that quietly broadens authority.
   Use event-driven wakes and durable checkpoints rather than keeping a model or device running.

The Director coordinates planning and Operations. Logical roles include intelligence, creative,
production, distribution, sales, monetization, analytics, finance and compliance. Roles can share
a Bot where that lowers cost without widening permissions. Compliance reviews by Bots are advisory;
rights, action scope, entitlements, approvals and budgets are checked by the host.

## 3. Fit with the existing platform

| Concern | Reuse and boundary |
| --- | --- |
| Isolation and collaboration | D02 Spaces, D03 Bots, D04 Groups and D07 delegation. Client-scoped accounts, data, permissions and budgets; a Group is not itself a new autonomous identity. |
| Work and extensions | D09 durable workflows/jobs, D17 templates/skills/extensions and D20 events. Reuse microapps for operational views and dynamic pages for public offers where appropriate; no new Space taxonomy here. |
| Assets and access | D11 connectors and credential access, D14 approvals and D15 checked publishing; scoped R2 artifacts with provenance. External providers receive minimum necessary assets, not broad Space access or credentials. |
| Runtime and economics | D06 model routing, D08/D08b execution, D10 metering, quotas and plan entitlements. Existing planner/worker separation stays unchanged. |
| Evidence | D19 metrics/evals and existing quality registers. Distinguish local fixtures, staging-live receipts, and real customer results. |
| Commerce | Reuse managed checkout for sales through Naelao where authorized; externally billed clients remain a software/usage model. Marketplace fees, payouts and contracts are not implicitly approved here. |

Expose an operator view for goals, activities, assets, pending approvals, client/campaign status,
verified outcomes and cost. Reuse existing extension surfaces before adding schema. Logical records
include business objective, brand/persona, content rights and assets, channel authorization, client,
campaign, experiment, budget, publishing receipt and performance/revenue snapshot. These are not
instructions to create new DB tables.

## 4. Mobile execution is optional, not the product

Cloudflare Workers, Durable Objects, R2, and Containers remain Naelao infrastructure. The D08
ladder stays as written. Agent37 is the named **candidate for a separately approved, scoped
native-mobile tool**, not a rung or replacement computer, managed desktop, shared Space machine,
or default execution path. Its current support, permitted commercial use, prices, and integration
terms are not established by this spec. No vendor contract, account, provisioning or integration is
authorized now. The first workflow must be demonstrable without a cloud phone.

If approved later, a provider-neutral capability can lease, attach narrowly scoped assets to,
observe, stop, and release an isolated mobile session for an explicitly permitted native task.
Prefer official APIs; missing API functionality or an account restriction is not authorization to
work around it. Bound the device lease, idle time, concurrent runs, cost, and data retention;
support revocation, cleanup receipts and safe recovery. No phone/SIM farms, identity masking,
automated account creation or transfer, evasion of platform controls, artificial engagement, or
bulk posting as an outcome. Respect platform rules and content rights.

## 5. Bo-Chang and Naelao Labs

Bo-Chang is the internal commercial-intelligence and distribution loop, not a separate product.
It helps workforces find opportunities, decide what to test, and reuse validated skills and
knowledge from campaigns. Begin with publicly licensed or Space-owned evidence, per-Space retrieval
and experiment histories, not model training. Cross-Space sharing is conditional on separate
approval of the [Extension Signals proposal](naelao-extension-signals.md). That is an all-extension
capability, not a microapp-only channel. If enabled, require explicit Space opt-in, approved fields
and purposes, verified provenance, aggregate suppression for small samples, revocation, and
access enforcement. Never export raw customer information, messages, contracts or credentials.

Labs is the first operator. Validate one paid-outcome workflow, record the hypothesis and baseline,
set a maximum test cost and evaluation date, and decide in advance what would justify continuing.
Keep experiments and customer data isolated. Turn reproducible findings into template updates,
skills and evidence. A standard installation contains workflows and skills, not ownership of an
existing audience. Managed services may add supervised operations; a Labs-incubated asset may be
licensed, managed or transferred only under actual documented rights and platform terms. Do not
sell the same audience as if it were exclusively owned by multiple buyers.

## 6. Commercial validation and release gates

- **First proof:** One consenting business or Labs account, one owned/licensed source, one approved
  clip or marketing deliverable, one supported channel when live publishing is separately approved,
  and one report showing completion, cost and measurable response. Get a paid pilot or written
  commitment before expanding the build. A demo or creator interest is not proof of buyer demand.
- **Foundation:** Reuse template installation and onboarding. Prove that a fresh authorized Space
  gets the expected roles and views without exposing another Space’s data. Preserve the installed
  workflow when users restart, revoke a connector or change their budget.
- **Delivery loop:** Validate research to draft to review to receipt to report. Start model-free
  with synthetic/media-rights fixtures and mock providers. Exercise transient failures, duplicate
  callbacks, lost receipts, tenant isolation, wrong-account requests, revoked consent, unlicensed
  assets, missing disclosures, unsupported tools and budget exhaustion. Assert no publish or spend
  in negative cases and no duplicate side effects on replay.
- **Staging:** For each later authorized build phase, test the actual signed-in staging UI and
  record exact artifact, publishing/reconciliation and billing evidence separately from mocks.
  Do not require a real publication or live provider call to pass a local test. Any live call,
  spend, flag change or external contact requires the already applicable authorization and budget.
- **Scale only after proof:** Expand to the initial family using the shared delivery loop, then
  add multi-client, UGC and affiliate offers. Campaign marketplaces, capital deployment, device
  ownership, and transfer of existing accounts or audiences are not launch dependencies.

Measure qualified enquiries, conversions or verified earnings, time to first useful output,
reliability, approvals per job, cost per completed job, and contribution margin. Track inference,
media production, compute, third-party tools, support and distribution commissions separately.
Entitlements should meter work and spending, not just number of influencers. Business buyers buy a
delivered service; entrepreneurs can subscribe for operating capacity. Test fixed pilot pricing,
then decide subscriptions or eligible checkout revenue share using actual costs. Advertised
competitor prices, revenue projections, partner commissions, and target customer counts from
brainstorming are neither validated economics nor spend commitments.
