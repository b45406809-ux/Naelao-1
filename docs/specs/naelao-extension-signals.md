# Naelao Extension Signals — enhanced spec

**Status:** proposal (v2). Read-only source audit. No code, branch, commit or PR was created.
**Pinned source:** repository `b45406809-ux/Naelao-1`, branch `Mcbt5s-Backup-2`, commit `3f09b0644ae6da612eb1b8f065c2ba4692a1876b` (confirmed: the branch head equals this commit as of 2026-12-08).
**Relationship to other documents:** this does not change `docs/specs/naelao-master-spec.md`, `docs/operations/implementation-queue.md`, or current Codex work. Where it proposes master-spec rows, they are marked *proposed*.

**Evidence labels used below**

| Label | Meaning |
|---|---|
| **Verified** | The cited file and lines were opened at the pinned commit and say what this spec claims. |
| **Corrected** | The v1 draft cited it; the reference or the claim was adjusted after reading the code. |
| **New** | Not in the v1 draft; added from the audit. |
| **(verify)** | Inferred from code; must be confirmed by the first test listed for it. |
| *proposed* | A design or target, not existing behaviour or a measurement. |

This is a source audit, not a claim of live behaviour. Nothing here was run against staging.

---

## 0. What changed from v1

| # | v1 said | Finding at the pin | Change |
|---|---|---|---|
| C1 | Dynamic pages integrate with **D23 (public pages)** | D23 in the master spec is *Public sites and offers*: the static `sites/naelao-com` and `sites/intel` marketing pages (`naelao-master-spec.md:5903`). Dynamic pages are **D15.M4 Micro-apps and public pages** (`naelao-master-spec.md:5628`). | Integrate with **D15.M4**, not D23. D23 stays relevant only if naelao.com later links to discovery. |
| C2 | "No Space types" | The code already has a Space-type registry (`workers/spaces/src/do/SpaceTypeRegistryDO.ts`, `NaelaoSpaceTypeManifestV2`) and marketplace listings and forks are keyed by `space_type_id` (`workers/marketplace/src/index.ts:348,352`). | Reworded: add **no new** Space taxonomy; reuse the existing `space_type_id` as the template/listing package id. Flagged as owner decision **OD-1**. |
| C3 | `extensions.ts` has "signed-release-compatible manifest digests" | `digestExtensionManifest` (`extensions.ts:239–243`) is a plain SHA-256 of `JSON.stringify(manifest)`. Publisher signing is separate, in `packages/agent-sdk/src/extension-publisher-signatures.ts:29–48`, and signs `JSON.stringify(validateExtensionManifest(m))`. | The validator's output **is** the canonical form. Any new `signals` field must be emitted in a fixed position with sorted, frozen arrays, or digests and signatures drift between releases. See §3.2. |
| C4 | `dynamic-pages.ts:68–189` | File is 185 lines; `registerDynamicPageRoutes` spans `:68–185`. | Line range corrected. |
| C5 | `/agent-signals` and `/signal-events` in `SpaceDO.ts:7840–7870` | Verified there (`:7842`, `:7861`, `:7864`). The public routes are also in `workers/spaces/src/index.ts:10590–10645`, and the table is `agent_signal_events` (`SpaceDO.ts:1315`). | Added the route and table locations to the collision list. |
| C6 | widget subscribers resolve at `index.ts:5095` and `SpaceDO.ts:6867` | Verified. v1 omitted that the **real authority check happens at delivery** in `workers/agents/src/do/NaelaoAgentDO.ts:10681–10750` (`deliverWidgetEvent`). | Added: this delivery-time reauthorization is the pattern signal delivery should copy (§2.2). |
| C7 | "A public page action never establishes payment" | Verified, and stronger: at the pin a public action **overwrites** one `gadget_data` row per action key (`MicroAppDO.ts:1430`). Ruling R-D15-2 (append-only) exists in the spec (`naelao-master-spec.md:6213`) but is not implemented yet. | A storefront form built today would lose all but the latest submission. R-D15-2 becomes a prerequisite for slice B (§7). |
| C8 | Build on D20 queue conventions | Verified, with gaps: `packages/idempotency` has 0 imports and `packages/webhooks` delivery has no callers (`naelao-master-spec.md:4104–4108`). `createWorkflowOnce` uses `message.id` for two event types (`queue-consumer.ts:56,61`), which is stable only for redelivery of the *same* message. | Signals must dedupe on a source-derived key, never a queue message id (§5.3). Outbound webhooks stay out of scope. |
| C9 | Refund produces a correction | The only existing refund flow is marketplace licences, and its policy is `review_only_no_automatic_license_or_earning_reversal` (`marketplace-licenses.ts:247`). | Managed service checkout needs its own correction path; it can't inherit the licence one (§6.2). |
| C10 | "Ship a reference AI Services template" | No such template exists. Reference templates are `tpl_personal_assistant_v1`, `tpl_software_development_v1`, `tpl_cross_system_operations_v1` (`packages/agent-sdk/src/templates/reference-spaces.ts:4,56,114`) plus `commercial-cleaning-space.ts`, `corporate-recovery-claims.ts`, `foundry-space.ts`. | Marked as new work in slice B, not an existing asset. |
| C11 | Listing-level metrics are "off initially" | The marketplace catalogue already exposes a public per-listing `install_count` and sorts by it (`workers/marketplace/src/index.ts:166,350`). | Noted as an existing precedent and a re-identification consideration (§4.4). |

