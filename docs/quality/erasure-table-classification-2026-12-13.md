# Erasure table classification — 2026-12-13 (decision 6, proposal for owner review)

**Status: applied 2026-12-14 with the rulings below** (owner instruction 2026-12-13: rule rather than wait). Earlier status was: proposed, not applied. Source deletion lists (`SPACE_ERASURE_TABLES` and the org
erasure statements in `workers/workflows/src/workflows/erasure-cleanup.ts`) and the test sets in
`tests/unit/data-erasure-records.test.ts` are unchanged. The categories were inferred from each
table's migration CREATE/ALTER statements and header comments by read-only review. The master
spec has no per-table erasure or retention rule for these tables, so the retention policy for the
billing, audit and provider-fence groups must be confirmed by the owner before any deletion or
retention change is made.

## Categories

- **DELETE_PERSONAL** — personal data; deleted on erasure.
- **DELETE_OPERATIONAL** — no personal data and no retention duty; deleted on erasure.
- **RETAIN_BILLING** — billing, usage, meter, ledger, cost or refund record; kept under the billing retention policy.
- **RETAIN_AUDIT_OR_SECURITY** — audit, security, consent or lifecycle receipt; kept under the audit/security policy.
- **TOMBSTONE_PROVIDER_FENCE** — kept until an external provider deletion is confirmed, then deleted.
- **REVIEW** — cannot be decided from the code; needs owner input.

## Classification (103 tables)

Confidence is the reviewer's; "medium" and "low" rows need owner confirmation before use.

### DELETE_PERSONAL
agentport_organizations (medium), assistant_channel_member_access, assistant_channel_member_contact_challenges,
assistant_channel_member_contacts, assistant_channel_member_customer_test_challenges,
assistant_channel_member_customer_test_sessions, assistant_channel_member_route_selections (medium),
builder_password_reset_email_outbox, dunning_notification_attempts (medium), managed_service_accounts (medium),
managed_service_model_results, nemail_tenants (medium), notification_preferences, product_auth_email_outbox,
space_department_leads (medium), space_member_invitation_email_outbox, space_member_invitations (medium),
managed_naelao_email_tenants (**conflict**: the key envelope is a provider API credential, so this may belong to the fence group)

### RETAIN_AUDIT_OR_SECURITY
assistant_channel_member_access_audit, assistant_channel_member_contact_audit,
assistant_channel_member_route_selection_audit, assistant_channel_member_route_use_audit (medium; also serves owner-visible last use),
assistant_channel_member_routing_mode_audit, kb_external_publication_events, kb_external_publication_tombstones (medium),
managed_execution_approvals (medium), managed_service_owner_links (medium), modal_sandbox_operation_events (medium),
project_main_private_state_manifest_audit, project_main_restart_recipe_audit, project_main_runtime_profile_audit,
sandbox_provider_deletion_manual_receipts (medium), sidecar_runtime_execution_profile_audit,
space_business_role_reviews (medium), workspace_erasure_tombstones (medium)

### RETAIN_BILLING
assistant_higgsfield_estimates (low; quote record), billing_plan_purchase_receipts, billing_shadow_decisions (medium), kb_website_refresh_usage_outbox (medium),
managed_service_agentmail_usage_snapshots (medium), managed_service_cost_budget_alerts (medium),
managed_service_cost_budgets (medium), managed_service_credit_reservations, managed_service_meter_deliveries (medium),
managed_service_meter_outbox (medium), managed_service_operation_quotes (medium), managed_service_operations (medium;
`request_json` may hold user input), managed_service_payer_mandates (medium), managed_service_provider_cost_observations,
managed_service_provider_cost_receipts, managed_service_subscription_charges, managed_service_subscription_notices (medium),
managed_service_subscriptions, sandbox_agent37_usage_snapshots, sandbox_billing_reconciliations,
sandbox_provider_cost_receipts, usage_quota_daily, usage_quota_hourly, marketplace_license_refund_cases,
marketplace_template_subscription_refund_cases

Note: several RETAIN_BILLING rows hold user identifiers (for example `payer_id`, `originator_user_id`,
`acknowledged_by_user_id`). Retaining them is a policy decision, not a classification error.

### TOMBSTONE_PROVIDER_FENCE
agentport_naelao_email_tenants (medium), agentport_userport_connector_bindings (medium), assistant_higgsfield_accounts (medium),
assistant_higgsfield_requests (medium; `result_ciphertext` holds generated media), extension_provider_cleanup_operations,
extension_provider_revocation_outcomes, modal_sandbox_operations (medium), project_main_private_state_backups (medium),
project_main_runtime_registry (medium), sandbox_agentport_operations (medium), sandbox_agentport_shares (medium),
sandbox_computers (medium), sandbox_provider_deletion_operations, workspace_browser_profile_registry (medium),
workspace_browser_session_registry (medium), workspace_runtime_registry (medium), workspace_runtime_snapshot_retention

