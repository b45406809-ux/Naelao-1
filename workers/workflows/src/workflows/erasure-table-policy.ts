/**
 * Erasure policy for D1 tables that the Space list and the tenant statements in
 * `erasure-cleanup.ts` do not delete by a plain scope key. Each entry says why the table is
 * kept or how it is handled. Rulings and their costs are recorded in
 * docs/quality/erasure-table-classification-2026-12-13.md.
 *
 * - `retain_billing`: billing, usage, meter, quote or refund record; kept under the billing
 *   retention policy, like `invoices` and `usage_events`.
 * - `retain_audit`: audit, security or lifecycle receipt; kept under the audit policy, like
 *   `audit_log`.
 * - `provider_fence`: tracks an external provider resource or pending external work; kept until
 *   the owning reconciler confirms the provider side is gone, then removed by that reconciler.
 * - `explicit_delete`: deleted by a dedicated statement in `erasure-cleanup.ts` (conditional on a
 *   fence or scoped by a key other than space_id/tenant_id). Tests check the statement exists.
 * - `owning_worker_erasure`: deleted by the worker that owns the data, called from the erasure
 *   workflow (`eraseNaelaoEmailForOrg` → email worker `/internal/v1/erasure/org`).
 */
export type ErasureTablePolicy = "retain_billing" | "retain_audit" | "provider_fence" | "explicit_delete" | "owning_worker_erasure";

export const ERASURE_TABLE_POLICY: Readonly<Record<string, ErasureTablePolicy>> = {
  // Billing records.
  assistant_higgsfield_estimates: "retain_billing",
  billing_plan_purchase_receipts: "retain_billing",
  billing_shadow_decisions: "retain_billing",
  kb_website_refresh_usage_outbox: "retain_billing",
  managed_service_agentmail_usage_snapshots: "retain_billing",
  managed_service_cost_budget_alerts: "retain_billing",
  managed_service_cost_budgets: "retain_billing",
  managed_service_credit_reservations: "retain_billing",
  managed_service_meter_deliveries: "retain_billing",
  managed_service_meter_outbox: "retain_billing",
  managed_service_operation_quotes: "retain_billing",
  managed_service_operations: "retain_billing",
  managed_service_payer_mandates: "retain_billing",
  managed_service_provider_cost_observations: "retain_billing",
  managed_service_provider_cost_receipts: "retain_billing",
  managed_service_reconciliation_findings: "retain_billing",
  managed_service_subscription_charges: "retain_billing",
  managed_service_subscription_notices: "retain_billing",
  managed_service_subscriptions: "retain_billing",
  marketplace_license_refund_cases: "retain_billing",
  marketplace_template_subscription_refund_cases: "retain_billing",
  sandbox_agent37_usage_snapshots: "retain_billing",
  sandbox_billing_reconciliations: "retain_billing",
  sandbox_provider_cost_receipts: "retain_billing",
  usage_quota_daily: "retain_billing",
  usage_quota_hourly: "retain_billing",
  // Audit and security receipts.
  assistant_channel_member_access_audit: "retain_audit",
  assistant_channel_member_contact_audit: "retain_audit",
  assistant_channel_member_route_selection_audit: "retain_audit",
  assistant_channel_member_route_use_audit: "retain_audit",
  assistant_channel_member_routing_mode_audit: "retain_audit",
  kb_external_publication_events: "retain_audit",
  kb_external_publication_tombstones: "retain_audit",
  managed_execution_approvals: "retain_audit",
  managed_service_owner_links: "retain_audit",
  modal_sandbox_operation_events: "retain_audit",
  project_main_private_state_manifest_audit: "retain_audit",
  project_main_restart_recipe_audit: "retain_audit",
  project_main_runtime_profile_audit: "retain_audit",
  sandbox_provider_deletion_manual_receipts: "retain_audit",
  sidecar_runtime_execution_profile_audit: "retain_audit",
  space_business_role_reviews: "retain_audit",
  workspace_erasure_backup_exports: "retain_audit",
  workspace_erasure_tombstones: "retain_audit",
  // External provider resources and pending external work.
  agentport_naelao_email_tenants: "provider_fence",
  agentport_userport_connector_bindings: "provider_fence",
  assistant_higgsfield_accounts: "provider_fence",
  assistant_higgsfield_requests: "provider_fence",
  extension_provider_cleanup_operations: "provider_fence",
  extension_provider_revocation_outcomes: "provider_fence",
  kb_document_deletion_operations: "provider_fence",
  managed_naelao_email_tenants: "provider_fence",
  managed_service_accounts: "provider_fence",
  modal_sandbox_operations: "provider_fence",
  project_main_private_state_backups: "provider_fence",
  project_main_runtime_registry: "provider_fence",
  provisioner_cleanup_outbox: "provider_fence",
  sandbox_agentport_operations: "provider_fence",
  sandbox_agentport_shares: "provider_fence",
  sandbox_artifact_transfers: "provider_fence",
  sandbox_provider_deletion_operations: "provider_fence",
  workspace_browser_profile_registry: "provider_fence",
  workspace_browser_session_registry: "provider_fence",
  workspace_runtime_registry: "provider_fence",
  workspace_runtime_snapshot_retention: "provider_fence",
  // Deleted by dedicated statements in erasure-cleanup.ts.
  agentport_organizations: "explicit_delete",
  sandbox_computers: "explicit_delete",
  sandbox_filesystems: "explicit_delete",
  account_deletions: "explicit_delete",
  data_export_jobs: "explicit_delete",
  account_usage_windows: "explicit_delete",
  credit_settings: "explicit_delete",
  credit_account_settings: "explicit_delete",
  published_pages: "explicit_delete",
  partner_releases: "explicit_delete",
  partner_accounts: "explicit_delete",
  partner_clients: "explicit_delete",
  partner_client_alerts: "explicit_delete",
  // Deleted by their owning worker during organization erasure.
  nemail_tenants: "owning_worker_erasure",
};

/** Tables deleted by `tenant_id = ?` during organization erasure (no space_id, or not Space-owned). */
export const TENANT_ERASURE_TABLES = [
  "night_learning_cases", "night_learning_settings", "night_learning_tips",
  "public_api_chats",
  "public_api_runs",
  "billing_dunning_outbox", "builder_password_reset_email_outbox", "dunning_notification_attempts",
  "notification_delivery_attempts", "product_account_security_outbox", "product_auth_email_outbox",
  "sandbox_allocation_reconciliation_receipts", "space_action_limits", "space_action_limit_revisions", "notification_kind_preferences", "public_api_key_usage", "public_api_keys",
] as const;