---

## 1. Product decision

Build one permissioned **signal layer** for all Naelao extensions. Microapps, workflows and extension-backed dynamic pages can produce or consume signals through supported host paths. Bots and other authorized clients can consume signals without access to the source extension's database. First-party and third-party builders use the same declarations, approval model, APIs and privacy rules. Trusted provenance describes where a fact came from, not who built the interface.

Spaces stay general-purpose. Add no new Space taxonomy, no Hubs, no mandatory business menus and no marketplace framework. A template is a forkable configuration of extensions, bots, workflows and navigation; at the pin that package is the existing `space_type_id` listing, forked by `POST /v1/marketplace/:id/fork` (`workers/marketplace/src/index.ts:335–354`), which copies `artifact_json` and `certificate_json` only. Ship a reference **AI Services** template (new) that builders can fork into clipping agencies, recruitment services and other verticals. A personal shopping template does not inherit business navigation or sharing settings.

The Whop-like experience is one application. Storefronts can be Naelao dynamic pages; a separate discovery microapp can search published storefronts and show privacy-safe sales activity across participating Spaces. Other builders can use the same API for different search, feed or analysis experiences. Naelao takes a disclosed fee only on sales it processes through optional managed checkout, not on external invoices, template installs or signal publication. Managed checkout is never required to publish a listing or take part in discovery.

---

## 2. What exists in the pinned code

### 2.1 Verified reference table