### DELETE_OPERATIONAL
assistant_agentport_event_routes (medium), assistant_agentport_thread_event_routes (medium),
assistant_telnyx_extension_stream_sessions (medium), extension_resource_jobs (medium), kb_document_deletion_operations (medium),
kb_document_idempotency_requests, kb_search_cache_freshness, kb_source_refresh_operations (medium),
kb_source_refresh_schedules (medium), kb_website_crawl_operations (medium), kb_website_crawl_pages (medium),
managed_service_cost_budget_alert_deliveries (medium), managed_service_cost_budget_email_deliveries (medium),
notification_delivery_attempts (medium), product_account_security_outbox, project_main_private_state_manifests (medium),
project_main_restart_recipe_sets, project_main_runtime_profiles, sandbox_allocation_reconciliation_receipts,
sandbox_filesystems, sidecar_runtime_execution_profiles, space_chat_retention (medium)

### REVIEW (owner input needed)
- billing_dunning_outbox — `payload_json` schema is not defined in its migration; sent rows are delivered outbox rows.
- sandbox_artifact_transfers — `request_json` and `receipt_json` content is not defined in SQL; `indeterminate` status exists.
- workspace_erasure_backup_exports — kept until product or legal sets a backup-evidence retention rule.
- managed_service_reconciliation_findings — mixes operational inventory findings, billing cost discrepancies and acknowledgement audit; no retention rule.

## Conflicts and owner questions

1. Which retention period applies to RETAIN_BILLING and RETAIN_AUDIT rows that hold user identifiers?
2. `managed_naelao_email_tenants` and `agentport_naelao_email_tenants`: is the sealed provider key a fence (delete after provider confirmation) or personal data?
3. `assistant_higgsfield_requests.result_ciphertext`: generated media is personal content; is it fenced by the provider or deleted at erasure?
4. The four REVIEW tables above.

## Blocked

Applying this classification to the deletion lists and the test sets requires the owner's answers to questions 1–4. Until then the two classification tests in `data-erasure-records.test.ts` remain failing, and they are not to be loosened. The BYO connection test also remains open: `eraseOrgOperationalRecords` keeps a connection while its provider deletion is unconfirmed (its credential is wiped), which conflicts with the test's expectation of removal in the same call. This is an owner decision, not a 503/500 fault.

## Rulings applied (2026-12-14)

Code: `workers/workflows/src/workflows/erasure-table-policy.ts` (retained, fenced and explicitly deleted tables) and the
Space list / tenant statements in `erasure-cleanup.ts`. Test: `tests/unit/data-erasure-records.test.ts` "deletes every
delete-classified table and never deletes a retained one" records the SQL erasure issues and checks both directions.

- Ruling: Q1 — RETAIN_BILLING and RETAIN_AUDIT rows keep their user identifiers under the same retention as the tables
  already retained (`invoices`, `usage_events`, `audit_log`); account erasure does not shorten that period — this matches
  the existing treatment of financial and audit records — cost if wrong: identifiers persist until a retention schedule
  is set; adding one later is a scheduled delete, no data is lost now.
- Ruling: Q2 — `managed_naelao_email_tenants` and `agentport_naelao_email_tenants` are provider fences (sealed provider
  key, removed once the provider tenant is closed) — a deleted row would lose the only handle for closing the provider
  tenant — cost if wrong: the sealed key outlives erasure until the provider reconciler runs.
- Ruling: Q3 — `assistant_higgsfield_requests` stays a provider fence; its generated-media ciphertext is removed with the
  row by the provider reconciler — the row is the handle for provider-side deletion — cost if wrong: generated media
  persists encrypted until reconciliation.
- Ruling: Q4 — `billing_dunning_outbox` is deleted with the tenant (delivery outbox; the invoice is retained);
  `sandbox_artifact_transfers` is a provider fence (indeterminate external transfers must reconcile first);
  `workspace_erasure_backup_exports` is retained as erasure evidence; `managed_service_reconciliation_findings` is
  retained as a billing record — cost if wrong: one list entry each.
- Ruling: `managed_service_accounts` is a provider fence, not DELETE_PERSONAL — retained `managed_service_operations`
  and fenced `assistant_higgsfield_accounts` reference it by foreign key, so it cannot be deleted first — cost if wrong:
  account metadata persists until provider closure.
- Ruling: `kb_document_deletion_operations` is a provider fence — pending rows carry Knowledge cleanup the scheduled
  reconciler resumes; completed rows are deleted by the existing explicit statement — cost if wrong: none beyond
  pending-row lifetime.
- Ruling: deleting `assistant_telnyx_extension_stream_sessions` cascades to `assistant_telnyx_extension_audio_usage`
  (declared ON DELETE CASCADE); billed usage is retained in `usage_events` — cost if wrong: per-session audio usage
  detail is lost after erasure.
- Ruling: BYO connection test — a `retained` provider deletion (no provider identity, nothing to delete) is terminal
  for the connection as it already was for the allocation, so tenant erasure removes the connection; a `pending`
  deletion still keeps the connection and its sealed credential (new regression test) — cost if wrong: none; the
  previous rule kept such connections forever.
- Ruling: `sandbox_usage_events` is deleted at tenant erasure (kept, with joins cleared, at Space erasure) — settled
  charges remain in `usage_events` and `invoices` — cost if wrong: provider meter detail behind a settled charge is not
  available for a dispute raised after erasure.
- `nemail_tenants` (Naelao Email) had no erasure path (D-064); fixed: the email worker erases it during organization erasure (`owning_worker_erasure`).

- Ruling (2026-12-31): `credit_topups` and `credit_plan_months` are retained at tenant erasure, like `invoices` — they record money paid and the allowance it was spent against — cost if wrong: an organisation id and amounts outlive the account.
