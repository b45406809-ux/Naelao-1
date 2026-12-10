# Naelao SOC 2 readiness and queued product decisions

Status: owner-directed documentation, 2026-12-10. The [master spec](naelao-master-spec.md) governs wave order, acceptance, and authorization; the [implementation queue](../operations/implementation-queue.md) records progress. This addendum is not a new wave, a rollout instruction, or evidence that the controls or queued features already work.

## SOC 2 readiness

### Scope and commercial gate

- Prepare now, using existing tooling. Start with the hosted Naelao service an enterprise buyer would use and the production systems and processes that support it. Inventory the selected bots, tool connectors, identity, storage, audit trail and inference vendors; document what is in scope, excluded, or handled by a subservice organization. Choose Security first; add Availability, Confidentiality, Processing Integrity, or Privacy only where buyer commitments and the independent auditor warrant them. Confirm final scope with the auditor.
- Start audit procurement when a credible enterprise opportunity makes it worthwhile. Ask whether it needs a Type 2 report or can accept Type 1 and a dated Type 2 plan. Type 1 is point-in-time design; Type 2 also examines operating effectiveness over an agreed period. There is no requirement in this plan to buy Type 1 first or a compliance platform. No audit, paid software, vendor outreach, procurement or spend is authorized here. Do not claim attestation until an independent licensed CPA firm has issued the report for this scope.
- Cloudflare's own [SOC 2 report](https://www.cloudflare.com/trust-hub/compliance-resources/soc-2/) helps assess infrastructure controls for the in-scope services; it is not Naelao's report. Record the controls Naelao and customers still operate. Use the [AICPA SOC suite](https://www.aicpa-cima.com/resources/landing/system-and-organization-controls-soc-suite-of-services) for terminology.

### Control evidence and acceptance

The [evidence inventory](../quality/soc2-evidence-inventory.md) records the source-backed baseline and gaps.

1. **Inventory and data flows:** document where tenant files, chat and prompts, connector credentials, usage and audit records are processed and stored, including subprocessors and inference routing. Record owner, sensitivity, access, retention and deletion responsibilities. Capture deletion/restore evidence with synthetic records; handle backup retention and deletion limitations explicitly.
2. **Access and tenant isolation:** make staff and production access individual, MFA-protected, least-privilege and reviewable. Prove Space/tenant isolation, scoped bot and worker actions, revocable connector grants and approvals on sensitive effects. For each approved fixture, show the principal, bot, Space, operation, decision and outcome; prove a denied or revoked operation made no downstream change. Never log credentials, full customer prompts or other unnecessary private payloads.
3. **Change and incident management:** preserve reviewed commits, required check outcomes, exact deploy revisions and rollback evidence. Define an incident owner, triage, escalation and customer-communication procedures; run a tabletop. Demonstrate a controlled backup restore and record elapsed time and what was recovered. Inventory vendors and retain their applicable assurance documents and responsibility notes.
4. **Evidence review:** reuse existing quality and operational registers; map each control to an owner, test/evidence pointer, collection cadence and gap. Keep policy/design evidence separate from operating evidence and local/staging evidence separate from production proof. Agree the observation window with the auditor before relying on it. Record gaps and owners; evidence presence alone does not close controls or change live test permissions.

## Waiting proposals and UI follow-ups

### Batch approval after Rehearse

Proposal only. Present an approvable batch of concrete effects, destinations/recipients, payload bounds, cost and expiry. Bind the approval to the plan revision and validate scope server-side at execution. Use idempotent checkpoints, reconcile uncertain effects, and obtain a new approval only for the changed/out-of-scope portion; unchanged approved steps may continue if still safe and independent. Expected examples: same-plan retry cannot double-send; changing recipient, amount or expiry blocks the affected action until approved. This does not relax existing effects or budget gates.

### SkillOpt-style skill improvement

Proposal only. Opt in per bot or Space. Candidate changes are bounded, versioned edits to skills from redacted traces and explicit user corrections. Compare baseline and candidate on paired fixtures with the same model and a held-out set; enforce cost caps, owner review and rollback. No RL training, access expansion, cross-tenant sharing, or transfer of customer traces in this proposal.

### Calls

Proposal only under D13/Twilio gates. Separate owner-private voice and verified owner access, public business inbound, and separately approved outbound. The target is a short two-way outbound call with a confirmed recipient and purpose, clear AI disclosure and scoped replies. Keep one-way scripted alerts as a distinct option. Higher tiers may add stable business lines, receptionist flows, hours, human transfer and greater caps. Internal bot coordination uses messages, not carrier calls. Do not claim the current scripted outbound path already listens for answers.

- A caller holds briefly while a separate authenticated owner-only leg asks one specific question; prefer private app voice/push, and only use a separately opted-in call to a verified owner destination. No accidental conference, original caller audio in owner records, or owner audio/context in the caller leg. Relay only the approved answer; time-limit the consult (proposed 20–30 seconds), cancel on disconnect and support a callback or explicit human transfer.
- Reserve worst-case spend for both legs before dialing. Account separately for carrier time, overlapping hold, model/media and optional extras; cap per call, line, tenant, destination and concurrency. Include idle limits, replay/uncertain-result reconciliation, nuisance-call handling and a fast stop.
- An outside caller is not the owner. Caller ID is not authentication. Allow only line/tenant-scoped functions (for example, FAQ, message or bounded appointment request), not owner tools, arbitrary transfer or queue edits. Keep minimal receipts and scoped summaries by default. Any recording or full transcript requires separate opt-in, notice, permissions and retention policy; private consult data must never enter the caller's record. Prove two-way, consult isolation, timeout, abuse budgets, unauthorized-actor denial and charging in approved cases only. This does not authorize any live calls or provisioning.

### Live Plan and active UI verification

- **D10.M9.3 model estimates:** one canvas in the chatroom, chat alongside. Open the model/effort selector as a dismissible component on that canvas, not a new canvas, permanent tab, old composer or permanent header control. Share the selected model/effort and pricing state; show recent actual average, labeled catalog estimate and honest missing-data states. On the enabled desktop/mobile route, open, select and close without losing the chat or unsent draft. Classic fallback evidence does not close the active route. Existing tabs used for navigation are not being removed.
- **D10.M2.2.d text dictation:** check independently from voice calls. Verify intended availability on Live Plan, attributed to the actual chat and actor if supported; otherwise record the scope/coverage gap. A classic composer test is not live-route acceptance.
- **Logo-only cold boot and route splash:** the light, centered blue Origami Cloud and Naelao wordmark were verified on signed-in desktop. The full-screen fallback still showed a thin progress bar. Remove it on that branded fallback only, not on unrelated inline loaders; preserve an accessible loading status. Verify desktop and mobile cold boot and delayed route transitions. This remains open, not included in the completed sidebar patch.
- **Hire and avatars:** retain one Bot/Project record and one final create step after review, with no caller-supplied kind/layout required on the ordinary Product path; preserve verified template/import/legacy contracts only where real consumers need them. Origami Drop is the one picker family. Signed-in desktop staging verified single immediate sidebar insertion, a persisted default Origami avatar and two no-reload saves, with the last selection surviving reload at `e39e91a0`; do not re-queue that patch. Remaining acceptance includes phone and ordinary Space member who owns their Bot (and denial for an unrelated member; keep established admin/transfer behavior). Do not mark those roles or surfaces verified from owner desktop evidence.

### Staging E2E operating guard

Reuse one approved staging-only identity for repeat UI tests, with the actual journey verifying which role it needs. The isolated product-owner Space is not evidence of platform-owner access. Avoid new accounts and email verification on routine runs, do not bypass verification or auth controls, and do not put credentials in the repo. If a route genuinely requires a verified identity, record that specific blocker. Use actual signed-in UI for applicable journeys, with synthetic fixtures and no inference for avatar/sidebar checks. D-047 owner-chat live inference remains separately gated on the exact staging revision, approved owner session, server-side binding, and the current shared $2 NQA02 spend/holds/reservation rules in §§15.5 and 22.4. Unknown headroom means no paid request.

### Already filed or superseded

- The [Extension Signals proposal](naelao-extension-signals.md) is filed once, docs only. The D15.M4.3/R-D15-2 prerequisite remains; do not merge the separate managed-checkout work into it.
- The [Execution Ladder specification](naelao-execution-ladder-spec.md) and master §0.1 are the target authorities. Kitesurf, Browser Run Chromium and Cloudflare Containers stay in that order as applicable; browser-only use does not wake a container. The previous managed Agent37/Notte and shared external Space computer proposal is superseded, not a fallback to implement. Keep current-state/BYO evidence and do not delete adapters or infer the missing companion review.
- The existing master-spec-first supervision schedule is operational, not a repository feature. Future continuation reads the repo instead of pasting this material back into the session; W1/D08.8 and other existing acceptance gates remain where the master spec puts them.