| Area | Location at the pin | Status | What it means for signals |
|---|---|---|---|
| Manifest type | `packages/agent-sdk/src/extensions.ts:206–236` (`ExtensionManifest`) | Verified | Add optional `signals` here. Today there is no network-signal declaration. |
| Strict key allowlist | `extensions.ts:692` | Verified | `"signals"` must be added to this `allowed` set, otherwise every manifest using it fails `unknown_field:signals`. |
| Precedent parser | `extensions.ts:747–762` (`widgetSubscriptions`) | Verified | Copy its shape: array cap (32), capability **and** permission both required, closed field set, dedupe, frozen output. |
| Manifest digest | `extensions.ts:239–243` | Corrected (C3) | Plain SHA-256 over validator output. |
| Publisher signing | `packages/agent-sdk/src/extension-publisher-signatures.ts:29–48, 66–91` | New | Signs the validator's canonical JSON; signals become signed automatically once they are in validator output. |
| Release trust | `workers/spaces/src/extension-release-trust.ts:23–53` | New | `isTrustedPublisherRelease` and `applyPublisherKeyRegistry` revoke releases whose key leaves the registry. Signal publish must call the same check. |
| Activation disclosure | `workers/spaces/src/extension-activation-summary.ts:5–75` | New | Already lists `widgets`, `inbound_events`, `outbound_events`. Add `signals_publish` and `signals_consume` here so the install preview shows them. Spec notes this file is untested (`naelao-master-spec.md:2136, 2155`). |
| Update review | `workers/spaces/src/extension-update-contract.ts:4–17, 262–296, 312–356, 366–375` | New | `isVersionOnlyManifestChange` compares whole normalized JSON, so a signals change is never version-only (good). `isCodeOnlySpaceSharedPackage` and `isSpaceSharedPackageShape` reject packages with `widgetSubscriptions`; add the same rejection for `signals` so they never take the Space-shared fast path. `spaceSharedAuthorityExpansion` only diffs permissions and capabilities and returns `null` for any other change, which fails closed for signals. |
| Project install route | `workers/spaces/src/index.ts:6275–6310` | New | Install validates with a fixed `gatekeeperCapabilities` list (`:6291`) that includes `events.subscribe`. New `signals.publish` / `signals.consume` capabilities must be added deliberately, not inherited. |
| Space-shared capability policy | `workers/spaces/src/shared-extension-package-policy.ts:4,10` | New | Lists `events.subscribe`. Decide explicitly whether Space-shared packages may hold signal capabilities (recommend: consume yes, publish only after slice C). |
| Widget event catalogue | `packages/agent-sdk/src/widget-events.ts:2–8` | New | 17 fixed host event types; `data` is capped at 32 scalar fields (`:41–42`). Useful shape precedent for bounded payloads. |
| Subscriber candidates | `workers/spaces/src/index.ts:5095–5102` → `SpaceDO.ts:6867–6887` | Verified | Returns **candidates only** (comment at `SpaceDO.ts:6885–6886`). |
| Delivery-time reauthorization | `workers/agents/src/do/NaelaoAgentDO.ts:10681–10750` | New (C6) | Rechecks membership, project access, installation status and scope, `events.subscribe` in both permission lists, release version, signature, and artifact SHA before running the handler with a 1 s CPU / 8 KB output budget. |
| Dynamic page routes | `workers/spaces/src/routes/dynamic-pages.ts:68–185`; mounted at `index.ts:486` | Corrected (C4) | Management routes need HMAC plus owner/admin (`:71–145`); public render `:147`; public action `:161`. |
| Page storage | `workers/spaces/src/do/MicroAppDO.ts:150–155` (tables), handlers `:1281–1440` | Verified | `public_page_review_receipts`, `public_page_publications`, `public_page_takedowns`, nonces and rate buckets. Publication identity to reuse: `(spaceId, appId, slug, artifact_sha256)`. |
| Public action write | `MicroAppDO.ts:1391–1437` | Corrected (C7) | Overwrites `gadget_data` at `claims.key` (`:1430`). Not a ledger. |
| Idempotent business actions | `MicroAppDO.ts:164–182` (`gadget_business_action_receipts`, `gadget_business_action_events`) | New | `PRIMARY KEY(action_id, idempotency_key)` and `UNIQUE(action_id, idempotency_key_sha256)` plus `request_sha256`. This is the in-repo pattern for "same key, different payload is rejected". |
| Name collisions | `SpaceDO.ts:1315` (`agent_signal_events`), `:7842` (`/agent-signals`), `:7861–7866` (`/signal-events`); `index.ts:10590–10645` | Verified (C5) | Use the prefix `ext-signals` / table prefix `extension_signal_` everywhere. |
| Aggregate-only precedent | `SpaceDO.ts:7850–7857` (`/agent-analytics`) | New | Existing "pure aggregate, no ids or text" view; a model for public projections. |
| Workflow queue consumer | `workers/workflows/src/queue-consumer.ts:30–105` | Verified | Schema validate → unknown to retry/DLQ → `createWorkflowOnce` with a deterministic id. |
| Queue message schema | `packages/types/src/contracts.ts:103–111` (`EventsQueueMessageSchema`, `EVENTS_QUEUE_TYPES`) | New | Closed discriminated union. Don't add signal payloads to it (§5.3). |
| Realtime broadcast | `workers/ws-gateway/src/index.ts:225–260`; `packages/http/src/realtime.ts:29` | New | Plain-string secret compare, **fails open when the secret is unset** (`:230`), filters only by `spaceId` and sends to every tenant socket when `spaceId` is absent (`:248`). Not a sharing boundary. |
| Naelao plan checkout | `workers/spaces/src/index.ts:772–794` → `workers/billing/src/index.ts:406–407` | Verified | Only `growth` / `business` plans (`:776`). |
| Marketplace licences | `workers/billing/src/marketplace-licenses.ts:249–310` (checkout), `:313+` (`settleMarketplaceLicenseEvent`) | Verified | Lemon Squeezy, USD only, fixed licence; refunds review-only (`:247`). |
| Marketplace catalogue | `workers/marketplace/src/index.ts:150–170` | New | Public, unauthenticated `LIKE` search over published listings (`:160–163`), `install_count` sort. |
| Master-spec domains | D10 `:3740`, D14 `:5183`, D15.M4 `:5628`, D17 `:2112`, D20 `:4096` (all in `docs/specs/naelao-master-spec.md`) | Verified / Corrected (C1) | Integration targets. |

### 2.2 The pattern to copy: candidates then reauthorize

The widget path already separates **resolution** from **authority**:

1. `SpaceDO /widget-event-subscribers` returns candidates scoped by tenant, Space, status `active` and installation scope (`SpaceDO.ts:6876–6887`).
2. `NaelaoAgentDO.deliverWidgetEvent` re-fetches each installation and rejects it unless every check passes again at delivery time (`NaelaoAgentDO.ts:10703–10730`).

Signal subscriptions, queries and replays should follow the same two steps. A stored cursor or subscription row is a candidate; it is never proof of a current grant.

### 2.3 What not to reuse

- `events.subscribe` grants and `widgetSubscriptions` do not imply permission to export data or to receive cross-Space signals.
- `/agent-signals`, `/signal-events` and `agent_signal_events` are internal agent-quality telemetry. Don't export them and don't reuse the names.
- A public page action (`MicroAppDO.ts:1391`) is not a trusted signal publisher and never establishes payment.
- `customer-checkout` and `license-checkout` don't prove an agency can sell its own service with an order, payout and refund ledger. Don't redirect either one and call it done.
- The ws-gateway `/broadcast` path is not a permission boundary (see D20.M3.2 in the master spec).

---

## 3. Core contract

A **signal** is a versioned, intentionally shareable fact or summary. It is not an arbitrary event, a webhook payload, a command, or a row from a source database. Keep three things separate:

1. **Private operational records** (orders, leads, gadget data) that stay where they are.
2. A **host-validated publish request**.
3. The **audience-safe projection** that consumers can see.

### 3.1 Manifest declarations (*proposed*)

```ts
// packages/agent-sdk/src/extensions.ts — new optional field on ExtensionManifest
export interface ExtensionSignalDeclaration {
  schema: string;          // e.g. "naelao.commerce.sales_aggregate" or "pub.<publisherId>.hiring_demand"
  major: number;           // supported major version, integer 1..999
  purpose: string;         // ≤ 200 chars, shown in the owner preview
  audience: "local" | "public";   // org / explicit recipients deferred (§4.2)
}
export interface ExtensionSignalPublish extends ExtensionSignalDeclaration {
  adapter: "commerce_ledger" | "gadget_business_action" | "workflow_output";  // host-owned producer adapters
}
export interface ExtensionSignals {
  publish?: readonly ExtensionSignalPublish[];   // ≤ 16
  consume?: readonly ExtensionSignalDeclaration[]; // ≤ 16
}
// ExtensionManifest { ...; signals?: ExtensionSignals }
```

Validation rules, modelled on `extensions.ts:747–762`:

- `signals.publish` requires `"signals.publish"` in **both** `capabilityRequirements` and `declaredPermissions`; `signals.consume` likewise needs `"signals.consume"`. Fail with `signal_capability_required`.
- Closed field sets (`invalid_signal_field`), schema id regex `^[a-z][a-z0-9_.]{2,127}$`, dedupe on `schema@major` (`duplicate_signal_declaration`).
- Legacy manifests (`"version" in raw`, `extensions.ts:687–690`) reject `signals` (`legacy_extension_signals_require_modular_manifest`), matching how legacy bundles are refused.
- An extension may declare both, either or neither. No ability follows from manifest text, template inheritance, installing an update, or existing `events.subscribe` access.

### 3.2 Canonical form (required because of C3)

- Emit `signals` from the validator as a new object in a fixed key position, with `publish` and `consume` each sorted by `schema@major` and frozen.
- Add a contract test: two semantically equal manifests with different input key order produce the same `digestExtensionManifest` and the same `canonicalExtensionManifestForPublisher` string.
- Add `signals` to the update-contract rejection lists in `extension-update-contract.ts:262–270` and `:366–375`, so signal-bearing packages always go through full owner review.

### 3.3 Schema registry (*proposed*)

- Namespaces: `naelao.*` for platform-owned shared contracts; `pub.<publisherKeyId-prefix>.*` for publisher-owned domain schemas. Tie publisher namespaces to `extensionPublisherKeyId` (`extension-publisher-signatures.ts:38`) so a revoked key also freezes its schemas.
- Each version stores: immutable id, major/minor, SHA-256 digest, bounded typed fields (string enum, integer, bucketed number, ISO week; max 24 fields, no nesting), source requirements (which adapters may produce it), permitted audiences, and a **host-owned projection policy** per audience.
- Prohibited: free-form blobs, nested objects, raw provider data, user-entered text in any public projection.
- Breaking changes need a new major. New fields or a visibility change always go through review before sharing, even within a major.
- Storage: platform D1 (`PLATFORM_DB`), because schemas are cross-Space. Table names `extension_signal_schemas`, `extension_signal_schema_versions`.

### 3.4 Internal envelope (*proposed*)

| Field | Source | Public? |
|---|---|---|
| `signal_id` | host-generated | no |
| `schema`, `major`, `minor` | registry | yes |
| `provenance` | host-assigned: `host_verified_payment`, `host_ledger`, `extension_reported` | yes, as a label |
| `tenant_id`, `space_id`, `installation_id`, `release_version`, `artifact_sha256` | derived from installation (as in `NaelaoAgentDO.ts:10709–10726`) | no |
| `source_ref` | e.g. order id, ledger entry id | no |
| `dedupe_key` | `sha256(schema|space_id|installation_id|source_ref|projection_version)` | no |
| `payload` | bounded, typed, validated against the schema | only the audience projection |
| `consent_generation` | from the consent record at publish time | no |
| `expires_at`, `audit_state` | host | no |

Identity and verified status are assigned by the host, never read from request JSON. A builder's self-reported metric is labelled `extension_reported` and is never shown as a verified payment.

---

## 4. Consent, authorization and privacy

### 4.1 Consent model

- Default: nothing leaves the source Space.
- A Space owner, or a specifically delegated sharing admin (new role grant under D14), opts in per **installation × schema × field projection × audience**.
- The consent UI shows the actual sample projection, who can see it, and whether it is searchable, subscribable, or eligible to trigger a workflow.
- Publishing a page, accepting a template, or accepting an extension update never turns on sales sharing. Listing visibility and sales activity are separate consents.
- Forking or restoring a template copies definitions only. This already matches the marketplace fork (`marketplace/src/index.ts:347–349`, copies artifact and certificate) and should be asserted by test for any new template path (`blueprint-activation.ts`, `instantiateBlueprint` in `packages/agent-sdk/src/blueprint.ts`).
- Storage (*proposed*): `extension_signal_consents` in SpaceDO, with a monotonically increasing `consent_generation` per (installation, schema, audience). Revocation increments it.

### 4.2 Audiences

Start with **local** (same Space, still respecting project and resource scope, so not automatically readable by every bot or member) and **public** (reviewed projection only). Add `org` and explicit recipients only when a pilot needs them.

Apply audience and consumer grants server-side at: publish, query, subscription registration, delivery and replay, and action dispatch. No access through raw database queries, public page JavaScript, forwarded tenant ids, or a cursor captured under an old grant. Cursors are opaque, signed (HMAC with `PLATFORM_SECRET`, as public action tokens are in `MicroAppDO.ts:1394–1395`), and carry the consumer grant generation; a mismatch returns `signal_cursor_stale`.

### 4.3 Public projection rules

- Public listings may link to a deliberately published page (`/p/:spaceId/:appId/:slug`).
- Public sales activity starts as coarse **category × ISO week** aggregates with threshold suppression, not a receipt feed.
- Strip buyer identifiers, order ids, exact amounts and times, notes, addresses and free text.
- Store-level sales metrics stay off at first. Prevent overlapping filters that reveal sparse activity (fixed filter allowlist, no arbitrary date ranges) and withhold small cohorts even when an owner opts in. *Proposed* defaults: k ≥ 10 orders and ≥ 3 distinct Spaces per published cell; amounts as bands.
- Review identifier combinations for re-identification rather than calling a removed name "anonymous".
- Buyer-data policy is explicit and selectable before scope expands.

### 4.4 Existing public metrics

`install_count` per listing is already public (C11). Decide whether a storefront listing created from a fork inherits that counter; recommend it does not, because install counts of a single-seller storefront can reveal sales volume. Owner decision **OD-3**.

### 4.5 Revocation, uninstall, takedown, erasure

- Deny fresh queries and deliveries immediately at the authority check (bump `consent_generation`).
- Purge the public index and invalidate cache epochs.
- Fence queued and redelivered work by active release (as `NaelaoAgentDO.ts:10726`) and consent generation.
- Publisher key revocation (`applyPublisherKeyRegistry`, `extension-release-trust.ts:23`) stops new publishes from that key's releases and hides its `pub.*` projections.
- Page takedown (`public_page_takedowns`, `MicroAppDO.ts:153`) removes linked listings from discovery.
- Data erasure: hook into the existing `data.erasure` queue workflow (`queue-consumer.ts:60–63`) and product-user erasure (`SpaceDO.ts:6855`).
- No retroactive republication on re-enable or rollback. Audit publication, access changes and retractions without copying private payloads. Tell owners that revocation stops future access but can't erase copies people already saved.

---

## 5. Host flow and delivery

### 5.1 Publish path

1. The source fact is committed where it belongs (for example the commerce ledger). In the **same SQLite transaction** inside the owning Durable Object, append a row to an outbox `extension_signal_outbox(dedupe_key UNIQUE, request_sha256, ...)`, mirroring `gadget_business_action_events` (`MicroAppDO.ts:169–175`). Where a transaction isn't possible, reconcile from the canonical committed event with the same stable key.
2. A host-internal endpoint (`POST /internal/spaces/:spaceId/ext-signals/publish`, `requireInternalHmac`) verifies installation identity, active scope and release, trusted publisher release, schema and approved fields, audience, consent generation, provenance, and quota. Source ids are derived from the installation, so one extension can't publish as another. Consent is rechecked immediately before the projection becomes visible.
3. Only minimized projections are written to a separate query index (§5.2). Consumer queries never join to source records.

### 5.2 Storage (*proposed* first implementation)

- **Authority and outbox at the source:** SpaceDO / MicroAppDO SQLite.
- **Indexed public projections and delivery receipts:** `PLATFORM_DB` tables `extension_signal_projections` (indexed by `schema, major, audience, week_bucket`) and `extension_signal_deliveries`.
- Before every response, validate against live authority, or a fail-closed equivalent fenced by consent generation.
- Bounded cursor pagination (page size ≤ 50), fixed filter allowlists, public search fields separated from private metadata.

### 5.3 Queues

- Add a **dedicated** queue (`naelao-extension-signals` + DLQ) with its own Zod schema next to `EventsQueueMessageSchema` in `packages/types/src/contracts.ts`, carrying only `{ dedupe_key, space_id, tenant_id }`. The consumer loads the payload from the outbox; this follows D20.M2.2's "message carries an id only" rule and avoids secrets or payloads in queue bodies.
- Don't extend the existing events union (`contracts.ts:103`) and don't route payloads through `broadcastSpaceEvent`.
- Use `dedupe_key`, not `message.id`, as the effect key. `message.id` is only stable for redelivery of the same message (C8).
- Adopt `packages/idempotency` (`withIdempotency`) for the consumer, which is also D20 ordered-work item 4.
- Consumer contract per D20.M4.1: validate, idempotent effect, ack/retry, DLQ recorded to `platform_failures`.

### 5.4 Surfaces (*proposed*)

| Surface | Route / API | Notes |
|---|---|---|
| Host SDK | `ctx.signals.publish(schema, payload, { sourceRef })` | Available only to adapters listed in `signals.publish[].adapter`. |
| Schema discovery | `GET /ext-signals/schemas` | Lists schemas the caller's installation may consume. |
| Query | `GET /spaces/:spaceId/ext-signals/query?schema=&major=&cursor=` | Ship first. |
| Subscription | `POST /spaces/:spaceId/ext-signals/subscriptions` | Ship second, one internal subscriber type only. Stable `delivery_id`, checkpoint cursor. |

Delivery is at least once and designed for a single effect: a unique `(source, event, projection)` key plus one receipt per `(subscription, delivery_id)`. Retry with backoff, dead-letter recoverable failures, and recheck current grants on replay (§2.2). A changed payload under an existing key is rejected (`signal_dedupe_conflict`), as `request_sha256` does for business actions. No global ordering promise; corrections and late events are explicit records with `supersedes`.

### 5.5 Subscriber safety

- Start with host-routed subscribers only, no arbitrary external URLs. `packages/webhooks` stays unused here until D20.M2 is fixed.
- Pass a safe typed payload, or a reference reauthorized at read time.
- Per-installation and per-Space limits on publish, query, storage and fan-out (*proposed*: 1,000 publishes/day/installation; 10 subscriptions/installation).
- Cap trigger depth and prevent loops, consistent with Ruling R-D10-6 (bot chains depth ≤ 3).
- Treat signal content as data, never instructions.
- A subscription wakes a bot or workflow only if separately configured, and grants no tool, spend, message or approval authority. Don't start a model run per raw event by default.

---

## 6. Reference journey: AI services storefront

### 6.1 Listing and discovery

A builder forks AI Services (new template), adds a clipping offer, and publishes a dynamic page through the review-receipt path (`POST /spaces/:spaceId/apps/:appId/pages` then `/pages/publish`, `dynamic-pages.ts:84–130`). The operator opts into **storefront discovery**, separately from sales sharing. A discovery microapp in another Space finds the public listing without the source extension sharing its records.

Open question for discovery: reuse the marketplace catalogue (`workers/marketplace`, public `LIKE` search) or a new projection index. Recommendation: a signal projection of schema `naelao.storefront.listing`, so storefronts don't need to become marketplace listings with certificates and licences. Owner decision **OD-2**.

### 6.2 Managed commerce (separate dependency, D10)

- Start with a sandbox payment adapter and one fixed-price offer.
- A click starts checkout; it does not confirm a sale. Public page actions can't be the checkout trigger until R-D15-2 (append-only) is implemented (C7).
- Verified server-side settlement updates one order and starts fulfilment once under existing action gates. `settleMarketplaceLicenseEvent` (`marketplace-licenses.ts:313`) shows a usable validation shape (provider, metadata, amount, currency, provider event id) but writes licence tables; build a parallel service-order ledger.
- A refund or reversal updates the order and produces a correction to eligible aggregates. It doesn't re-run fulfilment or count a second purchase. The licence path's review-only refund policy (C9) is not reusable.
- Buyer identity, receipt, amount, fees and payouts stay in the private ledger.
- Before live sales, test seller onboarding, actual provider support for a multi-seller model (the only integrated provider at the pin is Lemon Squeezy, single store id), refunds and chargebacks, payout, fee disclosure and reconciliation.

### 6.3 Sharing on and off

With sales sharing on, a second Space's discovery microapp sees a bounded aggregate once enough synthetic activity exists. With sharing off, it still sees the separately published listing but no sales activity. A third-party recruitment extension can later register `pub.<key>.hiring_demand` and feed a different analytics extension without a Naelao-built recruitment app.

---

## 7. Smallest useful implementation

Each slice lists the files it would touch (*proposed*; nothing has been changed).

### A. Contract and consent

- `packages/agent-sdk/src/extensions.ts`: types, `allowed` set at `:692`, parser after `:762`, canonical ordering.
- `workers/spaces/src/extension-activation-summary.ts`: `signals_publish`, `signals_consume`.
- `workers/spaces/src/extension-update-contract.ts`: add `signals` to `:262–270` and `:366–375`.
- `workers/spaces/src/index.ts:6291` and `shared-extension-package-policy.ts`: capability admission.
- New: schema registry tables, consent table, owner preview UI, publication/query audit.
- Legacy extensions behave unchanged. Upgrades and template installs never activate sharing. Default off, no live spend.

### B. Two-Space storefront proof

- Prerequisite: R-D15-2 append-only public action submissions (`MicroAppDO.ts:1430`).
- New AI Services reference template beside `packages/agent-sdk/src/templates/reference-spaces.ts`.
- Publish one storefront page through the normal review path.
- Sandbox or synthetic settled orders for one reviewed aggregate schema; a separate discovery microapp searches and reads across two Spaces.
- A second publisher or fixture uses the same schema, so discovery isn't coupled to one template.
- Remove the opt-in and verify the result disappears. No payout, public launch or live charges.

### C. One internal subscriber and reliability

- Dedicated queue and consumer (§5.3), delivery receipts, reauthorization modelled on `deliverWidgetEvent`.
- Deliver one safe signal to an explicitly authorized workflow or bot with a model-free receipt.
- Prove replay, duplicate delivery, owner revocation during queue lag, out-of-order settlement and refund, and expiry, with no duplicate order, action or notification.
- Only then consider streaming, more audiences, webhooks or more sectors. Promoting managed checkout to production is a separate review.

---

## 8. Acceptance evidence

### 8.1 Unit and contract (extend existing suites)

| Test | Suite to extend |
|---|---|
| Strict parsing, unknown field, missing capability, legacy manifest rejects `signals`, digest stable under key reorder | `packages/agent-sdk/src/extensions.test.ts` (and the D17.E1.a fuzz) |
| Signed payload unchanged by key order | tests for `extension-publisher-signatures.ts` |
| Signals change is never version-only; Space-shared fast path refuses signal packages | `workers/spaces/src/extension-update-contract.test.ts` |
| Activation summary lists signals | new `extension-activation-summary.test.ts` (closes a gap the master spec names) |
| Revoked publisher key hides `pub.*` projections | `workers/spaces/src/extension-release-trust.test.ts` |
| New queue schema accepts ids only, rejects payload fields | `tests/contract/queue-messages.contract.test.ts` |
| One receipt for repeated source ids; changed payload under the same key rejected; bounded projections | new outbox tests |
| No new grants on upgrade, fork or restore | `blueprint-activation.test.ts`, marketplace fork test |

### 8.2 Integration

- An unrelated Space and an unapproved consumer can't read private orders or records, subscribe to restricted signals, or claim payment provenance.
- Purpose and permissions survive replay and pagination; a cursor minted before revocation returns `signal_cursor_stale`.
- Suppression tests: sparse cohorts, overlapping filters, exact amount and time exclusion.
- Public page action still can't publish a signal (`workers/spaces/src/do/public-dynamic-pages.test.ts`, `routes/dynamic-pages.test.ts`).

### 8.3 Staging, synthetic data only

Owner publishes a page and opts in; a consumer in a different Space sees only the allowed projection; owner opts out; consumer loses access after refresh and replay. Verify UI, trace, logs and stored records at the same deployed SHA. Separately show that a non-commerce template has no business menu and no sharing. Label local/CI evidence separately from staging-live evidence (`Commit: <sha>  Evidence: mock|local|staging-live`, as in `naelao-master-spec.md:6503`).

### 8.4 Pilot targets (*proposed*, not measured)

- Zero private fields and zero unauthorized deliveries.
- Zero duplicate effects across 100 redeliveries (D20's DEDUPE benchmark runs 100k at T0; reuse its harness).
- p95 discovery query under 300 ms with 100k indexed synthetic public projections and page size 50.
- Revoked data is never served, even while cleanup is still running.
- Record latency, cost, suppression rate and retry backlog before raising limits.

---

## 9. Owner decisions

| ID | Question | Recommendation |
|---|---|---|
| OD-1 | The repo already has Space types (`SpaceTypeRegistryDO`, `space_type_id`). Does "no Space types" mean no *new* taxonomy, or retire the existing one? | No new taxonomy; treat `space_type_id` as the template package id. Retiring it is out of scope. |
| OD-2 | Discovery via the existing marketplace catalogue or a signal projection index? | Signal projection (`naelao.storefront.listing`); keep marketplace for certified, licensed templates. |
| OD-3 | Should storefront listings show `install_count`-style counters? | No, for single-seller storefronts. |
| OD-4 | Who can grant sharing: owner only, or a delegated sharing admin? | Owner only in slices A–B; delegated role in C. |
| OD-5 | Payment provider for managed service checkout. | Decide after the provider-support test in §6.2; not Lemon Squeezy by default. |

## 10. Master-spec placement (*proposed*)

- **D17.E1.i** Signal declarations, schema registry, consent (slice A).
- **D15.M4.6** Storefront listing projection from published pages (slice B).
- **D20.M5** Extension signal queue, outbox, delivery receipts (slice C).
- **D14** Sharing-admin grant and server-side audience checks.
- **D10** Managed service checkout and service-order ledger (separate review).

Keep the existing master-spec wave order unless the owner decides otherwise.

## 11. Out of scope

A social feed, a new Space taxonomy, a Hub framework, exchange of raw customer data, public transaction receipts, automatic purchasing, a paid data marketplace, a new mandatory checkout, outbound customer webhooks for signals, and any change to the existing widget event, agent-signal or plan-checkout paths. The goal is to let independently built extensions share useful, permissioned signals without turning their private data into public infrastructure.

---

## Appendix A. Verification log

All paths relative to the repository root at commit `3f09b06`.

| v1 citation | Result |
|---|---|
| `packages/agent-sdk/src/extensions.ts:197–240` | Verified: `ExtensionWidgetSubscription` `:197`, legacy contract `:199–203`, `ExtensionManifest` `:206–236`, `digestExtensionManifest` `:239–243`. |
| `extensions.ts:692` | Verified: strict `allowed` key set. |
| `extensions.ts:747–762` | Verified: `widgetSubscriptions` parser requiring `events.subscribe`. |
| `workers/spaces/src/index.ts:5095` | Verified: `POST /internal/spaces/:spaceId/widget-event-subscribers`. |
| `workers/spaces/src/do/SpaceDO.ts:6867` | Verified: DO handler for the same; candidates only. |
| `workers/spaces/src/routes/dynamic-pages.ts:68–189` | Corrected to `:68–185` (file length 185). |
| `workers/spaces/src/do/MicroAppDO.ts` | Verified: page tables `:150–155`, handlers `:1281–1440`. |
| `SpaceDO.ts:7840–7870` | Verified: `/agent-signals` `:7842`, `/signal-events` `:7861`, `:7864`. |
| `workers/workflows/src/queue-consumer.ts:30–105` | Verified. |
| `workers/spaces/src/index.ts:772` | Verified: `POST /spaces/:spaceId/customer-checkout`, plans `growth`/`business`. |
| `workers/billing/src/marketplace-licenses.ts:249–320` | Verified: licence checkout `:249–310`; settlement begins `:313`. |
| D17, D20, D14, D10 | Verified at `naelao-master-spec.md:2112, 4096, 5183, 3740`. |
| D23 for public pages | Corrected: D23 is marketing sites; dynamic pages are D15.M4 (`:5628`). |
