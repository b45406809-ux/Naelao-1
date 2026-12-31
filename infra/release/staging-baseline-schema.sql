-- Staging D1 schema (no table data), read 2026-12-31 with every migration up to and including:
-- last-applied: 0379_space_default_languages.sql
-- D21-07: the schema test applies later migrations on top of this and compares with a fresh build.
CREATE TABLE account_deletions (
  product_space_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled','running','cancelled','completed')),
  requested_at TEXT NOT NULL,
  execute_after TEXT NOT NULL,
  next_attempt_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  PRIMARY KEY (product_space_id, end_user_id)
);
CREATE TABLE active_sessions (
  id TEXT PRIMARY KEY,                       -- session_id
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  end_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',     -- 'active', 'idle', 'ended'
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  metadata_json TEXT
);
CREATE TABLE agent_email_addresses (
  address_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, space_id, agent_id)
);
CREATE TABLE agentport_account_dependencies (
  tenant_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  depends_on_account_id TEXT NOT NULL,
  dependency_type TEXT NOT NULL CHECK (dependency_type IN ('provisioning','authentication','billing','recovery','runtime')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, account_id, depends_on_account_id, dependency_type),
  CHECK (account_id != depends_on_account_id),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id),
  FOREIGN KEY (depends_on_account_id) REFERENCES agentport_accounts(id)
);
CREATE TABLE agentport_account_grants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, account_id, agent_id),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id),
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id)
);
CREATE TABLE agentport_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  account_model TEXT NOT NULL CHECK (account_model IN ('agent_native','user_parent','agentport_parent','delegated')),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('individual','organization','agentport','provider')),
  owner_id TEXT NOT NULL,
  parent_account_id TEXT,
  external_account_id TEXT,
  credential_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended','revoked','failed')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (service_id) REFERENCES agentport_services(id),
  FOREIGN KEY (parent_account_id) REFERENCES agentport_accounts(id)
);
CREATE TABLE "agentport_action_receipts" (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  account_id TEXT,
  channel_id TEXT,
  action TEXT NOT NULL,
  resource_ref TEXT,
  authorization_ref TEXT,
  provider_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('allowed','denied','pending_approval','succeeded','failed','uncertain','reversed')),
  reason_code TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  previous_hash TEXT,
  receipt_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id)
);
CREATE TABLE agentport_activity_leases (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  consumer_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'event_consumer' CHECK (purpose = 'event_consumer'),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, subscription_id, consumer_id),
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id),
  FOREIGN KEY (subscription_id) REFERENCES agentport_event_subscriptions(id)
);
CREATE TABLE agentport_agents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  host_platform TEXT NOT NULL,
  host_space_id TEXT,
  runtime TEXT,
  public_key_set TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, host_resource_id TEXT,
  UNIQUE (tenant_id, host_platform, host_space_id, id)
);
CREATE TABLE agentport_api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('individual','organization','platform')),
  owner_id TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE agentport_apps (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('individual','organization','agentport')),
  owner_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  agent_id TEXT REFERENCES agentport_agents(id),
  billing_mode TEXT NOT NULL CHECK (billing_mode IN ('managed','byok','customer')),
  monthly_budget_micros INTEGER NOT NULL CHECK (monthly_budget_micros >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE agentport_auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_started_ms INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE agentport_capability_handles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  account_id TEXT,
  authorization_mode TEXT NOT NULL CHECK (authorization_mode IN ('managed','byok','customer_oauth')),
  provisioning_phase TEXT NOT NULL CHECK (provisioning_phase IN ('build_time','runtime')),
  status TEXT NOT NULL CHECK (status IN ('active','authorization_required','provider_approval_required','adapter_unavailable','owner_approval_required','revoked')),
  readiness_status TEXT NOT NULL CHECK (readiness_status IN ('active','authorization_required','provider_approval_required','adapter_unavailable')),
  per_customer_limit INTEGER CHECK (per_customer_limit IS NULL OR per_customer_limit >= 0),
  monthly_budget_micros INTEGER CHECK (monthly_budget_micros IS NULL OR monthly_budget_micros >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (app_id) REFERENCES agentport_apps(id),
  FOREIGN KEY (service_id) REFERENCES agentport_services(id),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id)
);
CREATE TABLE agentport_channel_message_refs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  provider_message_id TEXT,
  idempotency_key TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  sender_id TEXT,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('owner','delegate','external','provider')),
  trust_level TEXT NOT NULL CHECK (trust_level IN ('verified','unverified')),
  status TEXT NOT NULL CHECK (status IN ('received','queued','sent','failed')),
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL, sender_principal_id TEXT,
  UNIQUE (tenant_id,channel_id,provider_message_id),
  UNIQUE (tenant_id,channel_id,idempotency_key),
  FOREIGN KEY (channel_id) REFERENCES agentport_channels(id),
  FOREIGN KEY (thread_id) REFERENCES agentport_threads(id)
);
CREATE TABLE agentport_channels (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  provider_channel_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  trust_policy_json TEXT NOT NULL DEFAULT '{"publicReplies":false,"publicMemoryUpdates":false,"commandMode":"owner_only","authenticationMode":"basic"}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, service_id, provider_channel_id),
  FOREIGN KEY (service_id) REFERENCES agentport_services(id),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id)
);
CREATE TABLE agentport_developers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES agentport_organizations(id),
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner','admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  token_version INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE agentport_email_accounts (
  account_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  inbound_webhook_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, nemail_inbox_id TEXT, nemail_webhook_id TEXT, webhook_secret_ciphertext TEXT, webhook_secret_iv TEXT,
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id) ON DELETE CASCADE
);
CREATE TABLE agentport_email_sends (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('sending','sent','indeterminate')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, account_id, idempotency_key),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id) ON DELETE CASCADE
);
CREATE TABLE agentport_event_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','delivered','dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  claim_owner TEXT,
  claim_expires_at TEXT,
  available_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, event_id, subscription_id),
  FOREIGN KEY (event_id) REFERENCES agentport_events(id),
  FOREIGN KEY (subscription_id) REFERENCES agentport_event_subscriptions(id),
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id)
);
CREATE TABLE agentport_event_notifications (
  delivery_id TEXT PRIMARY KEY REFERENCES agentport_event_deliveries(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  lease_expires_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE agentport_event_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  account_id TEXT,
  event_type TEXT NOT NULL,
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('webhook','poll','naelao','mcp')),
  consumer_group TEXT,
  routing_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, agent_id, service_id, event_type, consumer_group),
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id),
  FOREIGN KEY (service_id) REFERENCES agentport_services(id),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id)
);
CREATE TABLE agentport_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  account_id TEXT,
  provider_event_id TEXT,
  event_type TEXT NOT NULL,
  thread_ref TEXT,
  payload_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','delivered','dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, service_id, provider_event_id),
  FOREIGN KEY (service_id) REFERENCES agentport_services(id),
  FOREIGN KEY (account_id) REFERENCES agentport_accounts(id)
);
CREATE TABLE agentport_identity_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  public_jwk_json TEXT NOT NULL,
  private_key_ciphertext TEXT NOT NULL,
  private_key_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','rotated','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id),
  UNIQUE (tenant_id,agent_id,id)
);
CREATE TABLE agentport_issued_credentials (
  jti TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  reason_code TEXT,
  FOREIGN KEY (agent_id) REFERENCES agentport_agents(id)
);
CREATE TABLE agentport_naelao_email_tenants (
  tenant_id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL UNIQUE,
  key_ciphertext TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE agentport_oauth_clients (
  client_id TEXT PRIMARY KEY,
  owner_tenant_id TEXT NOT NULL,
  owner_developer_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (owner_tenant_id) REFERENCES agentport_organizations(id),
  FOREIGN KEY (owner_developer_id) REFERENCES agentport_developers(id)
);
CREATE TABLE agentport_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  developer_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (client_id) REFERENCES agentport_oauth_clients(client_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES agentport_organizations(id),
  FOREIGN KEY (developer_id) REFERENCES agentport_developers(id)
);
CREATE TABLE agentport_oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  developer_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by_hash TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (client_id) REFERENCES agentport_oauth_clients(client_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES agentport_organizations(id),
  FOREIGN KEY (developer_id) REFERENCES agentport_developers(id)
);
CREATE TABLE agentport_oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  developer_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (client_id) REFERENCES agentport_oauth_clients(client_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES agentport_organizations(id),
  FOREIGN KEY (developer_id) REFERENCES agentport_developers(id)
);
CREATE TABLE agentport_organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_developer_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, org_id TEXT REFERENCES orgs(id));
CREATE TABLE agentport_principals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  principal_type TEXT NOT NULL CHECK (principal_type IN ('individual','organization','platform')),
  external_id TEXT NOT NULL,
  verification_level TEXT NOT NULL DEFAULT 'unverified',
  verification_issuer TEXT,
  verification_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, principal_type, external_id)
);
CREATE TABLE agentport_provider_auth (
  tenant_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  auth_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, service_id),
  FOREIGN KEY (service_id) REFERENCES agentport_services(id) ON DELETE CASCADE
);
CREATE TABLE agentport_service_manifests (
  tenant_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  provisioning_json TEXT NOT NULL DEFAULT '{}',
  capability_schemas_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id,service_id),
  FOREIGN KEY (service_id) REFERENCES agentport_services(id)
);
CREATE TABLE agentport_services (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  service_type TEXT NOT NULL CHECK (service_type IN ('api','mcp','a2a','channel','managed')),
  endpoint TEXT,
  account_models_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  events_json TEXT NOT NULL DEFAULT '[]',
  billing_json TEXT NOT NULL DEFAULT '{}',
  connection_purpose TEXT NOT NULL CHECK (connection_purpose IN ('user_delegation','agent_resource','parent_provisioning')),
  partnership_status TEXT NOT NULL DEFAULT 'unaffiliated' CHECK (partnership_status IN ('unaffiliated','approved','restricted','unavailable')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','retired')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, name)
);
CREATE TABLE agentport_threads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  provider_thread_id TEXT NOT NULL,
  participants_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  session_binding_json TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','closed')),
  last_message_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id,channel_id,provider_thread_id),
  FOREIGN KEY (channel_id) REFERENCES agentport_channels(id)
);
CREATE TABLE agentport_trusted_senders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  provider_sender_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','delegate')),
  principal_id TEXT NOT NULL,
  authentication_mode TEXT NOT NULL DEFAULT 'basic' CHECK (authentication_mode IN ('basic','stepup','strict')),
  allowed_actions_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id,channel_id,provider_sender_id),
  FOREIGN KEY (channel_id) REFERENCES agentport_channels(id)
);
CREATE TABLE agentport_usage_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  capability_handle_id TEXT NOT NULL,
  customer_ref_hash TEXT,
  idempotency_key TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reported_cost_micros INTEGER NOT NULL DEFAULT 0 CHECK (reported_cost_micros >= 0),
  period_month TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id,capability_handle_id,idempotency_key),
  FOREIGN KEY (app_id) REFERENCES agentport_apps(id),
  FOREIGN KEY (capability_handle_id) REFERENCES agentport_capability_handles(id)
);
CREATE TABLE agentport_userport_connector_bindings (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  alias_id TEXT NOT NULL,
  server_id TEXT NOT NULL,
  owner_link_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('direct','composio','pipedream')),
  provider_connection_sha256 TEXT NOT NULL CHECK (length(provider_connection_sha256)=64),
  service_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  host_resource_id TEXT NOT NULL,
  tool_actions_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','revoked','sync_required')),
  previous_account_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY (tenant_id, space_id, alias_id),
  UNIQUE (tenant_id, account_id)
);
CREATE TABLE agi_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT,
  goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- 'pending', 'planning', 'running', 'completed', 'failed', 'cancelled'
  token_budget INTEGER NOT NULL DEFAULT 50000,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  depth_limit INTEGER NOT NULL DEFAULT 3,
  result_json TEXT,
  error TEXT,
  cancelled_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE agi_subtasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  parent_id TEXT,
  description TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',   -- 'pending', 'running', 'completed', 'failed'
  agent_session_id TEXT,
  result TEXT,
  error TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (run_id) REFERENCES agi_runs (id) ON DELETE CASCADE
);
CREATE TABLE api_keys (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  key_prefix   TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT '[]',
  last_used_at TEXT,
  expires_at   TEXT,
  revoked_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  created_by   TEXT
);
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  run_id TEXT,
  name TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT NOT NULL,                      -- full R2 object key
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE assistant_active_voice_endpoints (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
 project_key TEXT NOT NULL, user_id TEXT NOT NULL, agent_name TEXT NOT NULL,
 connection_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,project_key,user_id)
);
CREATE TABLE assistant_agentmail_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  assistant_identity_id TEXT NOT NULL,
  agentport_agent_id TEXT NOT NULL,
  agentport_account_id TEXT,
  owner_user_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('naelao_managed','user_connected')),
  pod_id TEXT,
  inbox_id TEXT NOT NULL,
  email_address TEXT NOT NULL,
  credential_ciphertext TEXT,
  credential_iv TEXT,
  agentmail_webhook_id TEXT,
  agentmail_webhook_secret_ciphertext TEXT,
  agentmail_webhook_secret_iv TEXT,
  agentport_subscription_id TEXT,
  agentport_webhook_secret_ciphertext TEXT,
  agentport_webhook_secret_iv TEXT,
  status TEXT NOT NULL CHECK(status IN ('provisioning','active','billing_hold','retirement_review_required','retired','failed')),
  activated_at TEXT,
  next_billing_at TEXT,
  retire_after TEXT,
  delete_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(delete_at_period_end IN (0,1)),
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, provider_region TEXT CHECK(provider_region IS NULL OR provider_region IN ('us','eu')));
CREATE TABLE assistant_agentmail_event_receipts (
  account_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  message_ref TEXT,
  thread_ref TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','queued','failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id,event_id)
);
CREATE TABLE assistant_agentmail_operations (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assistant_identity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('provision','renew','switch','retire')),
  status TEXT NOT NULL CHECK(status IN ('pending','running','complete','held','failed')),
  attempt INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  error_code TEXT,
  result_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_agentmail_pods (
  tenant_id TEXT PRIMARY KEY,
  pod_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('active','failed','suspended')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_agentmail_sends (
  connection_id TEXT NOT NULL,
  idempotency_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('sending','sent','indeterminate')),
  provider_message_id TEXT,
  first_attempt_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(connection_id,idempotency_hash)
);
CREATE TABLE assistant_agentport_event_receipts (
  delivery_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','queued','failed')),
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_agentport_event_routes (
  account_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  subscription_id TEXT NOT NULL,
  agentport_agent_id TEXT NOT NULL,
  agentport_account_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  naelao_agent_id TEXT NOT NULL,
  wake_enabled INTEGER NOT NULL DEFAULT 1 CHECK(wake_enabled IN (0,1)),
  route_revision INTEGER NOT NULL DEFAULT 1 CHECK(route_revision > 0),
  status TEXT NOT NULL CHECK(status IN ('active','revoked')),
  selected_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY(account_id) REFERENCES assistant_agentmail_accounts(id)
);
CREATE TABLE assistant_agentport_event_runs (
  delivery_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  agent_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  thread_ref TEXT NOT NULL,
  data_ref TEXT NOT NULL,
  session_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','running','accepted','failed')),
  lease_until TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, target_assistant_id TEXT, target_route_revision INTEGER, target_route_kind TEXT, target_route_key_sha256 TEXT);
CREATE TABLE assistant_agentport_thread_event_routes (
  account_id TEXT NOT NULL REFERENCES assistant_agentmail_accounts(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  thread_ref_sha256 TEXT NOT NULL CHECK(length(thread_ref_sha256)=64 AND thread_ref_sha256 NOT GLOB '*[^a-f0-9]*'),
  subscription_id TEXT NOT NULL,
  agentport_agent_id TEXT NOT NULL,
  agentport_account_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  naelao_agent_id TEXT NOT NULL,
  wake_enabled INTEGER NOT NULL DEFAULT 1 CHECK(wake_enabled IN (0,1)),
  route_revision INTEGER NOT NULL DEFAULT 1 CHECK(route_revision>0),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
  selected_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY(account_id,thread_ref_sha256)
);
CREATE TABLE assistant_approval_decisions (
 token_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, space_id TEXT NOT NULL,
 approval_id TEXT NOT NULL, request_hash TEXT NOT NULL, user_id TEXT NOT NULL,
 channel TEXT NOT NULL, contact TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('approve','reject')),
 status TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','applying','applied','held')),
 expires_at INTEGER NOT NULL
);
CREATE TABLE assistant_channel_conversations (
 identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL, session_id TEXT NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(identity_id,user_id)
);
CREATE TABLE assistant_channel_member_access (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  project_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('enabled', 'suspended', 'revoked')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  granted_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, channel, user_id, project_id)
);
CREATE TABLE assistant_channel_member_access_audit (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  project_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('enabled', 'suspended', 'revoked')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  actor_user_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE assistant_channel_member_contact_audit (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('verified', 'replaced', 'revoked')),
  actor_user_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE TABLE assistant_channel_member_contact_challenges (
  challenge_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  sender_key TEXT,
  consumed_event_id TEXT
);
CREATE TABLE assistant_channel_member_contacts (
  contact_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'replaced', 'revoked')),
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_channel_member_customer_test_challenges (
  challenge_hash TEXT PRIMARY KEY,
  test_session_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  package_version TEXT NOT NULL,
  handler_sha256 TEXT NOT NULL CHECK (length(handler_sha256) = 64),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_event_key TEXT
);
CREATE TABLE assistant_channel_member_customer_test_events (
  event_key TEXT PRIMARY KEY,
  test_session_id TEXT NOT NULL,
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE assistant_channel_member_customer_test_sessions (
  test_session_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  package_version TEXT NOT NULL,
  handler_sha256 TEXT NOT NULL CHECK (length(handler_sha256) = 64),
  status TEXT NOT NULL CHECK (status IN ('active', 'exited', 'expired', 'revoked')),
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT,
  ended_reason TEXT CHECK (ended_reason IS NULL OR ended_reason IN ('member_exit', 'member_revoked', 'access_changed', 'expired')),
  started_event_key TEXT NOT NULL,
  ended_event_key TEXT
);
CREATE TABLE assistant_channel_member_route_selection_audit (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL CHECK (action IN ('selected', 'cleared')),
  command_event_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE TABLE assistant_channel_member_route_selections (
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  selected_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_command_event_id TEXT NOT NULL,
  PRIMARY KEY (channel, provider_route_key, sender_key)
);
CREATE TABLE assistant_channel_member_route_use_audit (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  project_id TEXT NOT NULL DEFAULT '',
  contact_id TEXT NOT NULL,
  provider_route_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  provider_event_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('dispatching', 'dispatched', 'unknown', 'rejected')),
  occurred_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_channel_member_routing_mode_audit (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'whatsapp'),
  mode TEXT NOT NULL CHECK (mode IN ('customer_service_only', 'staff_and_customers')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  actor_user_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE TABLE assistant_command_tokens (
 token_hash TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE assistant_communication_aliases (
 address_hash TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE
);
CREATE TABLE assistant_communication_commands (
 id TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL UNIQUE REFERENCES assistant_communication_messages(id) ON DELETE CASCADE, controller_user_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', approved_at TEXT, run_id TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE assistant_communication_controllers (
 identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL, verified_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active', PRIMARY KEY(identity_id,user_id,channel)
);
CREATE TABLE assistant_communication_identities (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
 project_id TEXT, scope_key TEXT NOT NULL, owner_user_id TEXT NOT NULL,
 email_provider TEXT NOT NULL DEFAULT 'cloudflare', email_address TEXT, address_hash TEXT UNIQUE,
 email_status TEXT NOT NULL DEFAULT 'pending', status TEXT NOT NULL DEFAULT 'active',
 autonomy_json TEXT NOT NULL DEFAULT '{"mode":"approve","recipients":[],"dailySendLimit":20}',
 created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(tenant_id,space_id,scope_key)
);
CREATE TABLE assistant_communication_messages (
 id TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 provider_message_id TEXT, direction TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'email',
 sender TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', thread_id TEXT,
 status TEXT NOT NULL, body_key TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
 approved_by TEXT, provider_result_id TEXT, error_code TEXT,
 UNIQUE(identity_id,provider_message_id)
);
CREATE TABLE assistant_delivery_preferences (
 identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL, policy_json TEXT NOT NULL, PRIMARY KEY(identity_id,user_id)
);
CREATE TABLE assistant_delivery_receipts (
 identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL, event_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('sending','delivered','held','deferred')),
 channel TEXT, message_key TEXT, created_at INTEGER NOT NULL, attempted_at INTEGER, last_checked_at INTEGER, PRIMARY KEY(identity_id,user_id,event_id)
);
CREATE TABLE assistant_email_send_ledger (
  identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES assistant_communication_messages(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  backend TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('dispatching','sent','rejected','unknown')),
  provider_message_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (identity_id, message_id),
  UNIQUE (identity_id, idempotency_key)
);
CREATE TABLE assistant_higgsfield_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  assistant_identity_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  credential_ciphertext TEXT NOT NULL,
  credential_iv TEXT NOT NULL,
  credential_fingerprint TEXT NOT NULL CHECK(length(credential_fingerprint)=64),
  status TEXT NOT NULL CHECK(status IN ('active','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(id) REFERENCES managed_service_accounts(id)
);
CREATE TABLE assistant_higgsfield_estimates (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  owner_user_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  amount_usd TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(account_id) REFERENCES assistant_higgsfield_accounts(id)
);
CREATE TABLE assistant_higgsfield_requests (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  owner_user_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  idempotency_hash TEXT NOT NULL CHECK(length(idempotency_hash)=64),
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  estimate_id TEXT NOT NULL,
  estimated_usd TEXT NOT NULL,
  credential_fingerprint TEXT NOT NULL CHECK(length(credential_fingerprint)=64),
  provider_request_id TEXT,
  provider_status_url TEXT,
  provider_cancel_url TEXT,
  provider_status TEXT NOT NULL CHECK(provider_status IN ('submitting','unknown','queued','in_progress','completed','failed','nsfw','canceled','deleted')),
  provider_expires_at TEXT,
  result_ciphertext TEXT,
  result_iv TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id,idempotency_hash),
  UNIQUE(account_id,provider_request_id),
  FOREIGN KEY(operation_id) REFERENCES managed_service_operations(operation_id),
  FOREIGN KEY(account_id) REFERENCES assistant_higgsfield_accounts(id),
  FOREIGN KEY(estimate_id) REFERENCES assistant_higgsfield_estimates(id)
);
CREATE TABLE assistant_live_call_attempts (
 call_sid TEXT PRIMARY KEY,
 binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
 attempts INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL
);
CREATE TABLE assistant_live_calls (
 id TEXT PRIMARY KEY,
 binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
 tenant_id TEXT NOT NULL,
 space_id TEXT NOT NULL,
 project_id TEXT,
 user_id TEXT NOT NULL,
 caller_role TEXT NOT NULL,
 session_id TEXT NOT NULL,
 code_hash TEXT NOT NULL,
 call_sid TEXT,
 status TEXT NOT NULL CHECK(status IN ('armed','connected','ended','revoked')),
 expires_at INTEGER NOT NULL,
 deadline INTEGER,
 created_at INTEGER NOT NULL
, reserved_credits INTEGER NOT NULL DEFAULT 0 CHECK(reserved_credits>=0), managed_price_version TEXT, managed_reservation_status TEXT NOT NULL DEFAULT 'none'
  CHECK(managed_reservation_status IN ('none','pending','held','release_pending','released','settled')), managed_reservation_attempts INTEGER NOT NULL DEFAULT 0
  CHECK(managed_reservation_attempts >= 0), managed_reservation_last_error TEXT, managed_reservation_updated_at INTEGER);
CREATE TABLE assistant_mail_ingress_usage (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,day TEXT NOT NULL,bytes INTEGER NOT NULL,messages INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,day)
);
CREATE TABLE assistant_managed_phone_rentals (
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  billing_period TEXT NOT NULL CHECK(billing_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  workflow_id TEXT NOT NULL UNIQUE,
  credits INTEGER NOT NULL CHECK(credits>0),
  status TEXT NOT NULL CHECK(status IN ('pending','running','paid','held')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  lease_until INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL, price_version TEXT,
  PRIMARY KEY(binding_id,billing_period)
);
CREATE TABLE assistant_managed_telnyx_message_costs (
  provider_message_id TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK(direction='inbound'),
  sender TEXT NOT NULL,
  carrier_reservation_id TEXT NOT NULL UNIQUE,
  reserved_credits INTEGER NOT NULL CHECK(reserved_credits>0),
  status TEXT NOT NULL CHECK(status IN ('pending','running','observed','held','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  lease_until INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL
, price_version TEXT);
CREATE TABLE assistant_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE assistant_phone_actions (
 id TEXT PRIMARY KEY, binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id),
 actor_id TEXT NOT NULL, kind TEXT NOT NULL, recipient TEXT NOT NULL,
 body_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', approved_by TEXT,
 provider_sid TEXT UNIQUE, error_code TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, carrier_reservation_id TEXT, managed_price_version TEXT, managed_reserved_credits INTEGER
  CHECK(managed_reserved_credits IS NULL OR managed_reserved_credits >= 0));
CREATE TABLE assistant_phone_bindings (
 id TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id),
 payer TEXT NOT NULL CHECK(payer IN ('byo','managed')), provider_account_sid TEXT NOT NULL,
 provider_number_sid TEXT, phone_number TEXT, country_code TEXT,
 capabilities_json TEXT NOT NULL DEFAULT '{}', previous_callbacks_json TEXT NOT NULL DEFAULT '{}',
 status TEXT NOT NULL DEFAULT 'configuring', policy_json TEXT NOT NULL,
 monthly_cost_minor INTEGER, currency TEXT NOT NULL DEFAULT 'USD',
 created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, purpose TEXT NOT NULL DEFAULT 'assistant' CHECK(purpose IN ('assistant','extension')), provider TEXT NOT NULL DEFAULT 'twilio'
  CHECK(provider IN ('twilio','telnyx')), managed_price_version TEXT, managed_rental_credits_per_month INTEGER
  CHECK(managed_rental_credits_per_month IS NULL OR managed_rental_credits_per_month > 0), managed_sms_credits_per_segment INTEGER
  CHECK(managed_sms_credits_per_segment IS NULL OR managed_sms_credits_per_segment > 0), managed_call_credits_per_minute INTEGER
  CHECK(managed_call_credits_per_minute IS NULL OR managed_call_credits_per_minute > 0));
CREATE TABLE assistant_phone_events (
 id TEXT PRIMARY KEY, binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id),
 kind TEXT NOT NULL, sender TEXT NOT NULL, status TEXT NOT NULL,
 body_key TEXT, action_id TEXT REFERENCES assistant_phone_actions(id),
 duration_seconds INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, extension_installation_id TEXT, handler_sha256 TEXT, settings_revision INTEGER
  CHECK(settings_revision IS NULL OR settings_revision >= 0), settings_pinned INTEGER NOT NULL DEFAULT 0
  CHECK(settings_pinned IN (0,1)));
CREATE TABLE assistant_phone_extension_handlers (
 binding_id TEXT PRIMARY KEY REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
 installation_id TEXT NOT NULL, handler_sha256 TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','active')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE assistant_phone_ingress_usage (
 binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id), day TEXT NOT NULL,
 messages INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(binding_id,day)
);
CREATE TABLE assistant_phone_quotes (
 id TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 payer TEXT NOT NULL, provider_account_sid TEXT NOT NULL, phone_number TEXT NOT NULL,
 country_code TEXT NOT NULL, monthly_cost_minor INTEGER NOT NULL, inbound_rate_minor INTEGER NOT NULL,
 quoted_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'quoted', expires_at TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
, provider TEXT NOT NULL DEFAULT 'twilio'
  CHECK(provider IN ('twilio','telnyx')), upfront_cost_minor INTEGER NOT NULL DEFAULT 0 CHECK(upfront_cost_minor>=0), currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency='USD'));
CREATE TABLE assistant_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_sms_suppressions (
  sender_number TEXT NOT NULL,
  recipient_number TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (sender_number, recipient_number)
);
CREATE TABLE assistant_telnyx_cost_polls (
  action_id TEXT PRIMARY KEY REFERENCES assistant_phone_actions(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','running','observed','held','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  lease_until INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE assistant_telnyx_extension_audio_usage (
  session_id TEXT NOT NULL REFERENCES assistant_telnyx_extension_stream_sessions(session_id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 100),
  record_json TEXT NOT NULL CHECK(length(record_json)<=16384),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(session_id,request_id)
);
CREATE TABLE assistant_telnyx_extension_calls (
  call_control_id TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  caller TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('answering','processing','gathering','finishing','ended','indeterminate')),
  turn_count INTEGER NOT NULL DEFAULT 0 CHECK(turn_count BETWEEN 0 AND 20),
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  duration_seconds INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
, extension_installation_id TEXT, handler_sha256 TEXT, settings_revision INTEGER
  CHECK(settings_revision IS NULL OR settings_revision >= 0), settings_pinned INTEGER NOT NULL DEFAULT 0
  CHECK(settings_pinned IN (0,1)), extension_voice_profile_id TEXT NOT NULL DEFAULT 'economy-eve'
  CHECK(extension_voice_profile_id IN ('economy-eve','economy-ara','economy-rex','economy-sal','economy-leo')));
CREATE TABLE assistant_telnyx_extension_stream_sessions (
  session_id TEXT PRIMARY KEY CHECK(length(session_id) BETWEEN 16 AND 80),
  call_ref TEXT NOT NULL UNIQUE CHECK(length(call_ref)=37 AND substr(call_ref,1,5)='call_'),
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  call_control_id TEXT NOT NULL UNIQUE REFERENCES assistant_telnyx_extension_calls(call_control_id) ON DELETE CASCADE,
  extension_installation_id TEXT NOT NULL,
  handler_sha256 TEXT NOT NULL CHECK(length(handler_sha256)=64),
  settings_revision INTEGER CHECK(settings_revision IS NULL OR settings_revision>=0),
  consent_state TEXT NOT NULL CHECK(consent_state IN ('pending','granted','denied','revoked')),
  state TEXT NOT NULL CHECK(state IN ('consent_pending','ready','claimed','active','ended','indeterminate')),
  media_ticket_sha256 TEXT CHECK(media_ticket_sha256 IS NULL OR length(media_ticket_sha256)=64),
  ticket_expires_at INTEGER,
  ticket_claimed_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, last_transcript_sequence INTEGER NOT NULL DEFAULT -1 CHECK(last_transcript_sequence BETWEEN -1 AND 1000000), extension_voice_profile_id TEXT NOT NULL DEFAULT 'economy-eve'
  CHECK(extension_voice_profile_id IN ('economy-eve','economy-ara','economy-rex','economy-sal','economy-leo')),
  CHECK(ticket_expires_at IS NULL OR ticket_expires_at<=expires_at)
);
CREATE TABLE assistant_telnyx_ingress_receipts (
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('claimed','completed','indeterminate')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(binding_id,event_id)
);
CREATE TABLE assistant_telnyx_live_calls (
  call_control_id TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  live_call_id TEXT NOT NULL REFERENCES assistant_live_calls(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('answering','gathering','streaming','ended','indeterminate')),
  reserved_credits INTEGER NOT NULL DEFAULT 0 CHECK(reserved_credits>=0),
  stream_claimed INTEGER NOT NULL DEFAULT 0 CHECK(stream_claimed IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
, duration_seconds INTEGER, settled_credits INTEGER);
CREATE TABLE assistant_telnyx_number_order_operations (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
  quote_id TEXT NOT NULL UNIQUE REFERENCES assistant_phone_quotes(id),
  binding_id TEXT NOT NULL UNIQUE REFERENCES assistant_phone_bindings(id),
  provider_account_ref TEXT NOT NULL,
  customer_reference TEXT NOT NULL UNIQUE,
  phone_number TEXT NOT NULL,
  country_code TEXT NOT NULL,
  upfront_cost_minor INTEGER NOT NULL CHECK(upfront_cost_minor>=0),
  monthly_cost_minor INTEGER NOT NULL CHECK(monthly_cost_minor>=0),
  currency TEXT NOT NULL CHECK(currency='USD'),
  status TEXT NOT NULL CHECK(status IN ('prepared','submitting','uncertain','pending','succeeded','failed')),
  provider_order_id TEXT,
  provider_number_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, reconcile_attempts INTEGER NOT NULL DEFAULT 0 CHECK(reconcile_attempts>=0), next_reconcile_at TEXT, lease_until TEXT, last_reconciled_at TEXT);
CREATE TABLE assistant_telnyx_number_release_operations (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  provider_account_fingerprint TEXT NOT NULL CHECK(length(provider_account_fingerprint)=64),
  provider_number_id TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  prior_binding_status TEXT NOT NULL CHECK(prior_binding_status IN ('active','billing_hold','indeterminate')),
  status TEXT NOT NULL CHECK(status IN ('submitting','uncertain','released','failed')),
  reconcile_attempts INTEGER NOT NULL DEFAULT 0 CHECK(reconcile_attempts>=0),
  next_reconcile_at TEXT,
  lease_until TEXT,
  last_error TEXT,
  last_reconciled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE assistant_telnyx_usage_receipts (
  receipt_hash TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL REFERENCES assistant_phone_actions(id) ON DELETE CASCADE,
  provider_message_id TEXT NOT NULL,
  amount TEXT NOT NULL,
  currency TEXT NOT NULL,
  provider_completed_at TEXT NOT NULL,
  observed_at TEXT NOT NULL DEFAULT (datetime('now'))
, managed_charge_credits INTEGER);
CREATE TABLE assistant_telnyx_voice_cost_receipts (
  binding_id TEXT NOT NULL REFERENCES assistant_phone_bindings(id) ON DELETE CASCADE,
  call_leg_id_sha256 TEXT NOT NULL CHECK(length(call_leg_id_sha256)=64),
  call_session_id_sha256 TEXT CHECK(call_session_id_sha256 IS NULL OR length(call_session_id_sha256)=64),
  first_event_id_sha256 TEXT NOT NULL CHECK(length(first_event_id_sha256)=64),
  provider_cost_micros INTEGER NOT NULL CHECK(provider_cost_micros>=0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  billed_duration_seconds INTEGER CHECK(billed_duration_seconds IS NULL OR billed_duration_seconds>=0),
  occurred_at TEXT NOT NULL,
  cost_evidence_sha256 TEXT NOT NULL CHECK(length(cost_evidence_sha256)=64),
  observed_at TEXT NOT NULL, call_control_id_sha256 TEXT
  CHECK(call_control_id_sha256 IS NULL OR length(call_control_id_sha256)=64),
  PRIMARY KEY(binding_id,call_leg_id_sha256),
  UNIQUE(binding_id,first_event_id_sha256)
);
CREATE TABLE assistant_verification_waits (
 id TEXT PRIMARY KEY, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT, actor_id TEXT NOT NULL,
 run_id TEXT NOT NULL, connection_id TEXT NOT NULL, kind TEXT NOT NULL,
 address_hash TEXT NOT NULL, sender_hosts_json TEXT NOT NULL, origins_json TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'waiting', secret_json TEXT, expires_at TEXT NOT NULL,
 message_id TEXT UNIQUE, consumed_action_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
, transport TEXT NOT NULL DEFAULT 'email', phone_binding_id TEXT REFERENCES assistant_phone_bindings(id) ON DELETE SET NULL);
CREATE TABLE assistant_website_mail_aliases (
 identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
 connection_id TEXT NOT NULL, address_hash TEXT NOT NULL UNIQUE, email_address TEXT NOT NULL,
 PRIMARY KEY(identity_id,connection_id)
);
CREATE TABLE attachment_copy_claims (
  destination_key TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE audit_log (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  actor_id     TEXT,
  actor_type   TEXT NOT NULL DEFAULT 'user',
  event_type   TEXT NOT NULL,
  resource_type TEXT,
  resource_id  TEXT,
  event_data   TEXT NOT NULL DEFAULT '{}',
  ip_address   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
, actor_role TEXT, action TEXT NOT NULL DEFAULT 'unknown', metadata_json TEXT NOT NULL DEFAULT '{}', ip TEXT, user_agent TEXT);
CREATE TABLE billing_dunning_outbox (
  workflow_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('lemon_squeezy', 'whop')),
  subscription_id TEXT NOT NULL,
  provider_event_id TEXT,
  provider_updated_at TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'sent')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL,
  lease_until TEXT,
  last_error TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE billing_plan_purchase_receipts (
  provider TEXT NOT NULL CHECK (provider IN ('lemon_squeezy', 'whop')),
  provider_event_id TEXT NOT NULL CHECK (length(trim(provider_event_id)) > 0),
  purchase_scope TEXT NOT NULL CHECK (purchase_scope IN ('platform_plan', 'product_user_plan')),
  org_id TEXT,
  product_id TEXT,
  end_user_id TEXT,
  plan_tier TEXT NOT NULL CHECK (plan_tier IN ('growth', 'business')),
  subscription_id TEXT,
  provider_variant_id TEXT NOT NULL CHECK (length(trim(provider_variant_id)) > 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  provider_event_at TEXT,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (provider, provider_event_id),
  CHECK (
    (purchase_scope = 'platform_plan' AND org_id IS NOT NULL AND product_id IS NULL AND end_user_id IS NULL)
    OR
    (purchase_scope = 'product_user_plan' AND org_id IS NULL AND product_id IS NOT NULL AND end_user_id IS NOT NULL)
  )
);
CREATE TABLE billing_shadow_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  decision_set_json TEXT NOT NULL,
  would_refuse INTEGER NOT NULL CHECK (would_refuse IN (0,1)),
  evaluated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(org_id,space_id,reservation_id)
);
CREATE TABLE blueprint_export_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  artifact_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, request_id TEXT, request_sha256 TEXT);
CREATE TABLE bot_app_grant_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  app_key TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL,
  previous_level TEXT,
  level TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE bot_app_grants (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  app_key TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('no_access', 'asks_first', 'read', 'read_write')),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, app_key, owner_user_id, project_id)
);
CREATE TABLE bot_models (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  model TEXT NOT NULL,
  set_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, project_id)
);
CREATE TABLE bot_telegram_connections (
  bot_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  username TEXT NOT NULL,
  credential_name TEXT NOT NULL,
  webhook_secret_sha256 TEXT NOT NULL,
  link_code_sha256 TEXT,
  link_expires_at INTEGER,
  link_user_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, space_id, project_id)
);
CREATE TABLE builder_api_key_index (
  key_hash   TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  key_id     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE builder_password_reset_email_outbox (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  token_id TEXT NOT NULL UNIQUE,
  recipient_hash TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  active_notification_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'accepted', 'ambiguous', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_token TEXT,
  lease_until TEXT,
  last_error_code TEXT,
  provider_receipt_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT
);
CREATE TABLE builder_password_reset_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  token_hash  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL,
  used_at     TEXT
);
CREATE TABLE capability_nonces (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, nonce_hash)
);
CREATE TABLE channel_attachments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  object_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
, project_id TEXT, installation_id TEXT, provider_connection_id TEXT);
CREATE TABLE channel_links (
  space_id   TEXT NOT NULL,
  tenant_id  TEXT NOT NULL,
  channel    TEXT NOT NULL, -- 'slack' | 'discord' | 'email'
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), project_id TEXT, model_override TEXT, extension_instance_id TEXT, extension_script_sha256 TEXT, member_routing_mode TEXT NOT NULL DEFAULT 'staff_and_customers'
  CHECK (member_routing_mode IN ('customer_service_only', 'staff_and_customers')), member_routing_revision INTEGER NOT NULL DEFAULT 1
  CHECK (member_routing_revision > 0),
  PRIMARY KEY (space_id, channel)
);
CREATE TABLE channel_pairings (
  channel TEXT NOT NULL,
  -- The channel's own id for the thing that was paired: a Telegram chat id, a Slack team id, a
  -- Discord guild id, a WhatsApp sender id.
  external_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  -- Bind to a customer-bot project instead of the Space Assistant, mirroring channel_links.
  project_id TEXT,
  -- Who completed the pairing, so a binding is attributable after the fact.
  paired_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (channel, external_id)
);
CREATE TABLE connector_alias_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  alias_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('created', 'deleted', 'called', 'scope_denied', 'dlp_denied')),
  actor_id TEXT NOT NULL,
  project_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE connector_aliases (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('space_shared','project_bound','user_personal')),
  project_id TEXT,
  user_id TEXT,
  server_id TEXT NOT NULL,
  granted_scopes_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (server_id) REFERENCES mcp_servers(id) ON DELETE CASCADE,
  CHECK ((scope='space_shared' AND project_id IS NULL AND user_id IS NULL)
    OR (scope='project_bound' AND project_id IS NOT NULL AND user_id IS NULL)
    OR (scope='user_personal' AND project_id IS NULL AND user_id IS NOT NULL))
);
CREATE TABLE conversation_access_audit (
  id               TEXT PRIMARY KEY,
  product_space_id TEXT NOT NULL,
  end_user_id      TEXT NOT NULL,
  accessed_by      TEXT NOT NULL, -- the builder-side actor (tenant/user id) who read it
  accessed_at      TEXT NOT NULL DEFAULT (datetime('now')),
  purpose          TEXT
);
CREATE TABLE credit_group_pool_transfers (
  transfer_id TEXT PRIMARY KEY,
  pool_id TEXT NOT NULL REFERENCES credit_group_pools(pool_id),
  credits INTEGER NOT NULL CHECK (credits > 0),
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE credit_group_pools (
  pool_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL UNIQUE,
  host_payer_id TEXT NOT NULL,
  per_caller_cap INTEGER NOT NULL CHECK (per_caller_cap > 0),
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','returning','returned')) DEFAULT 'active',
  created_at TEXT NOT NULL,
  returned_at TEXT
);
CREATE TABLE credit_ledger (
  id TEXT PRIMARY KEY,
  payer_kind TEXT NOT NULL CHECK (payer_kind IN ('space_wallet','group_pool','consumer_credits')),
  payer_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('grant','debit','refund','adjustment','pool_transfer')),
  delta_credits INTEGER NOT NULL CHECK (delta_credits != 0),
  usage_event_id TEXT,
  idempotency_key TEXT NOT NULL,
  related_entry_id TEXT,
  overdraft_allowed INTEGER NOT NULL DEFAULT 0 CHECK (overdraft_allowed IN (0,1)),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), source_kind TEXT
  CHECK (source_kind IS NULL OR source_kind IN ('plan','topup')),
  CHECK ((entry_type IN ('grant','refund') AND delta_credits > 0)
      OR (entry_type='debit' AND delta_credits < 0)
      OR entry_type IN ('adjustment','pool_transfer'))
);
CREATE TABLE credit_ledger_buckets (
  source_entry_id TEXT PRIMARY KEY,
  payer_kind TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('plan','topup')),
  expires_at TEXT,
  balance_credits INTEGER NOT NULL CHECK (balance_credits >= 0),
  created_at TEXT NOT NULL
);
CREATE TABLE credit_ledger_reservation_allocations (
  reservation_id TEXT NOT NULL REFERENCES credit_ledger_reservations(reservation_id),
  position INTEGER NOT NULL,
  source_entry_id TEXT NOT NULL REFERENCES credit_ledger_buckets(source_entry_id),
  credits INTEGER NOT NULL CHECK (credits > 0),
  PRIMARY KEY(reservation_id,position)
);
CREATE TABLE credit_ledger_reservations (
  reservation_id TEXT PRIMARY KEY,
  payer_kind TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK (credits > 0),
  actual_credits INTEGER CHECK (actual_credits IS NULL OR actual_credits BETWEEN 0 AND credits),
  status TEXT NOT NULL CHECK (status IN ('held','settled','released','expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, group_id TEXT, caller_id TEXT);
CREATE TABLE credit_ledger_snapshots (
  payer_kind TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  balance_credits INTEGER NOT NULL DEFAULT 0,
  last_entry_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (payer_kind,payer_id)
);
CREATE TABLE credit_wallet_daily_draw_receipts (
  payer_kind TEXT NOT NULL CHECK (payer_kind IN ('space_wallet','group_pool','consumer_credits')),
  payer_id TEXT NOT NULL,
  utc_day TEXT NOT NULL,
  usage_count INTEGER NOT NULL CHECK (usage_count > 0),
  charge_micros INTEGER NOT NULL CHECK (charge_micros >= 0),
  wallet_debit_credits INTEGER NOT NULL CHECK (wallet_debit_credits >= 0),
  reservation_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('insufficient','settled')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (payer_kind,payer_id,utc_day)
);
CREATE TABLE credit_wallet_usage_ledger (
  id TEXT PRIMARY KEY,
  usage_event_id TEXT NOT NULL UNIQUE,
  payer_kind TEXT NOT NULL CHECK (payer_kind IN ('space_wallet','group_pool','consumer_credits')),
  payer_id TEXT NOT NULL,
  charge_micros INTEGER NOT NULL CHECK (charge_micros >= 0),
  provider_cost_micros INTEGER CHECK (provider_cost_micros IS NULL OR provider_cost_micros >= 0),
  recorded_at TEXT NOT NULL
);
CREATE TABLE cross_space_grants (
  id TEXT PRIMARY KEY,
  grantee_space_id TEXT NOT NULL,
  target_space_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK (grantee_space_id <> target_space_id)
);
CREATE TABLE customer_voice_call_admissions (
  call_sid TEXT PRIMARY KEY,
  number_binding_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  caller_number TEXT NOT NULL,
  called_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('issued', 'connected', 'completed', 'blocked', 'failed')),
  ticket_nonce TEXT NOT NULL UNIQUE,
  ticket_token TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  ticket_expires_at TEXT NOT NULL,
  consented_at TEXT,
  connected_at TEXT,
  ended_at TEXT,
  duration_seconds INTEGER,
  actual_cost_minor INTEGER,
  reserved_cost_minor INTEGER NOT NULL DEFAULT 0 CHECK (reserved_cost_minor >= 0),
  reserved_duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (reserved_duration_seconds >= 0),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (number_binding_id) REFERENCES customer_voice_number_bindings(id)
);
CREATE TABLE customer_voice_number_bindings (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider = 'twilio'),
  provider_account_sid TEXT NOT NULL,
  provider_number_sid TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  country_code TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  provider_voice_url TEXT NOT NULL DEFAULT '',
  provider_voice_method TEXT NOT NULL DEFAULT 'POST',
  provider_status_callback TEXT NOT NULL DEFAULT '',
  provider_status_callback_method TEXT NOT NULL DEFAULT 'POST',
  provider_status_callback_events_json TEXT NOT NULL DEFAULT '[]',
  monthly_cost_minor INTEGER NOT NULL CHECK (monthly_cost_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'USD'),
  monthly_quote_at TEXT NOT NULL,
  inbound_price_per_minute_minor INTEGER NOT NULL CHECK (inbound_price_per_minute_minor >= 0),
  max_concurrent_calls INTEGER NOT NULL DEFAULT 2 CHECK (max_concurrent_calls BETWEEN 1 AND 20),
  max_call_duration_seconds INTEGER NOT NULL DEFAULT 300 CHECK (max_call_duration_seconds BETWEEN 30 AND 1800),
  assistant_prompt TEXT NOT NULL DEFAULT '' CHECK (length(assistant_prompt) <= 8000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'released')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, provider_account_sid, provider_number_sid),
  UNIQUE (provider, provider_account_sid, phone_number)
);
CREATE TABLE customer_voice_purchase_quotes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  provider_account_sid TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  country_code TEXT NOT NULL,
  monthly_cost_minor INTEGER NOT NULL CHECK (monthly_cost_minor >= 0),
  inbound_price_per_minute_minor INTEGER NOT NULL CHECK (inbound_price_per_minute_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'USD'),
  quoted_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'quoted' CHECK (status IN ('quoted', 'processing', 'completed', 'failed')),
  number_binding_id TEXT
);
CREATE TABLE customer_voice_space_policies (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL PRIMARY KEY,
  max_concurrent_calls INTEGER NOT NULL DEFAULT 5 CHECK (max_concurrent_calls BETWEEN 1 AND 50),
  max_calls_per_hour INTEGER NOT NULL DEFAULT 30 CHECK (max_calls_per_hour BETWEEN 1 AND 1000),
  max_daily_minutes INTEGER NOT NULL DEFAULT 120 CHECK (max_daily_minutes BETWEEN 1 AND 10000),
  monthly_spend_limit_minor INTEGER NOT NULL DEFAULT 5000 CHECK (monthly_spend_limit_minor BETWEEN 1 AND 100000000),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE data_export_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_space_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('user','space')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  r2_key TEXT,
  size_bytes INTEGER,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  expires_at TEXT
);
CREATE TABLE decision_call_reservations (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT,
  run_id TEXT NOT NULL, model_id TEXT NOT NULL, price_snapshot TEXT NOT NULL,
  input_usd_per_token REAL NOT NULL CHECK(input_usd_per_token >= 0), output_usd_per_token REAL NOT NULL CHECK(output_usd_per_token >= 0),
  max_tokens INTEGER NOT NULL CHECK(max_tokens > 0), max_credits INTEGER NOT NULL CHECK(max_credits > 0),
  status TEXT NOT NULL CHECK(status IN ('held','uncertain','settled','released')), actual_tokens INTEGER, cost_credits INTEGER, rate_card_version TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now')), updated_at TEXT NOT NULL DEFAULT(datetime('now')), provider_generation_id TEXT, provider_cost_usd REAL CHECK(provider_cost_usd IS NULL OR provider_cost_usd >= 0), usage_evidence_source TEXT CHECK(usage_evidence_source IS NULL OR usage_evidence_source IN ('openrouter_response','openrouter_generation_api')), charge_micros INTEGER CHECK (charge_micros IS NULL OR charge_micros >= 0), provider_cost_micros INTEGER CHECK (provider_cost_micros IS NULL OR provider_cost_micros >= 0), payer_id TEXT, originator_user_id TEXT,
  UNIQUE(org_id, run_id, id),
  FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE,
  FOREIGN KEY(org_id) REFERENCES orgs(id) ON DELETE CASCADE
);
CREATE TABLE desk_drop_challenges (
  id TEXT PRIMARY KEY,
  proof_hash TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
, requester_label TEXT, confirm_contact_hash TEXT);
CREATE TABLE desk_drop_tickets (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT,
  destination TEXT NOT NULL DEFAULT 'dashboard' CHECK(destination IN ('dashboard','approvals')),
  expires_at INTEGER NOT NULL
);
CREATE TABLE developer_earnings_ledger (
  id TEXT PRIMARY KEY,
  template_subscription_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  developer_user_id TEXT NOT NULL,
  attribution_channel TEXT NOT NULL CHECK(attribution_channel IN ('DEVELOPER_REFERRAL', 'MARKETPLACE_ORGANIC')),
  tier TEXT NOT NULL CHECK(tier IN ('entry','growth','pro','fixed_license')),
  cycle_number INTEGER NOT NULL CHECK(cycle_number >= 0),
  gross_cents INTEGER NOT NULL CHECK(gross_cents >= 0),
  developer_cents INTEGER NOT NULL CHECK(developer_cents >= 0),
  platform_cents INTEGER NOT NULL CHECK(platform_cents >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), payout_id TEXT, provider_event_id TEXT,
  FOREIGN KEY(template_subscription_id) REFERENCES template_subscriptions(id)
);
CREATE TABLE developer_license_earnings (
  id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL UNIQUE REFERENCES marketplace_license_purchases(id),
  developer_user_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  payout_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE developer_partner_profiles (
  user_id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
  payout_destination TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, auto_payout_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auto_payout_enabled IN (0,1)), pioneer_rank INTEGER CHECK (pioneer_rank BETWEEN 1 AND 50));
CREATE TABLE developer_payouts (
  id TEXT PRIMARY KEY,
  developer_user_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  status TEXT NOT NULL CHECK(status IN ('queued','processing','paid','failed')),
  provider_reference TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, destination_snapshot TEXT, attempt_started_at INTEGER, last_error TEXT);
CREATE TABLE do_registry (
  do_name TEXT PRIMARY KEY,                  -- HMAC-SHA256 derived DO name
  do_type TEXT NOT NULL,                     -- 'SpaceDO', 'AgentDO', 'SessionDO', etc.
  tenant_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,                 -- the original resource ID
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_active_at TEXT
);
CREATE TABLE dunning_notification_attempts (
  tenant_id TEXT NOT NULL,
  notification_id TEXT NOT NULL CHECK(length(notification_id) = 72 AND substr(notification_id, 1, 8) = 'dunning-'),
  subscription_scope TEXT NOT NULL CHECK(subscription_scope IN ('platform_subscription', 'product_user_subscription')),
  provider TEXT NOT NULL CHECK(provider = 'resend'),
  provider_outcome TEXT NOT NULL CHECK(provider_outcome IN ('provider_accepted', 'provider_rejected', 'attempt_ambiguous')),
  attempt_count INTEGER NOT NULL CHECK(attempt_count > 0),
  last_http_status INTEGER CHECK(last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599),
  provider_receipt_id TEXT CHECK(provider_receipt_id IS NULL OR length(provider_receipt_id) <= 128),
  first_attempt_at TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  accepted_at TEXT,
  updated_at TEXT NOT NULL, product_id TEXT, end_user_id TEXT, subscription_provider TEXT, provider_subscription_id TEXT,
  PRIMARY KEY (tenant_id, notification_id)
) WITHOUT ROWID;
CREATE TABLE email_attachment_ocr_usage (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE email_inbound_attachments (
  object_key TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE email_reply_routes (
  address_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  project_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE email_verification_tokens (
  id                TEXT PRIMARY KEY,
  product_space_id  TEXT NOT NULL,
  end_user_id       TEXT NOT NULL,
  token_hash        TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at        TEXT NOT NULL,
  used_at           TEXT
);
CREATE TABLE environment_jobs (
  tenant_id      TEXT NOT NULL,
  space_id       TEXT NOT NULL,
  project_id     TEXT NOT NULL,
  actor_id       TEXT NOT NULL,
  session_id     TEXT NOT NULL,
  action_id      TEXT NOT NULL,
  command        TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  request_id     TEXT NOT NULL,
  request_run_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, space_id, project_id, actor_id, request_id)
) WITHOUT ROWID;
CREATE TABLE eval_results (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  case_index INTEGER NOT NULL,
  input TEXT NOT NULL,
  expected_output TEXT,
  actual_output TEXT,
  passed INTEGER NOT NULL DEFAULT 0,
  score REAL,
  judge_reasoning TEXT,
  latency_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (run_id) REFERENCES eval_runs (id) ON DELETE CASCADE
);
CREATE TABLE eval_runs (
  id TEXT PRIMARY KEY,
  suite_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',    -- 'pending', 'running', 'completed', 'failed'
  total_cases INTEGER NOT NULL DEFAULT 0,
  passed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, model TEXT);
CREATE TABLE eval_suites (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  cases_json TEXT NOT NULL DEFAULT '[]',     -- [{input, expected_output, judge_criteria}]
  model TEXT NOT NULL DEFAULT 'claude-haiku-4-5-20251001',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE extension_provider_cleanup_operations (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  credential_name TEXT NOT NULL,
  webhook_secret_name TEXT,
  routing_keys_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('pending','complete','not_supported')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
  last_attempt_at TEXT,
  action_code TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
, operation_kind TEXT NOT NULL DEFAULT 'cleanup' CHECK(operation_kind IN ('cleanup','setup')));
CREATE TABLE extension_provider_connections (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_label TEXT,
  credential_name TEXT NOT NULL,
  webhook_secret_name TEXT,
  handler_sha256 TEXT,
  routing_keys_json TEXT NOT NULL DEFAULT '[]',
  granted_scopes_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','revoked','error')),
  connected_by TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  last_verified_at TEXT,
  revoked_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,installation_id,connection_id),
  UNIQUE(tenant_id,space_id,credential_name)
);
CREATE TABLE extension_provider_revocation_outcomes (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','complete','not_supported')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
  last_attempt_at TEXT,
  action_code TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY(tenant_id,space_id,installation_id,connection_id)
);
CREATE TABLE extension_provider_routes (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,provider,account_id,channel_id),
  UNIQUE(tenant_id,space_id,installation_id,connection_id,channel_id)
);
CREATE TABLE extension_publisher_keys (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  publisher_id TEXT NOT NULL,
  key_id TEXT NOT NULL CHECK(length(key_id)=64),
  algorithm TEXT NOT NULL DEFAULT 'ECDSA_P256_SHA256' CHECK(algorithm='ECDSA_P256_SHA256'),
  public_key_b64url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_by TEXT,
  revoked_at TEXT,
  PRIMARY KEY(tenant_id,space_id,key_id),
  UNIQUE(tenant_id,space_id,publisher_id,key_id)
);
CREATE TABLE extension_resource_jobs (
  job_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  release_version TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64),
  requirement_id TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64),
  resource_sha256 TEXT NOT NULL CHECK(length(resource_sha256)=64),
  installation_generation INTEGER NOT NULL CHECK(installation_generation >= 1),
  grant_revision INTEGER NOT NULL CHECK(grant_revision >= 1),
  actor_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  caller_workflow_id TEXT NOT NULL,
  parent_run_id TEXT NOT NULL,
  effect_key TEXT NOT NULL,
  idempotency_key_sha256 TEXT NOT NULL CHECK(length(idempotency_key_sha256)=64),
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  workflow_id TEXT NOT NULL,
  child_start_key TEXT NOT NULL,
  payload_key TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64),
  payload_bytes INTEGER NOT NULL CHECK(payload_bytes >= 2 AND payload_bytes <= 65536),
  deadline_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','dispatching','running','succeeded','failed','unknown','dead_lettered','cancelled','expired')),
  dispatch_attempts INTEGER NOT NULL DEFAULT 0 CHECK(dispatch_attempts >= 0),
  dispatch_lease_until INTEGER,
  workflow_run_id TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  UNIQUE(tenant_id,space_id,project_id,installation_id,requirement_id,actor_id,idempotency_key_sha256)
);
CREATE TABLE fde_graduations (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  developer_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('consulting_embed','blueprint_staged','marketplace_published')),
  blueprint_id TEXT,
  listing_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(space_id, stage)
);
CREATE TABLE feature_flags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  rollout_pct INTEGER NOT NULL DEFAULT 0,    -- 0-100 percentage rollout
  overrides_json TEXT DEFAULT '{}',          -- {"tenantId": true/false} manual overrides
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE gdpr_erasure_outbox (
  request_id TEXT PRIMARY KEY REFERENCES gdpr_requests(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE TABLE gdpr_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  request_type TEXT NOT NULL,                -- 'erasure', 'export', 'rectification'
  subject_type TEXT NOT NULL,                -- 'end_user', 'org_member'
  subject_id TEXT NOT NULL,
  subject_email TEXT,
  status TEXT NOT NULL DEFAULT 'pending',    -- 'pending', 'processing', 'completed', 'failed'
  requested_by TEXT NOT NULL,                -- user_id of the requester
  workflow_run_id TEXT,                      -- CF Workflow run ID for erasure workflow
  export_r2_key TEXT,                        -- R2 key for data export ZIP
  export_expires_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, cache_cleanup_status TEXT NOT NULL DEFAULT 'not_started'
  CHECK (cache_cleanup_status IN ('not_started', 'pending', 'complete')));
CREATE TABLE idempotency_keys (
  id TEXT PRIMARY KEY,                       -- the idempotency key itself
  tenant_id TEXT NOT NULL,
  resource_type TEXT NOT NULL,               -- 'api_call', 'billing', etc.
  status TEXT NOT NULL DEFAULT 'locked',     -- 'locked', 'completed', 'failed'
  request_hash TEXT NOT NULL,                -- SHA-256 of the request body
  response_json TEXT,
  error_code TEXT,
  expires_at TEXT NOT NULL,                  -- TTL: 24 hours from creation
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE TABLE installed_extensions (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, instance_id TEXT NOT NULL,
  extension_id TEXT NOT NULL, manifest_version TEXT NOT NULL, manifest_hash TEXT NOT NULL,
  manifest_json TEXT NOT NULL, enabled INTEGER NOT NULL, installed_by TEXT NOT NULL, installed_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, space_id, project_id, instance_id)
);
CREATE TABLE invoices (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL,
  currency         TEXT NOT NULL DEFAULT 'usd',
  status           TEXT NOT NULL DEFAULT 'open',
  stripe_invoice_id TEXT,
  period_start     TEXT,
  period_end       TEXT,
  paid_at          TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE kb_chunks (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL,
  document_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, content TEXT NOT NULL,
  content_hash TEXT NOT NULL, visibility TEXT NOT NULL CHECK (visibility IN ('space','project')),
  required_role_rank INTEGER NOT NULL, source_freshness TEXT NOT NULL, heading_path TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE, byte_start INTEGER NOT NULL, byte_end INTEGER NOT NULL,
  line_start INTEGER NOT NULL, line_end INTEGER NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT,
  UNIQUE (tenant_id, space_id, project_id, document_id, chunk_index)
);
CREATE VIRTUAL TABLE kb_chunks_fts USING fts5(
  content, content='kb_chunks', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TABLE kb_document_deletion_operations (
  document_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  chunk_count INTEGER NOT NULL CHECK (chunk_count >= 0 AND chunk_count <= 12000),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','complete')),
  vector_cursor INTEGER NOT NULL DEFAULT 0 CHECK (vector_cursor >= 0),
  r2_prefix_index INTEGER NOT NULL DEFAULT 0 CHECK (r2_prefix_index >= 0),
  r2_cursor TEXT,
  cache_generation_rotated_at TEXT,
  provider_mirror_status TEXT NOT NULL DEFAULT 'not_configured',
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT NOT NULL,
  lease_token TEXT,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
, operation_kind TEXT NOT NULL DEFAULT 'document'
  CHECK (operation_kind IN ('document', 'space_cache')), erasure_request_id TEXT, cache_generation_to_purge TEXT, cache_generation_next TEXT, cache_cleanup_ids_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(cache_cleanup_ids_json)), cache_cleanup_status TEXT NOT NULL DEFAULT 'not_started'
  CHECK (cache_cleanup_status IN ('not_started', 'pending', 'complete')));
CREATE TABLE kb_document_idempotency_requests (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_scope TEXT NOT NULL,
  key_sha256 TEXT NOT NULL CHECK (length(key_sha256) = 64 AND key_sha256 NOT GLOB '*[^a-f0-9]*'),
  request_sha256 TEXT CHECK (request_sha256 IS NULL OR (length(request_sha256) = 64 AND request_sha256 NOT GLOB '*[^a-f0-9]*')),
  document_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','deleted')),
  dispatch_state TEXT NOT NULL DEFAULT 'claimed' CHECK (dispatch_state IN ('claimed','dispatching')),
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  PRIMARY KEY (tenant_id, space_id, project_scope, key_sha256),
  CHECK ((state = 'active' AND request_sha256 IS NOT NULL AND deleted_at IS NULL)
      OR (state = 'deleted' AND request_sha256 IS NULL AND deleted_at IS NOT NULL))
);
CREATE TABLE kb_document_mutation_leases (
  document_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  lease_until TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE kb_documents (
  id           TEXT PRIMARY KEY,
  space_id     TEXT NOT NULL,
  tenant_id    TEXT NOT NULL,
  title        TEXT NOT NULL,
  source_url   TEXT,
  content_type TEXT NOT NULL DEFAULT 'text',  -- text | url | code | pdf
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | processing | indexed | failed
  chunk_count  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
, project_id TEXT, required_role_rank INTEGER NOT NULL DEFAULT 0
  CHECK (required_role_rank BETWEEN 0 AND 50), allowed_user_ids_json TEXT
  CHECK (allowed_user_ids_json IS NULL OR (json_valid(allowed_user_ids_json) AND json_type(allowed_user_ids_json) = 'array')), archive_restore_id TEXT, source_sha256 TEXT
  CHECK (source_sha256 IS NULL OR (length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^a-f0-9]*')), source_file_name TEXT
  CHECK (source_file_name IS NULL OR length(source_file_name) BETWEEN 1 AND 255), parser_version TEXT, parser_output_sha256 TEXT
  CHECK (parser_output_sha256 IS NULL OR (length(parser_output_sha256) = 64 AND parser_output_sha256 NOT GLOB '*[^a-f0-9]*')), approved_content_sha256 TEXT
  CHECK (approved_content_sha256 IS NULL OR (length(approved_content_sha256) = 64 AND approved_content_sha256 NOT GLOB '*[^a-f0-9]*')), source_adapter TEXT NOT NULL DEFAULT 'manual'
  CHECK (source_adapter IN ('manual','website','connector')), source_revision INTEGER NOT NULL DEFAULT 1
  CHECK (source_revision >= 1), source_content_sha256 TEXT
  CHECK (source_content_sha256 IS NULL OR (length(source_content_sha256)=64 AND source_content_sha256 NOT GLOB '*[^a-f0-9]*')), source_connection_ref TEXT, source_grant_revision INTEGER
  CHECK (source_grant_revision IS NULL OR source_grant_revision >= 1), source_state TEXT NOT NULL DEFAULT 'current'
  CHECK (source_state IN ('current','stale','revoked','unsupported')), source_last_attempt_at TEXT, source_last_success_at TEXT, source_next_attempt_at TEXT, source_refresh_failures INTEGER NOT NULL DEFAULT 0
  CHECK (source_refresh_failures >= 0), source_last_error_code TEXT
  CHECK (source_last_error_code IS NULL OR length(source_last_error_code) BETWEEN 1 AND 96), source_requested_url TEXT, embedding_model TEXT);
CREATE TABLE kb_external_publication_documents (
  publication_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  added_at TEXT NOT NULL, publication_revision INTEGER NOT NULL DEFAULT 1 CHECK(publication_revision >= 1),
  PRIMARY KEY(publication_id, document_id),
  FOREIGN KEY(publication_id) REFERENCES kb_external_publications(id) ON DELETE CASCADE
);
CREATE TABLE kb_external_publication_events (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  publication_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('published','updated','archived','restored_as_draft','deleted')),
  from_revision INTEGER NOT NULL,
  to_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE kb_external_publication_tombstones (
  publication_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  deleted_revision INTEGER NOT NULL CHECK(deleted_revision >= 1),
  deleted_by TEXT NOT NULL,
  deleted_at TEXT NOT NULL
);
CREATE TABLE kb_external_publications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1), mutation_token TEXT NOT NULL DEFAULT '', archived_at TEXT, archived_by TEXT);
CREATE TABLE kb_search_cache_freshness (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, space_id)
);
CREATE TABLE kb_source_refresh_operations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  connection_ref TEXT NOT NULL,
  source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
  idempotency_key_hash TEXT NOT NULL CHECK (length(idempotency_key_hash)=64 AND idempotency_key_hash NOT GLOB '*[^a-f0-9]*'),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^a-f0-9]*'),
  state TEXT NOT NULL CHECK (state IN ('fetching','preview_ready','completed','failed','superseded')),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count BETWEEN 1 AND 100),
  requested_url TEXT NOT NULL,
  final_url TEXT,
  preview_sha256 TEXT CHECK (preview_sha256 IS NULL OR (length(preview_sha256)=64 AND preview_sha256 NOT GLOB '*[^a-f0-9]*')),
  last_attempt_at TEXT NOT NULL,
  completed_at TEXT,
  next_attempt_at TEXT,
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 96),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id,space_id,document_id,idempotency_key_hash)
);
CREATE TABLE kb_source_refresh_schedules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  document_id TEXT NOT NULL UNIQUE REFERENCES kb_documents(id) ON DELETE CASCADE,
  connection_ref TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  interval_hours INTEGER NOT NULL CHECK (interval_hours IN (24,168)),
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  next_run_at TEXT,
  last_run_at TEXT,
  last_result TEXT CHECK (last_result IS NULL OR last_result IN ('updated','unchanged','failed','paused')),
  last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 96),
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count BETWEEN 0 AND 100),
  lease_token TEXT,
  lease_expires_at TEXT,
  created_by_user_id TEXT NOT NULL,
  updated_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((enabled=1 AND next_run_at IS NOT NULL) OR enabled=0)
);
CREATE TABLE kb_website_crawl_operations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  connection_ref TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  root_url TEXT NOT NULL CHECK (length(root_url) BETWEEN 1 AND 2048),
  connection_policy_sha256 TEXT NOT NULL CHECK (length(connection_policy_sha256)=64 AND connection_policy_sha256 NOT GLOB '*[^a-f0-9]*'),
  idempotency_key_hash TEXT NOT NULL CHECK (length(idempotency_key_hash)=64 AND idempotency_key_hash NOT GLOB '*[^a-f0-9]*'),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^a-f0-9]*'),
  max_pages INTEGER NOT NULL CHECK (max_pages BETWEEN 1 AND 8),
  max_depth INTEGER NOT NULL CHECK (max_depth BETWEEN 0 AND 2),
  owner_terms_confirmed_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'partial' CHECK (status IN ('running','partial','completed','paused')),
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  lease_token TEXT,
  lease_expires_at TEXT,
  last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 96),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (tenant_id,space_id,project_id,connection_ref,owner_user_id,idempotency_key_hash),
  CHECK ((status='running' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR status!='running')
);
CREATE TABLE kb_website_crawl_pages (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES kb_website_crawl_operations(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  requested_url TEXT NOT NULL CHECK (length(requested_url) BETWEEN 1 AND 2048),
  final_url TEXT CHECK (final_url IS NULL OR length(final_url) BETWEEN 1 AND 2048),
  parent_page_id TEXT REFERENCES kb_website_crawl_pages(id) ON DELETE CASCADE,
  depth INTEGER NOT NULL CHECK (depth BETWEEN 0 AND 2),
  status TEXT NOT NULL CHECK (status IN ('queued','fetching','preview_ready','blocked','failed')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  content_sha256 TEXT CHECK (content_sha256 IS NULL OR (length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^a-f0-9]*')),
  byte_count INTEGER NOT NULL DEFAULT 0 CHECK (byte_count BETWEEN 0 AND 524288),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 96),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (operation_id,requested_url)
);
CREATE TABLE kb_website_refresh_usage_outbox (
  run_id TEXT PRIMARY KEY CHECK (length(run_id)=58 AND run_id GLOB 'scheduled_[0-9a-f]*'
    AND run_id NOT GLOB 'scheduled_*[^0-9a-f]*'),
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (idempotency_key='knowledge-website-refresh:'||run_id
    AND length(idempotency_key) BETWEEN 1 AND 200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_attempt_at TEXT,
  last_error_code TEXT CHECK (last_error_code IS NULL OR last_error_code IN ('billing_usage_unavailable','billing_usage_rejected')),
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((status='sent' AND sent_at IS NOT NULL) OR status='pending')
);
CREATE TABLE llm_token_reservations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL CHECK (estimated_tokens > 0),
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','released','settled','expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, service_identity_id TEXT, service_authorization_revision TEXT, payer_user_id TEXT, bot_owner_id TEXT, group_id TEXT, max_charge_micros INTEGER
  CHECK (max_charge_micros IS NULL OR max_charge_micros >= 0), project_id TEXT, chat_id TEXT, payer_id TEXT, originator_user_id TEXT, chain_id TEXT);
CREATE TABLE llm_token_run_settlements (
  org_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  actual_tokens INTEGER NOT NULL CHECK (actual_tokens >= 0),
  settled_at TEXT NOT NULL,
  PRIMARY KEY(org_id,run_id)
);
CREATE TABLE managed_execution_approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  provider TEXT NOT NULL,
  resource_ref TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  proposer_kind TEXT NOT NULL CHECK (proposer_kind IN ('agent','user','system')),
  proposer_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  approver_kind TEXT CHECK (approver_kind IS NULL OR approver_kind='user'),
  approver_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  consumed_operation_id TEXT,
  consumed_at TEXT
);
CREATE TABLE managed_naelao_email_tenants (
  tenant_id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL UNIQUE,
  key_envelope_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE managed_service_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capability_version INTEGER,
  connection_mode TEXT NOT NULL CHECK(connection_mode IN ('naelao_managed','user_connected','provider_managed')),
  provider_resource_ref TEXT NOT NULL,
  provider_account_ref TEXT,
  agentport_principal_id TEXT,
  agentport_agent_id TEXT,
  agentport_account_id TEXT,
  credential_ref TEXT,
  owner_type TEXT NOT NULL CHECK(owner_type IN ('user','organization','agent')),
  owner_id TEXT NOT NULL,
  provider_payer_type TEXT NOT NULL CHECK(provider_payer_type IN ('user','organization','agent','platform','provider')),
  provider_payer_id TEXT,
  agentport_fee_payer_type TEXT CHECK(agentport_fee_payer_type IN ('user','organization','agent','platform','provider')),
  agentport_fee_payer_id TEXT,
  credit_payer_type TEXT CHECK(credit_payer_type IN ('user','organization','agent')),
  credit_payer_id TEXT,
  region TEXT,
  lifecycle_state TEXT NOT NULL CHECK(lifecycle_state IN ('provisioning','active','billing_hold','suspended','retirement_review_required','revoking','revoked','retired','failed','unknown')),
  entitlement_snapshot_json TEXT NOT NULL DEFAULT '{}',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, owner_link_id TEXT REFERENCES managed_service_owner_links(id), agentport_link_status TEXT
  CHECK(agentport_link_status IS NULL OR agentport_link_status IN ('pending','active','revoking','revoked','failed','unknown')), category TEXT
  CHECK(category IS NULL OR category IN ('email','phone','messaging','model','browser','compute','storage','search')), resource_type TEXT, offering_id TEXT REFERENCES managed_service_offerings(id), access_mode TEXT
  CHECK(access_mode IS NULL OR access_mode IN ('managed','byok')), provisioning_strategy TEXT
  CHECK(provisioning_strategy IS NULL OR provisioning_strategy IN ('first_party','managed_master','native_subaccount','customer_connection','partner_direct')), sharing_class TEXT NOT NULL DEFAULT 'dedicated'
  CHECK(sharing_class IN ('dedicated','organization_shared')), display_name TEXT, subscription_id TEXT, ownership_json TEXT, row_version INTEGER NOT NULL DEFAULT 1 CHECK(row_version >= 1),
  FOREIGN KEY(provider, service_id, capability_version)
    REFERENCES managed_service_capability_versions(provider, service_id, version)
);
CREATE TABLE managed_service_agentmail_usage_snapshots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  owner_user_id TEXT NOT NULL,
  connection_ref_sha256 TEXT NOT NULL CHECK(length(connection_ref_sha256)=64),
  point_at TEXT NOT NULL,
  storage_bytes INTEGER NOT NULL CHECK(storage_bytes>=0),
  message_count INTEGER NOT NULL CHECK(message_count>=0),
  thread_count INTEGER NOT NULL CHECK(thread_count>=0),
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  source_api TEXT NOT NULL CHECK(source_api='agentmail.inbox.metrics.usage'),
  observed_at TEXT NOT NULL,
  UNIQUE(tenant_id,connection_ref_sha256,point_at,evidence_sha256)
);
CREATE TABLE managed_service_capability_audit (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('verified','disabled')),
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  created_at TEXT NOT NULL,
  FOREIGN KEY(provider,service_id,version)
    REFERENCES managed_service_capability_versions(provider,service_id,version)
);
CREATE TABLE managed_service_capability_versions (
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  category TEXT NOT NULL,
  operations_json TEXT NOT NULL,
  regions_json TEXT NOT NULL DEFAULT '[]',
  account_modes_json TEXT NOT NULL,
  isolation_model TEXT NOT NULL,
  provisioning_json TEXT NOT NULL DEFAULT '{}',
  metering_json TEXT NOT NULL DEFAULT '{}',
  external_effects_json TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','verified','disabled')),
  verified_by TEXT,
  verified_at TEXT,
  valid_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(provider, service_id, version)
);
CREATE TABLE managed_service_commercial_agreement_audit (
  id TEXT PRIMARY KEY,
  agreement_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE managed_service_commercial_agreements (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  agreement_type TEXT NOT NULL CHECK(agreement_type IN ('standard_terms','reseller','wholesale','platform_partner','referral','first_party')),
  permitted_offering_ids_json TEXT NOT NULL,
  permits_managed_provisioning INTEGER NOT NULL CHECK(permits_managed_provisioning IN (0,1)),
  permits_master_account_distribution INTEGER NOT NULL CHECK(permits_master_account_distribution IN (0,1)),
  permits_subaccount_distribution INTEGER NOT NULL CHECK(permits_subaccount_distribution IN (0,1)),
  permits_shared_resources INTEGER NOT NULL CHECK(permits_shared_resources IN (0,1)),
  permitted_regions_json TEXT NOT NULL,
  minimum_commitment_credits INTEGER,
  effective_from INTEGER NOT NULL,
  expires_at INTEGER,
  verification_status TEXT NOT NULL CHECK(verification_status IN ('unverified','under_review','approved','expired','revoked')),
  evidence_sha256 TEXT CHECK(evidence_sha256 IS NULL OR length(evidence_sha256) = 64),
  approved_by TEXT,
  approved_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE "managed_service_cost_budget_alert_deliveries" (
  id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL UNIQUE REFERENCES managed_service_cost_budget_alerts(id),
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','running','delivered','no_subscription','suppressed','ambiguous')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  next_at TEXT NOT NULL,
  lease_token TEXT,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE TABLE managed_service_cost_budget_alert_state (
  budget_id TEXT PRIMARY KEY,
  threshold_reached INTEGER NOT NULL DEFAULT 0 CHECK(threshold_reached IN (0,1)),
  last_observed_provider_cost_micros INTEGER NOT NULL DEFAULT 0 CHECK(last_observed_provider_cost_micros>=0),
  lease_token TEXT,
  lease_until TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE managed_service_cost_budget_alerts (
  id TEXT PRIMARY KEY,
  budget_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK(provenance IN ('operator_imported','provider_api_observed')),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  observed_provider_cost_micros INTEGER NOT NULL CHECK(observed_provider_cost_micros>=0),
  limit_provider_cost_micros INTEGER NOT NULL CHECK(limit_provider_cost_micros>0),
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  acknowledged_at TEXT,
  acknowledged_by_user_id TEXT
);
CREATE TABLE managed_service_cost_budget_email_deliveries (
  id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL UNIQUE REFERENCES managed_service_cost_budget_alerts(id),
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  user_id TEXT NOT NULL,
  recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('builder_user','product_end_user')),
  status TEXT NOT NULL CHECK(status IN ('pending','running','provider_accepted','provider_rejected','ambiguous','suppressed','no_recipient')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  next_at TEXT NOT NULL,
  lease_token TEXT,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  accepted_at TEXT
);
CREATE TABLE managed_service_cost_budgets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK(provenance IN ('operator_imported','provider_api_observed')),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  limit_provider_cost_micros INTEGER NOT NULL CHECK(limit_provider_cost_micros>0),
  created_by_user_id TEXT NOT NULL,
  updated_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, email_alerts_enabled INTEGER NOT NULL DEFAULT 0 CHECK(email_alerts_enabled IN (0,1)), email_recipient_kind TEXT NOT NULL DEFAULT 'builder_user'
    CHECK(email_recipient_kind IN ('builder_user','product_end_user')));
CREATE TABLE managed_service_credit_reservations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  region TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  operation_name TEXT NOT NULL,
  payer_type TEXT NOT NULL DEFAULT 'organization' CHECK(payer_type IN ('user','organization','agent')),
  payer_id TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK(credits > 0),
  settled_credits INTEGER CHECK(settled_credits IS NULL OR settled_credits >= 0),
  price_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('held','uncertain','settled','released')),
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  settled_at TEXT, model_id TEXT, agentport_agent_id TEXT, payer_mandate_id TEXT, quote_id TEXT, composed_limits_json TEXT, originator_user_id TEXT,
  UNIQUE(org_id, operation_id)
);
CREATE TABLE managed_service_entitlement_audit (
  id TEXT PRIMARY KEY,
  plan_tier TEXT NOT NULL,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  operation_name TEXT NOT NULL,
  region TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('verified','disabled')),
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(plan_tier,provider,service_id,operation_name,region)
    REFERENCES managed_service_plan_entitlements(plan_tier,provider,service_id,operation_name,region)
);
CREATE TABLE managed_service_meter_deliveries (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  delivered_at TEXT NOT NULL
);
CREATE TABLE managed_service_meter_outbox (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','leased','sent')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_until TEXT,
  sent_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE managed_service_model_entitlement_audit (
  id TEXT PRIMARY KEY,
  plan_tier TEXT NOT NULL,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  operation_name TEXT NOT NULL,
  model_id TEXT NOT NULL,
  region TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('verified','disabled')),
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_sha256 TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(plan_tier,provider,service_id,operation_name,model_id,region)
    REFERENCES managed_service_model_entitlements(plan_tier,provider,service_id,operation_name,model_id,region)
);
CREATE TABLE managed_service_model_entitlements (
  plan_tier TEXT NOT NULL CHECK(plan_tier IN ('free','growth','business','enterprise')),
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capability_version INTEGER NOT NULL,
  operation_name TEXT NOT NULL,
  model_id TEXT NOT NULL CHECK(length(model_id) BETWEEN 1 AND 200),
  region TEXT NOT NULL,
  price_version TEXT NOT NULL,
  max_credits_per_operation INTEGER NOT NULL CHECK(max_credits_per_operation > 0),
  max_operations_per_period INTEGER CHECK(max_operations_per_period IS NULL OR max_operations_per_period > 0),
  evidence_json TEXT NOT NULL DEFAULT '[]',
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  status TEXT NOT NULL CHECK(status IN ('draft','active','disabled')),
  verified_by TEXT,
  verified_at TEXT,
  valid_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, credits_per_operation INTEGER
  CHECK(credits_per_operation IS NULL OR credits_per_operation > 0), max_output_tokens INTEGER
  CHECK(max_output_tokens IS NULL OR max_output_tokens BETWEEN 1 AND 4096),
  PRIMARY KEY(plan_tier,provider,service_id,operation_name,model_id,region),
  FOREIGN KEY(provider,service_id,capability_version)
    REFERENCES managed_service_capability_versions(provider,service_id,version)
);
CREATE TABLE managed_service_model_results(
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  requester_user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  envelope_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(operation_id) REFERENCES managed_service_operations(operation_id)
);
CREATE TABLE managed_service_offering_audit (
  id TEXT PRIMARY KEY,
  offering_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE managed_service_offerings (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capability_version INTEGER NOT NULL CHECK(capability_version > 0),
  resource_type TEXT NOT NULL,
  category TEXT NOT NULL,
  display_name TEXT NOT NULL,
  access_modes_json TEXT NOT NULL,
  strategies_json TEXT NOT NULL,
  regions_json TEXT NOT NULL,
  configuration_schema_json TEXT NOT NULL,
  charge_components_json TEXT NOT NULL,
  quote_policy TEXT NOT NULL CHECK(quote_policy IN ('none','required_for_recurring','always')),
  data_handling_json TEXT NOT NULL,
  preference_rank INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL CHECK(status IN ('draft','testing','available','restricted','deprecated','disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, testing_tenant_ids_json TEXT NOT NULL DEFAULT '[]',
  FOREIGN KEY(provider, service_id, capability_version)
    REFERENCES managed_service_capability_versions(provider, service_id, version)
);
CREATE TABLE managed_service_operation_quotes (
  quote_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  requester_user_id TEXT NOT NULL,
  plan_tier TEXT NOT NULL,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  operation_name TEXT NOT NULL,
  model_id TEXT,
  region TEXT NOT NULL,
  capability_version INTEGER NOT NULL,
  price_version TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK(credits > 0),
  max_output_tokens INTEGER CHECK(max_output_tokens IS NULL OR max_output_tokens BETWEEN 1 AND 4096),
  status TEXT NOT NULL DEFAULT 'quoted' CHECK(status IN ('quoted','consumed','cancelled')),
  operation_id TEXT UNIQUE,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL, request_sha256 TEXT
  CHECK(request_sha256 IS NULL OR length(request_sha256) = 64), renewal_credits INTEGER
  CHECK(renewal_credits IS NULL OR renewal_credits > 0), renewal_price_version TEXT, renewal_capability_version INTEGER, renewal_max_credits_per_operation INTEGER
  CHECK(renewal_max_credits_per_operation IS NULL OR renewal_max_credits_per_operation > 0), offering_id TEXT, configuration_sha256 TEXT
  CHECK(configuration_sha256 IS NULL OR length(configuration_sha256) = 64), charge_components_json TEXT, min_monthly_credits INTEGER
  CHECK(min_monthly_credits IS NULL OR min_monthly_credits >= 0),
  FOREIGN KEY(provider, service_id, capability_version)
    REFERENCES managed_service_capability_versions(provider, service_id, version),
  FOREIGN KEY(operation_id) REFERENCES managed_service_operations(operation_id)
);
CREATE TABLE managed_service_operations (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  account_id TEXT,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capability_version INTEGER,
  operation_name TEXT NOT NULL,
  region TEXT,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256) = 64),
  status TEXT NOT NULL CHECK(status IN ('pending','running','complete','held','uncertain','failed','cancelled')),
  lease_until TEXT,
  reservation_id TEXT,
  price_version TEXT,
  reserved_credits INTEGER CHECK(reserved_credits IS NULL OR reserved_credits >= 0),
  provider_operation_ref TEXT,
  result_ref TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, request_json TEXT NOT NULL DEFAULT '{}', reconcile_attempts INTEGER NOT NULL DEFAULT 0 CHECK(reconcile_attempts >= 0), next_reconcile_at TEXT, last_reconciled_at TEXT, model_id TEXT, quote_id TEXT,
  UNIQUE(tenant_id, provider, idempotency_key),
  FOREIGN KEY(account_id) REFERENCES managed_service_accounts(id),
  FOREIGN KEY(provider, service_id, capability_version)
    REFERENCES managed_service_capability_versions(provider, service_id, version)
);
CREATE TABLE managed_service_owner_links (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK(owner_type IN ('user','organization')),
  owner_id TEXT NOT NULL,
  agentport_principal_id TEXT NOT NULL,
  linked_by_user_id TEXT NOT NULL,
  consent_source TEXT NOT NULL,
  consented_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','revoked')),
  revoked_by_user_id TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE managed_service_payer_mandate_audit (
  id TEXT PRIMARY KEY,
  mandate_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('authorized','revoked')),
  actor_user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(mandate_id) REFERENCES managed_service_payer_mandates(id)
);
CREATE TABLE managed_service_payer_mandates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  payer_type TEXT NOT NULL CHECK(payer_type IN ('user','organization','agent')),
  payer_id TEXT NOT NULL,
  mandate_key TEXT NOT NULL,
  authorized_by_user_id TEXT NOT NULL,
  operation_scopes_json TEXT NOT NULL,
  max_credits_per_operation INTEGER NOT NULL CHECK(max_credits_per_operation > 0),
  auto_renew INTEGER NOT NULL DEFAULT 0 CHECK(auto_renew IN (0,1)),
  expires_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('active','revoked','expired')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_by_user_id TEXT,
  revoked_at TEXT
, agentport_agent_id TEXT, max_credits_per_period INTEGER
  CHECK(max_credits_per_period IS NULL OR max_credits_per_period > 0), period_days INTEGER NOT NULL DEFAULT 30
  CHECK(period_days BETWEEN 1 AND 366));
CREATE TABLE managed_service_plan_entitlements (
  plan_tier TEXT NOT NULL CHECK(plan_tier IN ('free','growth','business','enterprise')),
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capability_version INTEGER NOT NULL,
  operation_name TEXT NOT NULL,
  region TEXT NOT NULL,
  price_version TEXT NOT NULL,
  max_credits_per_operation INTEGER NOT NULL CHECK(max_credits_per_operation > 0),
  max_operations_per_period INTEGER CHECK(max_operations_per_period IS NULL OR max_operations_per_period > 0),
  status TEXT NOT NULL CHECK(status IN ('draft','active','disabled')),
  verified_by TEXT,
  verified_at TEXT,
  valid_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, credits_per_operation INTEGER
  CHECK(credits_per_operation IS NULL OR credits_per_operation > 0),
  PRIMARY KEY(plan_tier,provider,service_id,operation_name,region),
  FOREIGN KEY(provider,service_id,capability_version)
    REFERENCES managed_service_capability_versions(provider,service_id,version)
);
CREATE TABLE managed_service_provider_cost_observations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  operation_ref_sha256 TEXT NOT NULL CHECK(length(operation_ref_sha256)=64),
  account_ref_sha256 TEXT NOT NULL CHECK(length(account_ref_sha256)=64),
  usage_kind TEXT NOT NULL CHECK(usage_kind IN ('compute','idle','storage','network','request','model','voice','sms','email','other')),
  quantity_unit TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  quantity_micros INTEGER NOT NULL CHECK(quantity_micros>=0),
  provider_cost_micros INTEGER NOT NULL CHECK(provider_cost_micros>=0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  source_api TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  UNIQUE(tenant_id,provider,service_id,evidence_sha256)
);
CREATE TABLE managed_service_provider_cost_receipts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT,
  provider TEXT NOT NULL,
  service_id TEXT NOT NULL,
  operation_ref_hash TEXT,
  statement_ref_hash TEXT NOT NULL CHECK(length(statement_ref_hash)=64),
  receipt_ref_hash TEXT NOT NULL CHECK(length(receipt_ref_hash)=64),
  account_ref_hash TEXT NOT NULL CHECK(length(account_ref_hash)=64),
  allocation_ref_hash TEXT CHECK(allocation_ref_hash IS NULL OR length(allocation_ref_hash)=64),
  usage_kind TEXT NOT NULL CHECK(usage_kind IN ('compute','idle','storage','network','request','model','voice','sms','email','other')),
  quantity_unit TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  quantity_micros INTEGER NOT NULL CHECK(quantity_micros>=0),
  provider_cost_micros INTEGER NOT NULL CHECK(provider_cost_micros>=0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  provenance TEXT NOT NULL DEFAULT 'operator_imported' CHECK(provenance='operator_imported'),
  imported_by TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  UNIQUE(tenant_id,provider,service_id,statement_ref_hash,receipt_ref_hash)
);
CREATE TABLE managed_service_reconciliation_findings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('orphaned_upstream','missing_upstream','state_mismatch','cost_discrepancy')),
  provider TEXT NOT NULL,
  service_id TEXT,
  offering_id TEXT,
  tenant_id TEXT,                 -- NULL for orphans (no local owner) and for provider-wide cost findings
  account_id TEXT,                -- managed_service_accounts.id when a local row exists
  resource_ref TEXT,              -- provider_resource_ref
  period TEXT,                    -- 'YYYY-MM' for cost findings
  detail_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','acknowledged','resolved')),
  dedup_key TEXT NOT NULL UNIQUE, -- one finding per condition, however many sweeps observe it
  seen_count INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at INTEGER,
  acknowledgement_reason TEXT,
  resolved_at INTEGER,
  resolved_by TEXT,               -- 'sweep' when the condition stopped reproducing
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE managed_service_reconciliation_runs (
  kind TEXT NOT NULL CHECK(kind IN ('inventory','cost')),
  period TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','complete')),
  summary_json TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  PRIMARY KEY(kind, period)
);
CREATE TABLE managed_service_subscription_charges (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('rental','overage')),
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  usage_count INTEGER,
  credits INTEGER NOT NULL CHECK(credits >= 0),
  status TEXT NOT NULL CHECK(status IN ('pending','settled','skipped')),
  operation_id TEXT,
  reservation_id TEXT,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(subscription_id, kind, period_start)
);
CREATE TABLE managed_service_subscription_notices (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('renewal_failed_grace','suspended','release_warning')),
  period_start INTEGER NOT NULL,
  notify_user_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(subscription_id, kind, period_start)
);
CREATE TABLE managed_service_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  subscription_type TEXT NOT NULL,
  offering_id TEXT NOT NULL,
  price_version TEXT NOT NULL,
  interval TEXT NOT NULL CHECK(interval IN ('month')),
  current_period_start INTEGER NOT NULL,
  current_period_end INTEGER NOT NULL,
  renewal_state TEXT NOT NULL CHECK(renewal_state IN ('active','renewing','grace','suspended','cancelled')),
  grace_days INTEGER NOT NULL CHECK(grace_days >= 0),
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(cancel_at_period_end IN (0,1)),
  upstream_commitment_json TEXT,
  last_renewal_operation_id TEXT,
  notify_user_id TEXT,
  grace_started_at INTEGER,
  suspended_at INTEGER,
  release_warning_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(tenant_id, resource_id)
);
CREATE TABLE market_radar_signals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  search_surge_pct INTEGER NOT NULL CHECK(search_surge_pct >= 0),
  saturation_index INTEGER NOT NULL CHECK(saturation_index BETWEEN 0 AND 100),
  arr_low_cents INTEGER NOT NULL CHECK(arr_low_cents > 0),
  arr_high_cents INTEGER NOT NULL CHECK(arr_high_cents >= arr_low_cents),
  source_url TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1)),
  observed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE marketplace_forks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  listing_id TEXT NOT NULL REFERENCES marketplace_listings(id),
  blueprint_id TEXT NOT NULL,
  artifact_json TEXT NOT NULL,
  certificate_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, listing_id)
);
CREATE TABLE marketplace_license_overpayments (
  provider_event_id TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL REFERENCES marketplace_license_purchases(id),
  tenant_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  status TEXT NOT NULL DEFAULT 'refund_required' CHECK(status IN ('refund_required','refunded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, provider TEXT NOT NULL DEFAULT 'lemon_squeezy', provider_variant_id TEXT, currency TEXT NOT NULL DEFAULT 'USD');
CREATE TABLE marketplace_license_purchases (
  id TEXT PRIMARY KEY,
  provider_event_id TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  listing_id TEXT NOT NULL REFERENCES marketplace_listings(id),
  buyer_space_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, provider TEXT NOT NULL DEFAULT 'lemon_squeezy', provider_variant_id TEXT, currency TEXT NOT NULL DEFAULT 'USD');
CREATE TABLE marketplace_license_refund_cases (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider = 'lemon_squeezy'),
  provider_order_id TEXT NOT NULL,
  webhook_body_sha256 TEXT NOT NULL UNIQUE CHECK (length(webhook_body_sha256) = 64),
  purchase_id TEXT REFERENCES marketplace_license_purchases(id),
  tenant_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  order_amount_cents INTEGER CHECK (order_amount_cents IS NULL OR order_amount_cents > 0),
  refund_amount_cents INTEGER CHECK (refund_amount_cents IS NULL OR refund_amount_cents > 0),
  currency TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('review_required', 'unmatched_purchase', 'policy_conflict')),
  review_reason TEXT NOT NULL CHECK (review_reason IN (
    'policy_pending', 'purchase_not_observed', 'tenant_mismatch', 'purchase_identity_mismatch',
    'order_amount_mismatch', 'refund_amount_invalid', 'refund_exceeds_purchase', 'unsupported_currency'
  )),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE marketplace_listings (
  id TEXT PRIMARY KEY,
  space_type_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  long_description TEXT,
  category TEXT NOT NULL DEFAULT 'other',
  tags_json TEXT NOT NULL DEFAULT '[]',
  pricing TEXT NOT NULL DEFAULT 'free',      -- 'free', 'paid'
  preview_config_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',    -- 'pending', 'published', 'rejected'
  reviewed_by TEXT,
  review_note TEXT,
  install_count INTEGER NOT NULL DEFAULT 0,
  avg_rating REAL NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  embedding_json TEXT,                       -- Vectorize index vector (stored for re-indexing)
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, pricing_model TEXT NOT NULL DEFAULT 'freemium_tiered'
  CHECK (pricing_model IN ('freemium_tiered', 'fixed_license')), price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0), plan_gated_features_json TEXT NOT NULL DEFAULT '[]', blueprint_id TEXT, conformance_artifact_json TEXT, conformance_certificate_json TEXT, developer_user_id TEXT, ls_license_product_id TEXT, ls_license_variant_id TEXT, ls_license_provisioning_token TEXT, ls_license_provisioning_started_at INTEGER);
CREATE VIRTUAL TABLE marketplace_listings_fts USING fts5(
  id UNINDEXED, name, description, category, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE marketplace_reviews (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  reviewer_name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (listing_id) REFERENCES marketplace_listings (id) ON DELETE CASCADE
);
CREATE TABLE marketplace_template_subscription_refund_cases (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider = 'lemon_squeezy'),
  provider_event_id TEXT NOT NULL,
  provider_invoice_id TEXT,
  provider_subscription_id TEXT,
  webhook_body_sha256 TEXT NOT NULL UNIQUE CHECK (length(webhook_body_sha256) = 64),
  template_subscription_id TEXT REFERENCES template_subscriptions(id),
  space_id TEXT,
  listing_id TEXT REFERENCES marketplace_listings(id),
  refund_amount_cents INTEGER CHECK (refund_amount_cents IS NULL OR refund_amount_cents > 0),
  currency TEXT NOT NULL CHECK (length(currency) BETWEEN 1 AND 8),
  state TEXT NOT NULL CHECK (state IN ('review_required', 'unmatched_subscription', 'policy_conflict')),
  review_reason TEXT NOT NULL CHECK (review_reason IN (
    'policy_pending', 'subscription_not_observed', 'space_mismatch', 'subscription_identity_conflict',
    'invoice_identity_missing', 'refund_amount_unknown', 'refund_amount_invalid', 'unsupported_currency'
  )),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  transport TEXT NOT NULL DEFAULT 'stdio',  -- 'stdio', 'http', 'sse'
  url TEXT,                                  -- for http/sse transport
  command TEXT,                              -- for stdio transport
  args_json TEXT,                            -- JSON array of command args
  env_json TEXT,                             -- JSON object of env vars (refs to credentials)
  enabled INTEGER NOT NULL DEFAULT 1,
  last_connected_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, auth_type TEXT NOT NULL DEFAULT 'none', auth_secret_name TEXT, connector_provider TEXT NOT NULL DEFAULT 'direct'
  CHECK (connector_provider IN ('direct', 'composio', 'pipedream')), provider_connection_id TEXT);
CREATE TABLE media_transcription_claims (
  claim_key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE modal_sandbox_operation_events (
  event_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  region TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','reserved','creating','running','stopping','stopped','unknown','failed')),
  revision INTEGER NOT NULL CHECK(revision>=0),
  error_code TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(operation_id,revision)
);
CREATE TABLE modal_sandbox_operations (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  region TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  request_json TEXT NOT NULL CHECK(length(request_json)<=8192),
  record_json TEXT NOT NULL CHECK(length(record_json)<=8192),
  provider_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','reserved','creating','running','stopping','stopped','unknown','failed')),
  revision INTEGER NOT NULL CHECK(revision>=0),
  reserved_credits INTEGER NOT NULL CHECK(reserved_credits>0),
  actual_credits INTEGER CHECK(actual_credits IS NULL OR actual_credits>=0),
  overrun_credits INTEGER CHECK(overrun_credits IS NULL OR overrun_credits>=0),
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id,space_id,project_id,idempotency_key)
);
CREATE TABLE nemail_addresses (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  inbox_id TEXT NOT NULL REFERENCES nemail_inboxes(id),
  address TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE TABLE nemail_api_keys (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  key_hash TEXT NOT NULL UNIQUE,        -- SHA-256 hex of the full key; the key itself is never stored
  key_prefix TEXT NOT NULL,             -- first 8 characters, display only
  scopes_json TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  revoked_at TEXT
);
CREATE TABLE nemail_attachments (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  message_id TEXT NOT NULL REFERENCES nemail_messages(id),
  filename TEXT,
  content_type TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, sha256 TEXT, disposition TEXT);
CREATE TABLE nemail_deliveries (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  inbox_id TEXT NOT NULL REFERENCES nemail_inboxes(id),
  message_id TEXT REFERENCES nemail_messages(id),
  recipient TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','bounced','complained','failed','unknown')),
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, error_code TEXT);
CREATE TABLE nemail_domains (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  domain TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE nemail_drafts (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  inbox_id TEXT NOT NULL REFERENCES nemail_inboxes(id),
  in_reply_to_message_id TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  text_body TEXT,
  html_body TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','discarded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, cc_json TEXT NOT NULL DEFAULT '[]', bcc_json TEXT NOT NULL DEFAULT '[]', sent_message_id TEXT);
CREATE TABLE "nemail_events" (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('email.message.received','email.delivery.sent','email.delivery.failed','email.delivery.bounced','email.delivery.complained')),
  inbox_id TEXT NOT NULL REFERENCES nemail_inboxes(id),
  message_id TEXT REFERENCES nemail_messages(id),
  thread_id TEXT REFERENCES nemail_threads(id),
  delivery_id TEXT REFERENCES nemail_deliveries(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  dispatched_at TEXT
);
CREATE TABLE nemail_idempotency (
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  idem_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','completed')),
  response_status INTEGER,
  response_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (nemail_tenant_id, idem_key, operation)
);
CREATE TABLE nemail_inboxes (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  domain TEXT NOT NULL,
  local_part TEXT NOT NULL,
  address TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  sending_paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
, sending_pause_reason TEXT);
CREATE TABLE nemail_messages (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  inbox_id TEXT NOT NULL REFERENCES nemail_inboxes(id),
  thread_id TEXT REFERENCES nemail_threads(id),
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  message_id_header TEXT,
  in_reply_to TEXT,
  references_json TEXT,
  from_address TEXT,
  to_json TEXT,
  subject TEXT,
  raw_r2_key TEXT,
  raw_sha256 TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'stored' CHECK (state IN ('stored','parsed','parse_error','rejected')),
  error_code TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
, from_name TEXT, cc_json TEXT, text_body TEXT, html_body TEXT, sender_auth_json TEXT);
CREATE TABLE nemail_suppressions (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  address TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('hard_bounce','complaint','manual')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (nemail_tenant_id, address)
);
CREATE TABLE nemail_tenants (
  id TEXT PRIMARY KEY,
  org_id TEXT REFERENCES orgs(id),
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  daily_send_limit_override INTEGER,
  sending_paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, sending_paused_reason TEXT, sending_paused_at TEXT, sending_resumed_at TEXT);
CREATE TABLE nemail_threads (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  inbox_id TEXT NOT NULL REFERENCES nemail_inboxes(id),
  subject TEXT NOT NULL DEFAULT '',
  last_message_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE nemail_usage (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  meter TEXT NOT NULL DEFAULT 'email.message.sent',
  quantity INTEGER NOT NULL DEFAULT 1,
  message_id TEXT NOT NULL REFERENCES nemail_messages(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('sent','unknown')),
  period TEXT NOT NULL,                 -- UTC YYYY-MM
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (nemail_tenant_id, meter, message_id)
);
CREATE TABLE nemail_webhook_attempts (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  delivery_id TEXT NOT NULL REFERENCES nemail_webhook_deliveries(id),
  attempt_no INTEGER NOT NULL,
  attempted_at TEXT NOT NULL,
  status_code INTEGER,
  error_code TEXT,
  UNIQUE (delivery_id, attempt_no)
);
CREATE TABLE nemail_webhook_deliveries (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  webhook_id TEXT NOT NULL REFERENCES nemail_webhooks(id),
  event_id TEXT NOT NULL REFERENCES nemail_events(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','dead_letter','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt_at TEXT,
  next_attempt_at TEXT NOT NULL,
  claimed_until TEXT,
  last_status_code INTEGER,
  last_error TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (webhook_id, event_id)
);
CREATE TABLE nemail_webhooks (
  id TEXT PRIMARY KEY,
  nemail_tenant_id TEXT NOT NULL REFERENCES nemail_tenants(id),
  url TEXT NOT NULL,
  event_types_json TEXT NOT NULL,
  secret_ciphertext TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
, inbox_id TEXT REFERENCES nemail_inboxes(id));
CREATE TABLE "notification_delivery_attempts" (
  tenant_id TEXT NOT NULL,
  notification_id TEXT NOT NULL CHECK(length(notification_id) BETWEEN 1 AND 200),
  channel TEXT NOT NULL CHECK(length(channel) BETWEEN 1 AND 32),
  provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 64),
  outcome TEXT NOT NULL CHECK(outcome IN ('provider_accepted', 'provider_rejected', 'attempt_ambiguous', 'not_sent', 'dead_lettered', 'persisted')),
  attempt_count INTEGER NOT NULL CHECK(attempt_count > 0),
  queue_attempts INTEGER NOT NULL CHECK(queue_attempts > 0),
  last_http_status INTEGER CHECK(last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599),
  provider_receipt_id TEXT CHECK(provider_receipt_id IS NULL OR length(provider_receipt_id) <= 128),
  failure_code TEXT CHECK(failure_code IS NULL OR length(failure_code) <= 80),
  first_attempt_at TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  accepted_at TEXT,
  updated_at TEXT NOT NULL, delivery_status TEXT CHECK(delivery_status IS NULL OR delivery_status IN ('sent','delivered','read','failed')), delivery_status_at TEXT,
  PRIMARY KEY (tenant_id, notification_id, channel, provider)
) WITHOUT ROWID;
CREATE TABLE notification_kind_preferences (
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  channels_json TEXT NOT NULL,
  muted_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, kind)
);
CREATE TABLE notification_preferences (
  space_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  alert_decision INTEGER NOT NULL DEFAULT 1 CHECK (alert_decision IN (0, 1)),
  alert_failure INTEGER NOT NULL DEFAULT 1 CHECK (alert_failure IN (0, 1)),
  alert_sign_in INTEGER NOT NULL DEFAULT 1 CHECK (alert_sign_in IN (0, 1)),
  alert_credits INTEGER NOT NULL DEFAULT 1 CHECK (alert_credits IN (0, 1)),
  alert_routine INTEGER NOT NULL DEFAULT 1 CHECK (alert_routine IN (0, 1)),
  quiet_enabled INTEGER NOT NULL DEFAULT 0 CHECK (quiet_enabled IN (0, 1)),
  quiet_start TEXT NOT NULL DEFAULT '22:00',
  quiet_end TEXT NOT NULL DEFAULT '07:00',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  digest_enabled INTEGER NOT NULL DEFAULT 0 CHECK (digest_enabled IN (0, 1)),
  digest_time TEXT NOT NULL DEFAULT '08:00',
  digest_channel TEXT NOT NULL DEFAULT 'in_app',
  -- Local date (YYYY-MM-DD, in `timezone`) of the last digest claimed; one digest per local day.
  digest_last_local_date TEXT,
  updated_at INTEGER NOT NULL, alert_mention INTEGER NOT NULL DEFAULT 1 CHECK (alert_mention IN (0, 1)),
  PRIMARY KEY (space_id, user_id)
);
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,            -- 'system', 'billing', 'space', 'agent', 'team'
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TEXT,
  action_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE oauth_providers (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,                    -- 'google', 'github', 'microsoft', 'custom'
  client_id TEXT NOT NULL,
  client_secret_ref TEXT NOT NULL,           -- references credentials table
  scopes_json TEXT NOT NULL DEFAULT '["openid","email","profile"]',
  redirect_uri TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE oauth_sessions (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  state TEXT NOT NULL UNIQUE,
  code_verifier TEXT,
  redirect_after TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE openrouter_generation_receipts (
  usage_event_id TEXT NOT NULL,
  generation_id TEXT NOT NULL CHECK (length(generation_id) BETWEEN 5 AND 128 AND generation_id GLOB 'gen-*'),
  model_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (usage_event_id, generation_id)
);
CREATE TABLE openrouter_reconciliation_reports (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 160),
  report_day TEXT NOT NULL CHECK(length(report_day)=10),
  usage_count INTEGER NOT NULL CHECK(usage_count>=0),
  provider_cost_micros INTEGER NOT NULL CHECK(provider_cost_micros>=0),
  activity_cost_micros INTEGER CHECK(activity_cost_micros IS NULL OR activity_cost_micros>=0),
  mismatch_micros INTEGER CHECK(mismatch_micros IS NULL OR mismatch_micros>=0),
  mismatch_rate REAL CHECK(mismatch_rate IS NULL OR mismatch_rate>=0),
  missing_generation_count INTEGER NOT NULL CHECK(missing_generation_count>=0),
  missing_generations_json TEXT NOT NULL CHECK(json_valid(missing_generations_json) AND length(missing_generations_json)<=32768),
  missing_generations_truncated INTEGER NOT NULL CHECK(missing_generations_truncated IN (0,1)),
  alert INTEGER NOT NULL CHECK(alert IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE TABLE org_members (
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'viewer',
  invited_at TEXT NOT NULL DEFAULT (datetime('now')),
  joined_at  TEXT,
  PRIMARY KEY (org_id, user_id)
);
CREATE TABLE orgs (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  owner_id   TEXT NOT NULL,
  plan_tier  TEXT NOT NULL DEFAULT 'free',
  status     TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, updated_at TEXT, allow_quota_overage INTEGER NOT NULL DEFAULT 0, suspension_reason TEXT, qa_lab INTEGER NOT NULL DEFAULT 0 CHECK (qa_lab IN (0, 1)));
CREATE TABLE password_reset_tokens (
  id                TEXT PRIMARY KEY,
  product_space_id  TEXT NOT NULL,
  end_user_id       TEXT NOT NULL,
  token_hash        TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at        TEXT NOT NULL,
  used_at           TEXT
, pending_password_hash TEXT);
CREATE TABLE plan_class_revisions (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id, revision)
);
CREATE TABLE plan_classes (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE platform_failures (
  id            TEXT PRIMARY KEY,
  message_type  TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  failure_reason TEXT,
  failed_at     TEXT NOT NULL DEFAULT (datetime('now')),
  retry_count   INTEGER NOT NULL DEFAULT 0,
  reviewed      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE platform_provenance (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL, project_id TEXT NOT NULL, invoker_id TEXT NOT NULL, actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL, canonical_payload TEXT NOT NULL, previous_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL UNIQUE, checkpoint_signature TEXT, signing_key_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE portal_domains (
  kind TEXT NOT NULL CHECK (kind IN ('domain', 'subdomain')),
  hostname TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (kind, hostname)
);
CREATE TABLE "processed_webhook_events" (
  provider     TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  event_type   TEXT NOT NULL DEFAULT '',
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (provider, event_id, event_type)
);
CREATE TABLE product_account_security_outbox (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_space_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  security_generation INTEGER NOT NULL CHECK (security_generation > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_token TEXT,
  lease_until TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  UNIQUE (product_space_id, end_user_id, security_generation)
);
CREATE TABLE product_auth_email_outbox (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_space_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  token_id TEXT NOT NULL UNIQUE,
  message_kind TEXT NOT NULL CHECK (message_kind IN ('password_reset', 'email_verification')),
  recipient_hash TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'accepted', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_token TEXT,
  lease_until TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT
, provider_receipt_id TEXT);
CREATE TABLE product_end_users (
  product_space_id TEXT NOT NULL,
  end_user_id      TEXT NOT NULL,
  email            TEXT,
  display_name     TEXT,
  first_seen_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at     TEXT,
  -- Consent for the builder to read this user's conversation metadata (one leg of the
  -- conversation-access triple-gate below) — distinct from feature-flag/staff-approval legs.
  consented_at     TEXT,
  suspended_at     TEXT, password_hash TEXT, email_verified_at TEXT, deleted_at TEXT, phone_e164 TEXT, phone_verified_at TEXT, preferred_language TEXT, security_generation INTEGER NOT NULL DEFAULT 0 CHECK (security_generation >= 0), erasure_started_at TEXT,
  PRIMARY KEY (product_space_id, end_user_id)
);
CREATE TABLE product_link_migration_issues (
  space_id TEXT PRIMARY KEY,
  recorded_parent_space_id TEXT,
  recorded_product_id TEXT,
  reason TEXT NOT NULL,
  recorded_product_slug TEXT,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE product_user_subscriptions (
  product_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'free',
  status TEXT NOT NULL DEFAULT 'active',
  provider TEXT,
  provider_customer_id TEXT,
  provider_subscription_id TEXT,
  current_period_end TEXT,
  provider_event_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (product_id, end_user_id),
  UNIQUE(provider, provider_subscription_id)
);
CREATE TABLE product_webhooks (
  id               TEXT PRIMARY KEY,
  product_space_id TEXT NOT NULL,
  url              TEXT NOT NULL,
  event_types_json TEXT NOT NULL DEFAULT '[]',
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  spacetype_id TEXT NOT NULL,
  name TEXT NOT NULL,
  product_slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, suspension_reason TEXT);
CREATE TABLE project_access (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, user_id TEXT NOT NULL,
  role_rank INTEGER NOT NULL, visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  PRIMARY KEY (tenant_id, space_id, project_id, user_id)
);
CREATE TABLE project_agent_email_addresses (
  address_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, space_id, agent_id, project_id)
);
CREATE TABLE project_main_private_state_backups (
  backup_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  jurisdiction TEXT NOT NULL CHECK(jurisdiction IN ('global','eu')),
  allocation_generation INTEGER NOT NULL CHECK(allocation_generation >= 0),
  image_fingerprint TEXT NOT NULL CHECK(length(image_fingerprint) = 64),
  toolchain_fingerprint TEXT NOT NULL CHECK(length(toolchain_fingerprint) = 64),
  key_version TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  ciphertext_bytes INTEGER NOT NULL CHECK(ciphertext_bytes > 0),
  file_count INTEGER NOT NULL CHECK(file_count BETWEEN 1 AND 20),
  state TEXT NOT NULL CHECK(state IN ('available','expired','erasure_notified','delete_pending','deleted')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(tenant_id,space_id,project_id,request_id)
);
CREATE TABLE project_main_private_state_manifest_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  previous_version INTEGER NOT NULL CHECK(previous_version >= 0),
  new_version INTEGER NOT NULL CHECK(new_version > previous_version),
  path_count INTEGER NOT NULL CHECK(path_count BETWEEN 0 AND 20),
  manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256) = 64),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id,space_id,project_id,new_version)
);
CREATE TABLE project_main_private_state_manifests (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  paths_json TEXT NOT NULL CHECK(length(paths_json) <= 8192),
  version INTEGER NOT NULL CHECK(version > 0),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,project_id)
);
CREATE TABLE project_main_restart_recipe_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  previous_version INTEGER NOT NULL CHECK(previous_version >= 0),
  new_version INTEGER NOT NULL CHECK(new_version > previous_version),
  recipe_count INTEGER NOT NULL CHECK(recipe_count BETWEEN 0 AND 10),
  recipes_sha256 TEXT NOT NULL CHECK(length(recipes_sha256) = 64),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE project_main_restart_recipe_sets (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  recipes_json TEXT NOT NULL CHECK(length(recipes_json) <= 12000),
  version INTEGER NOT NULL CHECK(version > 0),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,project_id)
);
CREATE TABLE project_main_runtime_profile_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  previous_profile TEXT,
  new_profile TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
, previous_image_profile_id TEXT, new_image_profile_id TEXT NOT NULL DEFAULT 'base');
CREATE TABLE project_main_runtime_profiles (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  profile TEXT NOT NULL CHECK(profile IN ('lite','standard-1','standard-2','standard-3','standard-4')),
  version INTEGER NOT NULL CHECK(version > 0),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL, image_profile_id TEXT NOT NULL DEFAULT 'base',
  PRIMARY KEY(tenant_id,space_id,project_id)
);
CREATE TABLE project_main_runtime_registry (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  runtime_kind TEXT NOT NULL CHECK(runtime_kind='dynamic_sandbox'),
  runtime_object_name TEXT NOT NULL,
  allocation_generation INTEGER NOT NULL DEFAULT 0 CHECK(allocation_generation >= 0),
  fencing_token INTEGER NOT NULL DEFAULT 0 CHECK(fencing_token >= 0),
  active_branch TEXT NOT NULL DEFAULT 'main',
  state TEXT NOT NULL DEFAULT 'registered' CHECK(state IN ('registered','active','sleeping','recovery_required','erased')),
  last_seen_at TEXT NOT NULL, allocation_token TEXT, budget_reservation_id TEXT,
  PRIMARY KEY(tenant_id,space_id,project_id),
  UNIQUE(runtime_kind,runtime_object_name)
);
CREATE TABLE project_steward_decisions (
  decision_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  review_key TEXT NOT NULL,
  recommendation TEXT NOT NULL CHECK (recommendation IN ('inspect_routine','review_blocked_work','owner_check_in')),
  action TEXT NOT NULL CHECK (action IN ('acknowledge','snooze','dismiss')),
  actor_id TEXT NOT NULL,
  note TEXT,
  snoozed_until INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (space_id, project_id, review_key)
);
CREATE TABLE project_steward_runs (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  last_successful_run_at INTEGER,
  claimed_day TEXT,
  claim_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  report_json TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE provider_event_dead_letters (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL DEFAULT '',
  resource_ref TEXT,
  reason TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (provider, event_id, event_type, reason)
);
CREATE TABLE provisioner_cleanup_outbox (
  tenant_id       TEXT NOT NULL,
  space_id        TEXT NOT NULL,
  step            TEXT NOT NULL,
  target          TEXT NOT NULL DEFAULT '',
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error      TEXT,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, space_id, step, target)
) WITHOUT ROWID;
CREATE TABLE public_api_chats (
  session_id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE public_api_key_minute (
  key_id TEXT NOT NULL,
  minute TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (key_id, minute)
);
CREATE TABLE public_api_key_usage (
  key_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (key_id, usage_date)
);
CREATE TABLE public_api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at TEXT,
  daily_request_limit INTEGER NOT NULL DEFAULT 10000 CHECK (daily_request_limit BETWEEN 1 AND 1000000),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT
, space_id TEXT, bot_id TEXT, per_minute_limit INTEGER NOT NULL DEFAULT 60 CHECK (per_minute_limit BETWEEN 1 AND 600));
CREATE TABLE public_api_runs (
  run_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (session_id, run_id)
);
CREATE TABLE queue_events_log (
  id           TEXT PRIMARY KEY,
  event_type   TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'processed',
  processed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE queue_health_checks (
  triggered_at TEXT PRIMARY KEY,
  observed_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('cloudflare_graphql_analytics', 'unavailable')),
  status TEXT NOT NULL CHECK (status IN ('unknown', 'incomplete', 'degraded')),
  unavailable_reason TEXT,
  metrics_json TEXT NOT NULL,
  alert_count INTEGER NOT NULL CHECK (alert_count >= 0),
  alerts_json TEXT NOT NULL
);
CREATE TABLE recipe_installations (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL CHECK(recipe_id IN ('shopify_order_to_shipstation','dental_receptionist_desk','ecommerce_returns_assistant')),
  recipe_config_json TEXT NOT NULL,
  installed_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(space_id, project_id, recipe_id)
);
CREATE TABLE run_timeline_steps (
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('model_call','tool_call','step')),
  name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  status TEXT NOT NULL CHECK (status IN ('ok','error')),
  error_code TEXT,
  model TEXT,
  provider TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd_micro INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  PRIMARY KEY (run_id, step_index)
);
CREATE TABLE sandbox_agent37_usage_snapshots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  connection_ref_sha256 TEXT NOT NULL CHECK(length(connection_ref_sha256)=64),
  period_start TEXT NOT NULL CHECK(length(period_start)=10),
  period_end TEXT NOT NULL CHECK(length(period_end)=10),
  total_cost_micros INTEGER NOT NULL CHECK(total_cost_micros>=0),
  usage_json TEXT NOT NULL CHECK(json_valid(usage_json)),
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  source_api TEXT NOT NULL CHECK(source_api='agent37.usage'),
  observed_at TEXT NOT NULL,
  UNIQUE(tenant_id,connection_ref_sha256,period_start,period_end,evidence_sha256)
);
CREATE TABLE sandbox_agentport_operations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  computer_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('share','revoke')),
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  status TEXT NOT NULL CHECK(status IN ('pending','complete','unknown')),
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, request_json TEXT NOT NULL DEFAULT '{}', lease_until TEXT, next_reconcile_at TEXT, reconcile_attempts INTEGER NOT NULL DEFAULT 0 CHECK(reconcile_attempts >= 0),
  UNIQUE(tenant_id, owner_id, computer_id, idempotency_key)
);
CREATE TABLE sandbox_agentport_shares (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  computer_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  agentport_principal_id TEXT NOT NULL,
  agentport_agent_id TEXT NOT NULL,
  agentport_account_id TEXT NOT NULL,
  owner_link_id TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','active','revoking','revoked','unknown')),
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE(tenant_id, computer_id)
);
CREATE TABLE sandbox_allocation_reconciliation_receipts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  computer_id TEXT NOT NULL,
  allocation_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  observed_state TEXT NOT NULL CHECK (observed_state IN ('running','sleeping','deleted','error','unknown')),
  reason_code TEXT,
  observed_at TEXT NOT NULL,
  UNIQUE (tenant_id,allocation_id,generation)
);
CREATE TABLE sandbox_allocations (
  id TEXT PRIMARY KEY,
  computer_id TEXT NOT NULL REFERENCES sandbox_computers(id),
  connection_id TEXT NOT NULL REFERENCES sandbox_connections(id),
  provider TEXT NOT NULL,
  external_id TEXT,
  generation INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('intent','active','sleeping','destroyed','unknown','error')),
  endpoint_ciphertext TEXT,
  endpoint_iv TEXT,
  operation_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, image_digest TEXT,
  UNIQUE(computer_id,generation)
);
CREATE TABLE sandbox_artifact_transfers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  computer_id TEXT NOT NULL REFERENCES sandbox_computers(id),
  allocation_id TEXT NOT NULL REFERENCES sandbox_allocations(id),
  allocation_generation INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('import','stage_output')),
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','complete','staged','published','conflicted','indeterminate','failed')),
  workspace_session_id TEXT,
  workspace_fence INTEGER,
  base_revision INTEGER,
  stage_id TEXT,
  request_json TEXT NOT NULL,
  receipt_json TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, agentport_agent_id TEXT,
  UNIQUE(computer_id,idempotency_key)
);
CREATE TABLE sandbox_billing_reconciliations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  statement_ref_hash TEXT NOT NULL,
  measured_micros INTEGER NOT NULL CHECK (measured_micros >= 0),
  provider_micros INTEGER NOT NULL CHECK (provider_micros >= 0),
  variance_micros INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK (currency = 'USD'),
  status TEXT NOT NULL CHECK (status IN ('matched','variance')),
  observed_at TEXT NOT NULL,
  UNIQUE (tenant_id,provider,period_start,period_end,statement_ref_hash)
);
CREATE TABLE sandbox_computers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  space_id TEXT,
  project_id TEXT,
  branch TEXT NOT NULL DEFAULT 'main',
  template_id TEXT NOT NULL,
  template_version TEXT NOT NULL,
  ownership TEXT NOT NULL CHECK (ownership IN ('provider_native','customer_owned','naelao_managed','delegated')),
  filesystem_id TEXT NOT NULL,
  filesystem_mode TEXT NOT NULL CHECK (filesystem_mode IN ('snapshot_diff','managed_volume','live_mount')),
  provider_preference TEXT NOT NULL DEFAULT 'auto',
  state TEXT NOT NULL CHECK (state IN ('configured','provisioning','starting','running','syncing','sleeping','stopping','recovery_required','deleting','deleted','error')),
  resources_json TEXT NOT NULL,
  idle_timeout_seconds INTEGER NOT NULL DEFAULT 900 CHECK (idle_timeout_seconds BETWEEN 300 AND 86400),
  allocation_generation INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
, connection_id TEXT REFERENCES sandbox_connections(id), active_operation_id TEXT);
CREATE TABLE sandbox_connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('agent37','opensandbox','cloudflare','local','webcontainer')),
  ownership TEXT NOT NULL CHECK (ownership IN ('provider_native','customer_owned','naelao_managed','delegated')),
  status TEXT NOT NULL CHECK (status IN ('configured','configured_unverified','verified','unavailable','revoked')),
  region TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  credential_ciphertext TEXT,
  credential_iv TEXT,
  credential_key_version TEXT NOT NULL DEFAULT 'sandbox-credentials-v1',
  idempotency_key TEXT,
  payload_hash TEXT,
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, control_plane_verified_at TEXT, credential_check_status TEXT NOT NULL DEFAULT 'not_checked'
  CHECK(credential_check_status IN ('not_checked','verified','failed')), credential_check_error_code TEXT, execution_key_check_status TEXT NOT NULL DEFAULT 'not_checked'
  CHECK(execution_key_check_status IN ('not_checked','verified','failed')), execution_key_verified_at TEXT, execution_key_check_error_code TEXT);
CREATE TABLE sandbox_executions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  computer_id TEXT NOT NULL REFERENCES sandbox_computers(id),
  run_id TEXT,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','indeterminate')),
  exit_code INTEGER,
  stdout_ref TEXT,
  stderr_ref TEXT,
  truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0,1)),
  publication_id TEXT,
  workspace_state TEXT NOT NULL DEFAULT 'unchanged' CHECK (workspace_state IN ('unchanged','published','conflicted','recovery_required')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, result_ciphertext TEXT, result_iv TEXT, request_ciphertext TEXT, request_iv TEXT, provider_execution_name TEXT, recovery_after TEXT, allocation_id TEXT REFERENCES sandbox_allocations(id), allocation_generation INTEGER, agentport_agent_id TEXT, account TEXT,
  UNIQUE(computer_id,idempotency_key)
);
CREATE TABLE sandbox_filesystems (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  space_id TEXT,
  project_id TEXT,
  branch TEXT NOT NULL DEFAULT 'main',
  mode TEXT NOT NULL CHECK (mode IN ('snapshot_diff','managed_volume','live_mount')),
  consistency TEXT NOT NULL CHECK (consistency IN ('file_cas','exclusive_workspace')),
  status TEXT NOT NULL CHECK (status IN ('active','recovery_required','retired')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE sandbox_grants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  computer_id TEXT REFERENCES sandbox_computers(id),
  filesystem_id TEXT REFERENCES sandbox_filesystems(id),
  grantee_type TEXT NOT NULL CHECK (grantee_type IN ('user','agent','api_key','agentport_service')),
  grantee_id TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE sandbox_operations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  computer_id TEXT NOT NULL REFERENCES sandbox_computers(id),
  operation TEXT NOT NULL CHECK (operation IN ('create','start','sleep','delete','sync','recover')),
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','running','complete','failed','indeterminate','conflicted')),
  generation INTEGER NOT NULL,
  error_code TEXT,
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, lease_until TEXT, recovery_after TEXT, agentport_agent_id TEXT,
  UNIQUE(tenant_id,idempotency_key)
);
CREATE TABLE sandbox_provider_cost_receipts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('agent37','opensandbox','cloudflare')),
  statement_ref_hash TEXT NOT NULL CHECK(length(statement_ref_hash)=64),
  receipt_ref_hash TEXT NOT NULL CHECK(length(receipt_ref_hash)=64),
  account_ref_hash TEXT NOT NULL CHECK(length(account_ref_hash)=64),
  allocation_ref_hash TEXT CHECK(allocation_ref_hash IS NULL OR length(allocation_ref_hash)=64),
  usage_kind TEXT NOT NULL CHECK(usage_kind IN ('compute','idle','storage','network','other')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  quantity_micros INTEGER NOT NULL CHECK(quantity_micros >= 0),
  provider_cost_micros INTEGER NOT NULL CHECK(provider_cost_micros >= 0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  provenance TEXT NOT NULL DEFAULT 'operator_imported' CHECK(provenance='operator_imported'),
  imported_by TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  UNIQUE(tenant_id,provider,statement_ref_hash,receipt_ref_hash)
);
CREATE TABLE sandbox_provider_deletion_manual_receipts (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  evidence_ref_hash TEXT NOT NULL CHECK (length(evidence_ref_hash)=64),
  operator_id_hash TEXT NOT NULL CHECK (length(operator_id_hash)=64),
  observed_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE TABLE sandbox_provider_deletion_operations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT,
  project_id TEXT,
  computer_id TEXT NOT NULL,
  allocation_id TEXT NOT NULL,
  connection_id TEXT,
  provider TEXT NOT NULL CHECK (provider IN ('agent37','opensandbox','cloudflare','local','webcontainer')),
  external_id TEXT,
  generation INTEGER NOT NULL,
  operation_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','dispatching','deletion_requested','indeterminate','confirmed_deleted','retained')),
  reason_code TEXT,
  last_observed_state TEXT,
  delete_dispatched_at TEXT,
  last_reconciled_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE sandbox_publications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  filesystem_id TEXT NOT NULL REFERENCES sandbox_filesystems(id),
  computer_id TEXT REFERENCES sandbox_computers(id),
  branch TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','published','conflicted','recovery_required')),
  changes_json TEXT NOT NULL,
  applied_paths_json TEXT NOT NULL DEFAULT '[]',
  conflicts_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, idempotency_key TEXT, snapshot_id TEXT, publication_mode TEXT NOT NULL DEFAULT 'legacy'
  CHECK (publication_mode IN ('legacy','coordinator')));
CREATE TABLE sandbox_template_audit (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  version TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('verified','disabled','deprecated')),
  actor TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(template_id,version) REFERENCES sandbox_template_versions(template_id,version)
);
CREATE TABLE sandbox_template_versions (
  template_id TEXT NOT NULL,
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  provider_constraints_json TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','verified','deprecated','disabled')),
  created_at TEXT NOT NULL, evidence_json TEXT NOT NULL DEFAULT '[]', verified_by TEXT, verified_at TEXT, valid_until TEXT,
  PRIMARY KEY(template_id,version)
);
CREATE TABLE sandbox_usage_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  computer_id TEXT,
  execution_id TEXT,
  connection_id TEXT,
  kind TEXT NOT NULL,
  quantity_micros INTEGER NOT NULL CHECK (quantity_micros >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  rate_version TEXT NOT NULL,
  source_url TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id,id)
);
CREATE TABLE sandbox_workspace_blobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  filesystem_id TEXT NOT NULL REFERENCES sandbox_filesystems(id),
  snapshot_id TEXT REFERENCES sandbox_workspace_snapshots(id),
  object_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  executable INTEGER NOT NULL DEFAULT 0 CHECK (executable IN (0,1)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE sandbox_workspace_publication_blobs (
  publication_id TEXT NOT NULL REFERENCES sandbox_publications(id) ON DELETE CASCADE,
  blob_id TEXT NOT NULL REFERENCES sandbox_workspace_blobs(id),
  PRIMARY KEY(publication_id,blob_id)
);
CREATE TABLE sandbox_workspace_snapshot_entries (
  snapshot_id TEXT NOT NULL REFERENCES sandbox_workspace_snapshots(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  blob_id TEXT NOT NULL REFERENCES sandbox_workspace_blobs(id),
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  executable INTEGER NOT NULL DEFAULT 0 CHECK (executable IN (0,1)),
  PRIMARY KEY(snapshot_id,path)
);
CREATE TABLE sandbox_workspace_snapshots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  filesystem_id TEXT NOT NULL REFERENCES sandbox_filesystems(id),
  computer_id TEXT REFERENCES sandbox_computers(id),
  branch TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','expired','published')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
, coordinator_revision INTEGER);
CREATE TABLE scheduled_job_dispatches (
  job_id TEXT NOT NULL,
  sweep_key INTEGER NOT NULL,
  claim_token TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'running','completed','failed','skipped','outcome_unknown',
    'reconciled_completed','reconciled_no_effect'
  )),
  lease_until INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  run_id TEXT,
  attempt_receipt TEXT,
  resolved_at INTEGER,
  resolved_by TEXT,
  resolution_note TEXT,
  PRIMARY KEY (job_id, sweep_key)
);
CREATE TABLE scheduled_job_outbound_counts (
  job_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (job_id, day)
);
CREATE TABLE scheduled_job_revisions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL,
  parent_revision_id TEXT,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('owner','bot','space_admin','template','system')),
  author_user_id TEXT,
  source_message_id TEXT,
  source_chat_id TEXT,
  schedule_json TEXT NOT NULL DEFAULT '{}',
  rules_json TEXT NOT NULL DEFAULT '{}',
  instruction_text TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('initial','tighten','loosen','mixed','neutral')),
  state TEXT NOT NULL CHECK (state IN ('active','pending_confirmation','superseded','rejected','expired')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  UNIQUE (job_id, revision_no)
);
CREATE TABLE "scheduled_job_runs" (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL, fired_at INTEGER NOT NULL, ok INTEGER NOT NULL, error TEXT,
  duration_ms INTEGER, skipped_busy INTEGER NOT NULL DEFAULT 0
, run_id TEXT, outcome_status TEXT NOT NULL DEFAULT 'completed', attempt_receipt TEXT, resolved_at INTEGER, resolved_by TEXT, resolution_note TEXT, requested_by_user_id TEXT, seed_batch_id TEXT);
CREATE TABLE "scheduled_jobs" (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
  name TEXT NOT NULL, cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1, last_run_at INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')), consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT, agent_id TEXT, goal TEXT
, quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL DEFAULT 'UTC', approved_actions_json TEXT NOT NULL DEFAULT '[]', max_run_credits INTEGER NOT NULL DEFAULT 0, created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT, owner_user_id TEXT, status TEXT NOT NULL DEFAULT 'active', active_revision_id TEXT, pending_revision_id TEXT, next_run_at INTEGER, tz TEXT NOT NULL DEFAULT 'UTC');
CREATE TABLE service_accounts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  key_hash TEXT NOT NULL,                    -- PBKDF2 hash of the service key
  key_prefix TEXT NOT NULL,                  -- first 8 chars for display
  scopes_json TEXT NOT NULL DEFAULT '[]',
  last_used_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT
);
CREATE TABLE sidecar_runtime_execution_profile_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  container_id TEXT NOT NULL,
  previous_max_execution_seconds INTEGER,
  new_max_execution_seconds INTEGER NOT NULL,
  version INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE sidecar_runtime_execution_profiles (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  container_id TEXT NOT NULL,
  max_execution_seconds INTEGER NOT NULL CHECK (max_execution_seconds BETWEEN 1 AND 60),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, space_id, project_id, installation_id, container_id)
);
CREATE TABLE space_action_limit_revisions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  direction TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  source_message_id TEXT,
  confirmed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE space_action_limits (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE space_blackboard_cards (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, space_id, project_id)
);
CREATE TABLE space_blackboard_delivery (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL,
  event_id TEXT NOT NULL, identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','running','delegated')),
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, lease_until INTEGER,
  PRIMARY KEY(tenant_id,space_id,project_id,event_id,identity_id),
  FOREIGN KEY(tenant_id,space_id,event_id,project_id)
    REFERENCES space_blackboard_events(tenant_id,space_id,event_id,project_id) ON DELETE CASCADE
);
CREATE TABLE space_blackboard_event_receipts (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL,
  event_id TEXT NOT NULL, user_id TEXT NOT NULL, read_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,project_id,event_id,user_id),
  FOREIGN KEY(tenant_id,space_id,event_id,project_id)
    REFERENCES space_blackboard_events(tenant_id,space_id,event_id,project_id) ON DELETE CASCADE
);
CREATE TABLE space_blackboard_events (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
  kind TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,event_id,project_id)
);
CREATE TABLE space_blackboard_policies (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL, wake_enabled INTEGER NOT NULL DEFAULT 0 CHECK(wake_enabled IN (0,1)),
  authorized_user_id TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,project_id)
);
CREATE TABLE space_blackboard_policy_uses (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, action_key TEXT NOT NULL,
 payload_hash TEXT NOT NULL, user_id TEXT NOT NULL, used_day TEXT NOT NULL,
 PRIMARY KEY(tenant_id,space_id,project_id,action_key)
);
CREATE TABLE space_blackboard_requests (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, source_project_id TEXT NOT NULL, target_project_id TEXT NOT NULL,
  objective TEXT NOT NULL, expected_result TEXT NOT NULL, deadline TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined','completed','cancelled')),
  response TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id,space_id,id)
);
CREATE TABLE space_blackboard_sharing_policies (
 tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, project_id TEXT NOT NULL,
 authorized_user_id TEXT NOT NULL, peers_json TEXT NOT NULL, daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 0 AND 50), updated_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,space_id,project_id)
);
CREATE TABLE space_blackboard_wakes (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, event_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','running','completed','held')),
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, lease_until INTEGER, updated_at INTEGER NOT NULL, dispatch_accepted INTEGER NOT NULL DEFAULT 0 CHECK(dispatch_accepted IN (0,1)),
  PRIMARY KEY(tenant_id,space_id,project_id,event_id),
  FOREIGN KEY(tenant_id,space_id,event_id,project_id) REFERENCES space_blackboard_events(tenant_id,space_id,event_id,project_id) ON DELETE CASCADE
);
CREATE TABLE space_business_role_reviews (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  membership_created_at TEXT NOT NULL,
  membership_role TEXT NOT NULL,
  blueprint_id TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64),
  business_role_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposal_only' CHECK(status IN ('proposal_only','revoked')),
  grants_applied INTEGER NOT NULL DEFAULT 0 CHECK(grants_applied=0),
  reviewed_by TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at TEXT
);
CREATE TABLE space_chat_retention (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  retention_days INTEGER CHECK (retention_days IS NULL OR retention_days IN (30, 90, 365)),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sweep_attempted_at TEXT,
  last_swept_at TEXT
);
CREATE TABLE space_compliance_policy (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, version INTEGER NOT NULL, vertical TEXT NOT NULL,
  whitelist_only INTEGER NOT NULL CHECK (whitelist_only IN (0,1)), certified_model_ids TEXT NOT NULL,
  air_gapped INTEGER NOT NULL CHECK (air_gapped IN (0,1)), allowed_local_endpoints TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (tenant_id, space_id, version)
);
CREATE TABLE space_credential_keys (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  wrapped_dek TEXT NOT NULL,
  key_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, space_id)
);
CREATE TABLE space_credentials (
  id              TEXT PRIMARY KEY,
  space_id        TEXT NOT NULL,
  tenant_id       TEXT NOT NULL,
  name            TEXT NOT NULL,
  scope           TEXT NOT NULL DEFAULT 'space' CHECK (scope IN ('user', 'space')),
  -- NULL for scope='space'; the owning member's user id for scope='user'.
  user_id         TEXT,
  -- Only meaningful (and only settable by a privileged caller) on scope='space' rows.
  is_override     INTEGER NOT NULL DEFAULT 0,
  encrypted_value TEXT NOT NULL,
  iv              TEXT NOT NULL,
  key_version     TEXT NOT NULL DEFAULT 'v1',
  description     TEXT,
  created_by      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
, shared_with_user_ids TEXT, project_id TEXT, allowed_hosts_json TEXT);
CREATE TABLE space_credit_alerts (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  cycle_start TEXT NOT NULL,
  threshold INTEGER NOT NULL CHECK (threshold IN (50, 80, 100)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, cycle_start, threshold)
);
CREATE TABLE space_default_languages (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  language TEXT NOT NULL
);
CREATE TABLE space_department_leads (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  lead_end_user_id TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (space_id, department_id)
);
CREATE TABLE space_domains (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  provider_hostname_id TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('provisioning','active','pending_dns','suspended','deleted')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, domain)
);
CREATE TABLE space_member_invitation_email_outbox (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  invitation_id TEXT NOT NULL UNIQUE,
  recipient_hash TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'accepted', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_token TEXT,
  lease_until TEXT,
  last_error_code TEXT,
  provider_receipt_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT
);
CREATE TABLE space_member_invitations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  inviter_user_id TEXT NOT NULL,
  recipient_email_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('viewer','member','admin')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  redeemed_by TEXT,
  redeemed_at TEXT,
  revoked_by TEXT,
  revoked_at TEXT
, blueprint_id TEXT, artifact_sha256 TEXT, business_role_id TEXT);
CREATE TABLE space_members (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member',       -- 'member', 'moderator'
  auth_token_hash TEXT,                      -- current magic-link / OAuth token hash
  auth_token_expires_at TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  suspended_at TEXT
);
CREATE TABLE space_message_counts (
  space_id TEXT NOT NULL,
  day TEXT NOT NULL,
  action_key TEXT NOT NULL,
  PRIMARY KEY (space_id, day, action_key)
);
CREATE TABLE space_ownership_transfers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  from_end_user_id TEXT NOT NULL,
  to_end_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE TABLE space_provisioning_leases (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE space_provisioning_outbox (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE space_type_tools (
  id TEXT PRIMARY KEY,
  space_type_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  tool_id TEXT NOT NULL,                     -- references tool_definitions.id
  enabled INTEGER NOT NULL DEFAULT 1,
  config_override_json TEXT,                 -- per-SpaceType tool config overrides
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE spaces (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  spacetype_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active',
  config_json  TEXT NOT NULL DEFAULT '{}',
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  created_by   TEXT
, parent_space_id TEXT, depth INTEGER NOT NULL DEFAULT 0, tenancy_mode TEXT NOT NULL DEFAULT 'team'
  CHECK (tenancy_mode IN ('single','team','saas')), agency_shell INTEGER NOT NULL DEFAULT 0, scenario_type TEXT
  CHECK (scenario_type IN ('organizational','agency-child','user-workspace')), product_slug TEXT, conversation_access_approved_by TEXT, conversation_access_approved_at TEXT, last_digest_sent_at TEXT, suspension_reason TEXT, cleanup_completed_at TEXT, product_id TEXT);
CREATE TABLE spacetypes (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  name           TEXT NOT NULL,
  description    TEXT,
  version        TEXT NOT NULL DEFAULT '1.0.0',
  schema_json    TEXT NOT NULL DEFAULT '{}',
  status         TEXT NOT NULL DEFAULT 'draft',
  published_at   TEXT,
  runtime_version TEXT NOT NULL DEFAULT '1.0.0',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE status_incident_updates (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES status_incidents (id),
  state TEXT NOT NULL CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved')),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE status_incidents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('minor', 'major', 'maintenance')),
  state TEXT NOT NULL CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved')),
  components_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE subscriptions (
  id                    TEXT PRIMARY KEY,
  org_id                TEXT NOT NULL UNIQUE,
  plan_tier             TEXT NOT NULL DEFAULT 'free',
  status                TEXT NOT NULL DEFAULT 'active',
  stripe_customer_id    TEXT,
  stripe_subscription_id TEXT,
  current_period_start  TEXT,
  current_period_end    TEXT,
  cancel_at_period_end  INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
, trial_ends_at TEXT, ls_customer_id TEXT, ls_subscription_id TEXT, whop_customer_id TEXT, whop_subscription_id TEXT, billing_provider TEXT, provider_event_at TEXT);
CREATE TABLE sweeper_cursors (
  name TEXT PRIMARY KEY,
  cursor_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE synthetic_check_state (
  check_name TEXT PRIMARY KEY,
  failure_active INTEGER NOT NULL CHECK (failure_active IN (0, 1)),
  updated_at TEXT NOT NULL
);
CREATE TABLE synthetic_daily (
  check_name TEXT NOT NULL,
  day TEXT NOT NULL,
  total INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  last_success INTEGER NOT NULL CHECK (last_success IN (0, 1)),
  last_at TEXT NOT NULL,
  PRIMARY KEY (check_name, day)
);
CREATE TABLE synthetic_results (
  id TEXT PRIMARY KEY,
  check_name TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  success INTEGER NOT NULL CHECK (success IN (0, 1)),
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE template_subscriptions (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  developer_user_id TEXT NOT NULL,
  attribution_channel TEXT NOT NULL CHECK(attribution_channel IN ('DEVELOPER_REFERRAL', 'MARKETPLACE_ORGANIC')),
  cycles_paid_entry_tier INTEGER NOT NULL DEFAULT 0 CHECK(cycles_paid_entry_tier >= 0),
  cycles_paid_growth_tier INTEGER NOT NULL DEFAULT 0 CHECK(cycles_paid_growth_tier >= 0),
  cycles_paid_pro_tier INTEGER NOT NULL DEFAULT 0 CHECK(cycles_paid_pro_tier >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled','paused')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, base_plan_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(base_plan_price_cents >= 0), first_month_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(first_month_price_cents >= 0), extension_wholesale_cents INTEGER NOT NULL DEFAULT 0 CHECK(extension_wholesale_cents >= 0), paid_cycles_total INTEGER NOT NULL DEFAULT 0 CHECK (paid_cycles_total >= 0), pioneer_eligible INTEGER NOT NULL DEFAULT 0 CHECK (pioneer_eligible IN (0,1)), ls_product_id TEXT, ls_variant_id TEXT, provider_subscription_id TEXT, marketplace_listing_id TEXT REFERENCES marketplace_listings(id));
CREATE TABLE thread_sessions (
  id TEXT PRIMARY KEY,             -- session_id (same as SpaceDO)
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  end_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  summary TEXT,                    -- per-session LLM summary for thread context
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  title TEXT,
  summary TEXT,
  summary_updated_at TEXT,
  session_count INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, last_active_at TEXT);
CREATE TABLE triggers (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
  name TEXT NOT NULL, trigger_type TEXT NOT NULL, cron_expr TEXT, event_type TEXT,
  message_template TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_run_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE usage_events (
  id                    TEXT PRIMARY KEY,
  org_id                TEXT NOT NULL,
  space_id              TEXT,
  event_type            TEXT NOT NULL,  -- 'api_call'|'kb_doc'|'session'|'message'
  quantity              INTEGER NOT NULL DEFAULT 1,
  stripe_meter_event_id TEXT,
  recorded_at           TEXT NOT NULL DEFAULT (datetime('now'))
, event_hash TEXT, schema_version INTEGER NOT NULL DEFAULT 1, unit TEXT NOT NULL DEFAULT 'units', rate_card_version TEXT, cost_credits INTEGER CHECK (cost_credits IS NULL OR cost_credits >= 0), project_id TEXT, installation_id TEXT, run_id TEXT, provider TEXT, model_id TEXT, connector_provider TEXT, runtime_tier INTEGER, subject_hash TEXT, payer_kind TEXT CHECK (payer_kind IS NULL OR payer_kind IN ('space_wallet','consumer_credits','plan_quota','platform','unknown')), decision TEXT CHECK (decision IS NULL OR decision IN ('allowed','denied','charged','released','failed','not_billable')), service_identity_id TEXT, service_authorization_revision TEXT, metadata_json TEXT, input_tokens INTEGER, output_tokens INTEGER, payer_user_id TEXT, bot_owner_id TEXT, group_id TEXT, seed_batch_id TEXT, charge_micros INTEGER CHECK (charge_micros IS NULL OR charge_micros >= 0), provider_cost_micros INTEGER CHECK (provider_cost_micros IS NULL OR provider_cost_micros >= 0), price_status TEXT
  CHECK (price_status IS NULL OR price_status IN ('priced','unpriced','estimated','missing')), chat_id TEXT, payer_id TEXT, originator_user_id TEXT, chain_id TEXT, trace_id TEXT);
CREATE TABLE usage_quota_daily (
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('llm_tokens','decision_tokens')),
  usage_day TEXT NOT NULL CHECK(length(usage_day)=10),
  total_quantity INTEGER NOT NULL CHECK(total_quantity>=0),
  PRIMARY KEY(org_id,event_type,usage_day)
);
CREATE TABLE usage_quota_hourly (
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('llm_tokens','decision_tokens')),
  usage_hour TEXT NOT NULL CHECK(length(usage_hour)=19),
  total_quantity INTEGER NOT NULL CHECK(total_quantity>=0),
  PRIMARY KEY(org_id,event_type,usage_hour)
);
CREATE TABLE user_backup_codes (
  user_id    TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, code_hash)
);
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  org_id        TEXT,
  plan_tier     TEXT NOT NULL DEFAULT 'free',
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
, token_version INTEGER NOT NULL DEFAULT 0, preferred_language TEXT, totp_secret_enc TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_last_step INTEGER, totp_failed_attempts INTEGER NOT NULL DEFAULT 0, totp_locked_until_ms INTEGER);
CREATE TABLE virtual_cli_commands (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  parser_source TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, project_id, user_id, name, version)
);
CREATE TABLE web_push_subscriptions (
  endpoint_hash TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  encrypted_subscription TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, user_id, endpoint_hash)
);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',    -- 'pending', 'delivered', 'failed'
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_response_status INTEGER,
  last_response_body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at TEXT,
  FOREIGN KEY (subscription_id) REFERENCES webhook_subscriptions (id) ON DELETE CASCADE
);
CREATE TABLE webhook_subscriptions (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  url TEXT NOT NULL,
  events_json TEXT NOT NULL,                 -- JSON array of event names
  secret TEXT NOT NULL,                      -- HMAC signing secret (encrypted at rest)
  enabled INTEGER NOT NULL DEFAULT 1,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, project_id TEXT, previous_secret TEXT, previous_secret_expires_at TEXT, failing_since TEXT, disabled_reason TEXT, created_by_user_id TEXT);
CREATE TABLE website_connections (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
 owner_user_id TEXT NOT NULL, project_id TEXT, name TEXT NOT NULL, start_url TEXT NOT NULL,
 origins_json TEXT NOT NULL, agent_ids_json TEXT NOT NULL DEFAULT '[]',
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
, knowledge_path_prefixes_json TEXT NOT NULL DEFAULT '["/"]');
CREATE TABLE website_widget_usage (
  space_id   TEXT NOT NULL,
  bucket     TEXT NOT NULL,
  count      INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, bucket)
) WITHOUT ROWID;
CREATE TABLE website_widgets (
  space_id        TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  public_id       TEXT NOT NULL UNIQUE,
  allowed_origins TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE TABLE whatsapp_auth_challenges (
  id               TEXT PRIMARY KEY,
  product_space_id TEXT NOT NULL,
  end_user_id      TEXT NOT NULL,
  phone_e164       TEXT NOT NULL,
  otp_hash         TEXT NOT NULL,
  magic_hash       TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  expires_at       TEXT NOT NULL,
  used_at          TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE whatsapp_last_inbound (
  space_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, phone)
);
CREATE TABLE workflow_budget_reservations (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  space_id      TEXT NOT NULL,
  workflow_id   TEXT NOT NULL UNIQUE,
  budget_key    TEXT NOT NULL,
  credits       INTEGER NOT NULL CHECK (credits > 0),
  status        TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','released','settled')),
  expires_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
, project_id TEXT, installation_id TEXT, runtime_tier INTEGER CHECK (runtime_tier IS NULL OR (runtime_tier >= 1 AND runtime_tier <= 6)), installation_budget_credits INTEGER CHECK (installation_budget_credits IS NULL OR installation_budget_credits > 0), installation_budget_revision INTEGER CHECK (installation_budget_revision IS NULL OR installation_budget_revision > 0), originator_user_id TEXT);
CREATE TABLE workflow_executions_v2 (
  tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL, execution_id TEXT PRIMARY KEY,
  workflow_class TEXT NOT NULL CHECK (workflow_class IN ('company_automation','vertical_extension','ephemeral_task')),
  owner_id TEXT NOT NULL, invoker_id TEXT NOT NULL, actor_id TEXT NOT NULL, extension_instance_id TEXT,
  state TEXT NOT NULL, attempt INTEGER NOT NULL, idempotency_key TEXT NOT NULL, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, UNIQUE (tenant_id, space_id, project_id, idempotency_key)
);
CREATE TABLE workflow_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  suits_roles_json TEXT NOT NULL DEFAULT '[]',
  required_apps_json TEXT NOT NULL DEFAULT '[]',
  cron_expression TEXT NOT NULL,
  goal TEXT NOT NULL,
  approved_actions_json TEXT NOT NULL DEFAULT '[]',
  max_run_credits INTEGER NOT NULL DEFAULT 0 CHECK (max_run_credits >= 0),
  declared_credits_per_run INTEGER CHECK (declared_credits_per_run IS NULL OR declared_credits_per_run >= 0),
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'retired')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE workspace_browser_profile_registry (
  profile_id TEXT PRIMARY KEY CHECK(length(profile_id)=64 AND profile_id NOT GLOB '*[^a-f0-9]*'),
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  erasure_notified_at TEXT,
  erasure_attempts INTEGER NOT NULL DEFAULT 0,
  last_erasure_error TEXT,
  UNIQUE(tenant_id,space_id,project_id,actor_id,connection_id)
);
CREATE TABLE workspace_browser_session_registry (
  session_id TEXT PRIMARY KEY CHECK(length(session_id)=64 AND session_id NOT GLOB '*[^a-f0-9]*'),
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  browser_session_id TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  closed_at TEXT,
  erasure_notified_at TEXT,
  erasure_attempts INTEGER NOT NULL DEFAULT 0,
  last_erasure_error TEXT,
  UNIQUE(tenant_id,space_id,project_id,actor_id,agent_id,run_id,browser_session_id)
);
CREATE TABLE workspace_erasure_backup_exports (
  tombstone_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  jurisdiction TEXT NOT NULL CHECK (jurisdiction IN ('global','eu')),
  backup_key TEXT NOT NULL UNIQUE,
  receipt_sha256 TEXT NOT NULL,
  exported_at TEXT NOT NULL
);
CREATE TABLE workspace_erasure_tombstones (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  tombstone_id TEXT NOT NULL UNIQUE,
  jurisdiction TEXT NOT NULL CHECK (jurisdiction IN ('global','eu')),
  status TEXT NOT NULL CHECK (status IN ('pending','cleaning','complete')),
  cleanup_phase TEXT NOT NULL DEFAULT 'legacy' CHECK (cleanup_phase IN ('legacy','bridge','complete')),
  cleanup_cursor TEXT,
  bridge_cleanup_cursor TEXT,
  cleanup_page INTEGER NOT NULL DEFAULT 0,
  requested_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY (tenant_id,space_id,project_id)
);
CREATE TABLE workspace_live_runtime_observation_audit (
  id TEXT PRIMARY KEY,
  runtime_id TEXT NOT NULL,
  allocation_id TEXT NOT NULL,
  allocation_generation INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('observed','revoked')),
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL CHECK(length(evidence_sha256)=64),
  created_at TEXT NOT NULL
);
CREATE TABLE workspace_live_runtime_observations (
  runtime_id TEXT NOT NULL,
  allocation_id TEXT NOT NULL,
  allocation_generation INTEGER NOT NULL CHECK(allocation_generation > 0),
  runtime_type TEXT NOT NULL,
  template_id TEXT NOT NULL,
  template_digest TEXT NOT NULL CHECK(template_digest GLOB 'sha256:*'),
  region TEXT NOT NULL,
  residency_policy_id TEXT NOT NULL,
  capability_observations_json TEXT NOT NULL,
  billing_reservation_id TEXT NOT NULL,
  budget_reservation_id TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  verified_by TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY(runtime_id, allocation_id, allocation_generation)
);
CREATE TABLE workspace_runtime_registry (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  runtime_kind TEXT NOT NULL CHECK(runtime_kind IN ('tool_sandbox','dynamic_sandbox','document_sandbox','media_sandbox')),
  object_name TEXT NOT NULL CHECK(length(object_name) BETWEEN 1 AND 1024),
  branch TEXT NOT NULL DEFAULT '',
  installation_id TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  erasure_notified_at TEXT,
  erasure_attempts INTEGER NOT NULL DEFAULT 0,
  last_erasure_error TEXT,
  PRIMARY KEY(tenant_id,space_id,project_id,runtime_kind,object_name)
);
CREATE TABLE workspace_runtime_snapshot_retention (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  runtime_object_sha256 TEXT NOT NULL CHECK(length(runtime_object_sha256)=64),
  snapshot_handle_sha256 TEXT NOT NULL CHECK(length(snapshot_handle_sha256)=64),
  image_sha256 TEXT NOT NULL CHECK(length(image_sha256)=64),
  allocation_generation INTEGER NOT NULL CHECK(allocation_generation >= 0),
  size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('retained','reference_dropped','erasure_notified','ttl_elapsed_unverified')),
  erasure_notified_at TEXT,
  provider_purge_supported INTEGER NOT NULL DEFAULT 0 CHECK(provider_purge_supported=0),
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id,space_id,project_id,runtime_object_sha256,snapshot_handle_sha256)
);
CREATE VIEW managed_resources AS
SELECT id, tenant_id, space_id, project_id, provider, service_id, capability_version,
       category, resource_type, offering_id, connection_mode, access_mode, provisioning_strategy,
       sharing_class, display_name, provider_resource_ref, subscription_id, owner_type, owner_id,
       ownership_json, region, lifecycle_state, row_version, created_at, updated_at
  FROM managed_service_accounts;
CREATE INDEX assistant_approval_decisions_expiry ON assistant_approval_decisions(expires_at);
CREATE INDEX assistant_delivery_deferred ON assistant_delivery_receipts(status,created_at);
CREATE INDEX assistant_delivery_retention ON assistant_delivery_receipts(created_at) WHERE message_key IS NOT NULL;
CREATE INDEX assistant_live_call_reservation_reconcile
  ON assistant_live_calls(managed_reservation_status,status,expires_at);
CREATE UNIQUE INDEX assistant_live_calls_armed ON assistant_live_calls(binding_id,user_id) WHERE status='armed';
CREATE UNIQUE INDEX assistant_live_calls_call ON assistant_live_calls(call_sid) WHERE call_sid IS NOT NULL;
CREATE UNIQUE INDEX assistant_live_calls_code ON assistant_live_calls(binding_id,code_hash) WHERE status='armed';
CREATE INDEX assistant_managed_phone_rentals_due
  ON assistant_managed_phone_rentals(status,next_at,lease_until);
CREATE INDEX assistant_managed_telnyx_cost_due
  ON assistant_managed_telnyx_message_costs(status,next_at,lease_until);
CREATE INDEX assistant_message_retention ON assistant_communication_messages(created_at,id);
CREATE INDEX assistant_messages_page ON assistant_communication_messages(identity_id,created_at,id);
CREATE UNIQUE INDEX assistant_phone_action_carrier_reservation
  ON assistant_phone_actions(carrier_reservation_id) WHERE carrier_reservation_id IS NOT NULL;
CREATE INDEX assistant_phone_actions_page ON assistant_phone_actions(binding_id,created_at,id);
CREATE UNIQUE INDEX assistant_phone_active_address ON assistant_phone_bindings(phone_number) WHERE status NOT IN ('released','detached');
CREATE UNIQUE INDEX assistant_phone_active_number
  ON assistant_phone_bindings(provider,provider_number_sid)
  WHERE status NOT IN ('released','detached');
CREATE UNIQUE INDEX assistant_phone_active_slot ON assistant_phone_bindings(identity_id) WHERE purpose='assistant' AND status NOT IN ('released','detached');
CREATE INDEX assistant_phone_events_extension_call_recent
  ON assistant_phone_events(binding_id,created_at DESC,id DESC)
  WHERE kind='call' AND extension_installation_id IS NOT NULL;
CREATE INDEX assistant_phone_events_page ON assistant_phone_events(binding_id,created_at,id);
CREATE UNIQUE INDEX assistant_phone_verification_active ON assistant_verification_waits(phone_binding_id)
 WHERE transport='sms' AND status IN ('waiting','received');
CREATE INDEX assistant_telnyx_cost_due ON assistant_telnyx_cost_polls(status,next_at,lease_until);
CREATE INDEX assistant_telnyx_extension_audio_usage_updated
  ON assistant_telnyx_extension_audio_usage(updated_at,session_id);
CREATE INDEX assistant_telnyx_extension_calls_active
  ON assistant_telnyx_extension_calls(binding_id,state,updated_at);
CREATE INDEX assistant_telnyx_extension_calls_installation_recent
  ON assistant_telnyx_extension_calls(extension_installation_id,started_at DESC,call_control_id DESC);
CREATE INDEX assistant_telnyx_extension_stream_sessions_ready
  ON assistant_telnyx_extension_stream_sessions(binding_id,state,ticket_expires_at);
CREATE INDEX assistant_telnyx_extension_stream_sessions_scope
  ON assistant_telnyx_extension_stream_sessions(tenant_id,space_id,project_id,state,updated_at);
CREATE UNIQUE INDEX assistant_telnyx_extension_stream_sessions_ticket
  ON assistant_telnyx_extension_stream_sessions(media_ticket_sha256) WHERE media_ticket_sha256 IS NOT NULL;
CREATE INDEX assistant_telnyx_ingress_state ON assistant_telnyx_ingress_receipts(state,updated_at);
CREATE INDEX assistant_telnyx_live_active ON assistant_telnyx_live_calls(binding_id,state,updated_at);
CREATE UNIQUE INDEX assistant_telnyx_live_call_once ON assistant_telnyx_live_calls(live_call_id);
CREATE INDEX assistant_telnyx_number_order_due
  ON assistant_telnyx_number_order_operations(status,next_reconcile_at,lease_until,updated_at);
CREATE INDEX assistant_telnyx_number_order_owner_status
  ON assistant_telnyx_number_order_operations(identity_id,status,updated_at DESC);
CREATE UNIQUE INDEX assistant_telnyx_number_order_provider_order
  ON assistant_telnyx_number_order_operations(provider_account_ref,provider_order_id)
  WHERE provider_order_id IS NOT NULL;
CREATE INDEX assistant_telnyx_number_release_due
  ON assistant_telnyx_number_release_operations(status,next_reconcile_at,lease_until,updated_at);
CREATE UNIQUE INDEX assistant_telnyx_number_release_inflight
  ON assistant_telnyx_number_release_operations(binding_id)
  WHERE status IN ('submitting','uncertain');
CREATE INDEX assistant_telnyx_usage_action ON assistant_telnyx_usage_receipts(binding_id,action_id,observed_at);
CREATE INDEX assistant_telnyx_voice_cost_receipts_call_control
  ON assistant_telnyx_voice_cost_receipts(binding_id,call_control_id_sha256)
  WHERE call_control_id_sha256 IS NOT NULL;
CREATE INDEX assistant_telnyx_voice_cost_receipts_observed
  ON assistant_telnyx_voice_cost_receipts(binding_id,observed_at);
CREATE UNIQUE INDEX assistant_verification_active ON assistant_verification_waits(identity_id,connection_id) WHERE status IN ('waiting','received');
CREATE INDEX assistant_verification_retention ON assistant_verification_waits(expires_at);
CREATE INDEX assistant_voice_endpoint_expiry ON assistant_active_voice_endpoints(expires_at);
CREATE INDEX idx_account_deletions_due ON account_deletions (status, execute_after);
CREATE INDEX idx_agent_email_addresses_scope
  ON agent_email_addresses(tenant_id, space_id, agent_id, status);
CREATE INDEX idx_agentmail_usage_owner_point
  ON managed_service_agentmail_usage_snapshots(tenant_id,space_id,owner_user_id,point_at);
CREATE INDEX idx_agentport_accounts_owner ON agentport_accounts(tenant_id, owner_type, owner_id, status);
CREATE INDEX idx_agentport_accounts_parent ON agentport_accounts(tenant_id, parent_account_id);
CREATE INDEX idx_agentport_action_receipts_agent ON agentport_action_receipts(tenant_id,agent_id,created_at);
CREATE UNIQUE INDEX idx_agentport_action_receipts_authorization
  ON agentport_action_receipts(tenant_id,agent_id,authorization_ref) WHERE authorization_ref IS NOT NULL;
CREATE INDEX idx_agentport_agents_host_resource
  ON agentport_agents(tenant_id, host_platform, host_resource_id, status);
CREATE INDEX idx_agentport_agents_principal ON agentport_agents(tenant_id, principal_id, status);
CREATE INDEX idx_agentport_api_keys_tenant ON agentport_api_keys(tenant_id, status, owner_id);
CREATE INDEX idx_agentport_apps_owner ON agentport_apps(tenant_id,owner_type,owner_id,status);
CREATE INDEX idx_agentport_auth_rate_limits_window ON agentport_auth_rate_limits(window_started_ms);
CREATE INDEX idx_agentport_capability_handles_app ON agentport_capability_handles(tenant_id,app_id,status);
CREATE INDEX idx_agentport_channels_account ON agentport_channels(tenant_id,account_id,status);
CREATE INDEX idx_agentport_deliveries_pending ON agentport_event_deliveries(tenant_id, agent_id, status, available_at);
CREATE INDEX idx_agentport_developers_org ON agentport_developers(tenant_id,status,role);
CREATE INDEX idx_agentport_email_address ON agentport_email_accounts(address,status);
CREATE INDEX idx_agentport_email_sends_daily ON agentport_email_sends(account_id,created_at);
CREATE INDEX idx_agentport_event_routes_scope
  ON assistant_agentport_event_routes(tenant_id,space_id,project_id,status);
CREATE INDEX idx_agentport_events_pending ON agentport_events(tenant_id, status, available_at);
CREATE INDEX idx_agentport_grants_agent ON agentport_account_grants(tenant_id, agent_id, status);
CREATE INDEX idx_agentport_identity_keys_agent ON agentport_identity_keys(tenant_id,agent_id,status);
CREATE INDEX idx_agentport_issued_credentials_agent ON agentport_issued_credentials(tenant_id,agent_id,expires_at);
CREATE INDEX idx_agentport_leases_expiry ON agentport_activity_leases(tenant_id, subscription_id, expires_at);
CREATE INDEX idx_agentport_message_refs_thread
  ON agentport_channel_message_refs(tenant_id,thread_id,occurred_at,id);
CREATE INDEX idx_agentport_notifications_due ON agentport_event_notifications(status,available_at);
CREATE INDEX idx_agentport_oauth_clients_owner
  ON agentport_oauth_clients(owner_tenant_id,owner_developer_id,status);
CREATE INDEX idx_agentport_oauth_codes_expiry ON agentport_oauth_codes(expires_at);
CREATE INDEX idx_agentport_oauth_refresh_expiry ON agentport_oauth_refresh_tokens(expires_at,revoked_at);
CREATE INDEX idx_agentport_oauth_tokens_expiry ON agentport_oauth_tokens(expires_at,revoked_at);
CREATE UNIQUE INDEX idx_agentport_organizations_org_id
  ON agentport_organizations(org_id) WHERE org_id IS NOT NULL;
CREATE INDEX idx_agentport_threads_recent ON agentport_threads(tenant_id,channel_id,last_message_at);
CREATE INDEX idx_agentport_usage_app_period ON agentport_usage_records(tenant_id,app_id,period_month);
CREATE INDEX idx_agentport_usage_customer_period ON agentport_usage_records(tenant_id,capability_handle_id,customer_ref_hash,period_month);
CREATE INDEX idx_agentport_userport_connector_owner
  ON agentport_userport_connector_bindings(tenant_id, owner_link_id, status);
CREATE INDEX idx_agentport_userport_connector_server
  ON agentport_userport_connector_bindings(tenant_id, space_id, server_id, status);
CREATE INDEX idx_agi_runs_tenant ON agi_runs (tenant_id, created_at DESC);
CREATE INDEX idx_agi_subtasks_run ON agi_subtasks (run_id, depth, parent_id);
CREATE INDEX idx_api_keys_hash ON api_keys(key_hash);
CREATE INDEX idx_api_keys_org ON api_keys(org_id);
CREATE INDEX idx_api_keys_org_revoked ON api_keys (org_id, revoked_at);
CREATE INDEX idx_api_keys_prefix ON api_keys (key_prefix);
CREATE INDEX idx_artifacts_session ON artifacts (session_id, created_at DESC);
CREATE INDEX idx_artifacts_space ON artifacts (space_id, tenant_id, created_at DESC);
CREATE INDEX idx_as_space ON active_sessions (space_id, status, started_at DESC);
CREATE INDEX idx_as_tenant ON active_sessions (tenant_id, status);
CREATE UNIQUE INDEX idx_assistant_agentmail_agent_inbox ON assistant_agentmail_accounts(tenant_id,agentport_agent_id,inbox_id);
CREATE INDEX idx_assistant_agentmail_due ON assistant_agentmail_accounts(mode,status,next_billing_at);
CREATE INDEX idx_assistant_agentmail_sends_daily ON assistant_agentmail_sends(connection_id,status,first_attempt_at);
CREATE INDEX idx_assistant_agentmail_space ON assistant_agentmail_accounts(tenant_id,space_id,project_id,status);
CREATE INDEX idx_assistant_agentport_event_receipts_pending ON assistant_agentport_event_receipts(status,updated_at);
CREATE INDEX idx_assistant_agentport_thread_routes_scope
  ON assistant_agentport_thread_event_routes(tenant_id,space_id,project_id,account_id,status);
CREATE INDEX idx_assistant_channel_member_access_audit_scope
  ON assistant_channel_member_access_audit (tenant_id, space_id, user_id, occurred_at);
CREATE INDEX idx_assistant_channel_member_access_lookup
  ON assistant_channel_member_access (channel, user_id, status, tenant_id, space_id);
CREATE INDEX idx_assistant_channel_member_contact_audit_scope
  ON assistant_channel_member_contact_audit (tenant_id, space_id, user_id, occurred_at);
CREATE INDEX idx_assistant_channel_member_contact_challenge_scope
  ON assistant_channel_member_contact_challenges (tenant_id, space_id, user_id, channel, expires_at);
CREATE INDEX idx_assistant_channel_member_contact_lookup
  ON assistant_channel_member_contacts (channel, provider_route_key, sender_key, status, tenant_id, space_id);
CREATE UNIQUE INDEX idx_assistant_channel_member_contact_sender_active
  ON assistant_channel_member_contacts (tenant_id, space_id, channel, provider_route_key, sender_key)
  WHERE status = 'active';
CREATE UNIQUE INDEX idx_assistant_channel_member_contact_user_active
  ON assistant_channel_member_contacts (tenant_id, space_id, channel, user_id, provider_route_key)
  WHERE status = 'active';
CREATE INDEX idx_assistant_channel_member_route_selection_audit_scope
  ON assistant_channel_member_route_selection_audit (tenant_id, space_id, user_id, occurred_at);
CREATE UNIQUE INDEX idx_assistant_channel_member_route_selection_event
  ON assistant_channel_member_route_selection_audit (channel, provider_route_key, command_event_id);
CREATE INDEX idx_assistant_channel_member_route_selection_expiry
  ON assistant_channel_member_route_selections (expires_at, tenant_id, space_id);
CREATE UNIQUE INDEX idx_assistant_channel_member_route_use_event
  ON assistant_channel_member_route_use_audit (channel, provider_route_key, sender_key, provider_event_key);
CREATE INDEX idx_assistant_channel_member_route_use_scope
  ON assistant_channel_member_route_use_audit (tenant_id, space_id, user_id, channel, project_id, status, occurred_at);
CREATE INDEX idx_assistant_channel_member_routing_mode_audit_scope
  ON assistant_channel_member_routing_mode_audit (tenant_id, space_id, occurred_at);
CREATE INDEX idx_assistant_messages_session_created
  ON assistant_messages (session_id, created_at, id);
CREATE INDEX idx_assistant_messages_session_rowid
  ON assistant_messages (session_id);
CREATE INDEX idx_assistant_sessions_owner_updated
  ON assistant_sessions (tenant_id, user_id, updated_at DESC);
CREATE INDEX idx_attachment_copy_claims_expiry
  ON attachment_copy_claims(expires_at);
CREATE INDEX idx_audit_actor ON audit_log(actor_id, created_at DESC);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_event ON audit_log(event_type, created_at DESC);
CREATE INDEX idx_audit_resource ON audit_log(resource_type, resource_id);
CREATE INDEX idx_audit_tenant ON audit_log(tenant_id);
CREATE INDEX idx_billing_dunning_outbox_due
  ON billing_dunning_outbox(status, next_attempt_at, lease_until, created_at);
CREATE INDEX idx_billing_plan_purchase_receipts_org
  ON billing_plan_purchase_receipts(org_id, recorded_at DESC) WHERE org_id IS NOT NULL;
CREATE INDEX idx_billing_plan_purchase_receipts_product_user
  ON billing_plan_purchase_receipts(product_id, end_user_id, recorded_at DESC) WHERE product_id IS NOT NULL;
CREATE INDEX idx_billing_shadow_decisions_org_time
  ON billing_shadow_decisions(org_id,evaluated_at DESC);
CREATE UNIQUE INDEX idx_blueprint_export_jobs_request
  ON blueprint_export_jobs(tenant_id, space_id, request_id)
  WHERE request_id IS NOT NULL;
CREATE INDEX idx_bot_app_grant_audit_scope
  ON bot_app_grant_audit(tenant_id, space_id, created_at DESC);
CREATE INDEX idx_bot_app_grants_project
  ON bot_app_grants(tenant_id, space_id, project_id);
CREATE INDEX idx_builder_api_key_index_tenant ON builder_api_key_index(tenant_id);
CREATE INDEX idx_builder_password_reset_tokens_expiry
  ON builder_password_reset_tokens(julianday(expires_at));
CREATE INDEX idx_builder_password_reset_tokens_hash ON builder_password_reset_tokens(token_hash);
CREATE INDEX idx_builder_password_reset_tokens_user ON builder_password_reset_tokens(user_id);
CREATE INDEX idx_builder_reset_email_outbox_due
  ON builder_password_reset_email_outbox(status, next_attempt_at, lease_until);
CREATE INDEX idx_builder_reset_email_outbox_tenant_recent
  ON builder_password_reset_email_outbox(tenant_id, created_at DESC, operation_id);
CREATE INDEX idx_capability_nonce_expiry ON capability_nonces(expires_at, consumed_at);
CREATE INDEX idx_channel_attachments_expiry
  ON channel_attachments(expires_at);
CREATE INDEX idx_channel_attachments_extension_scope
  ON channel_attachments(tenant_id, space_id, task_id, channel, project_id, installation_id, provider_connection_id, expires_at);
CREATE INDEX idx_channel_attachments_scope
  ON channel_attachments(tenant_id, space_id, task_id, expires_at);
CREATE INDEX idx_channel_links_enabled ON channel_links(enabled, channel);
CREATE INDEX idx_channel_links_project ON channel_links(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_channel_pairings_space ON channel_pairings(space_id, channel);
CREATE INDEX idx_connector_alias_audit_scope
  ON connector_alias_audit(tenant_id, space_id, created_at DESC);
CREATE INDEX idx_connector_alias_resolve
  ON connector_aliases(tenant_id, space_id, alias, user_id, project_id);
CREATE UNIQUE INDEX idx_connector_alias_scope
  ON connector_aliases(tenant_id, space_id, alias, scope, ifnull(project_id,''), ifnull(user_id,''));
CREATE INDEX idx_conversation_access_audit_product ON conversation_access_audit(product_space_id);
CREATE INDEX idx_credit_group_pools_expiry ON credit_group_pools(status,expires_at,pool_id);
CREATE INDEX idx_credit_ledger_allocations_source
  ON credit_ledger_reservation_allocations(source_entry_id,reservation_id);
CREATE INDEX idx_credit_ledger_buckets_draw_order
  ON credit_ledger_buckets(payer_kind,payer_id,source_kind,expires_at,source_entry_id);
CREATE UNIQUE INDEX idx_credit_ledger_idempotency
  ON credit_ledger(payer_kind,payer_id,idempotency_key);
CREATE INDEX idx_credit_ledger_payer_created
  ON credit_ledger(payer_kind,payer_id,created_at,id);
CREATE INDEX idx_credit_ledger_reservations_live
  ON credit_ledger_reservations(payer_kind,payer_id,status,expires_at);
CREATE INDEX idx_credit_ledger_usage_event
  ON credit_ledger(usage_event_id) WHERE usage_event_id IS NOT NULL;
CREATE INDEX idx_credit_wallet_usage_ledger_payer_day
  ON credit_wallet_usage_ledger(payer_kind,payer_id,recorded_at);
CREATE INDEX idx_cross_space_grants_active
  ON cross_space_grants(grantee_space_id, target_space_id, resource_id, expires_at);
CREATE INDEX idx_customer_voice_active_by_number
  ON customer_voice_call_admissions(number_binding_id, status, ticket_expires_at);
CREATE INDEX idx_customer_voice_active_by_space
  ON customer_voice_call_admissions(tenant_id, space_id, status, ticket_expires_at);
CREATE INDEX idx_customer_voice_calls_spend
  ON customer_voice_call_admissions(tenant_id, space_id, issued_at, status);
CREATE INDEX idx_customer_voice_numbers_space
  ON customer_voice_number_bindings(tenant_id, space_id, status);
CREATE INDEX idx_customer_voice_purchase_quotes_expiry
  ON customer_voice_purchase_quotes(status, expires_at);
CREATE UNIQUE INDEX idx_data_export_jobs_open ON data_export_jobs (space_id, end_user_id, scope)
  WHERE status IN ('queued','running');
CREATE INDEX idx_data_export_jobs_requester ON data_export_jobs (tenant_id, end_user_id, created_at DESC);
CREATE INDEX idx_data_export_jobs_status ON data_export_jobs (status, created_at);
CREATE INDEX idx_decision_call_reservations_run ON decision_call_reservations(org_id,run_id,status);
CREATE INDEX idx_decision_call_reservations_status ON decision_call_reservations(status,updated_at);
CREATE UNIQUE INDEX idx_decision_reservation_provider_generation
  ON decision_call_reservations(org_id, provider_generation_id)
  WHERE provider_generation_id IS NOT NULL;
CREATE INDEX idx_desk_drop_expiry ON desk_drop_tickets(expires_at);
CREATE INDEX idx_developer_earnings_pending ON developer_earnings_ledger(developer_user_id, payout_id);
CREATE UNIQUE INDEX idx_developer_earnings_provider_event ON developer_earnings_ledger(provider_event_id) WHERE provider_event_id IS NOT NULL;
CREATE INDEX idx_developer_earnings_subscription ON developer_earnings_ledger(template_subscription_id, created_at DESC);
CREATE INDEX idx_developer_earnings_user ON developer_earnings_ledger(developer_user_id, created_at DESC);
CREATE INDEX idx_developer_license_pending ON developer_license_earnings(developer_user_id, payout_id);
CREATE UNIQUE INDEX idx_developer_pioneer_rank ON developer_partner_profiles(pioneer_rank) WHERE pioneer_rank IS NOT NULL;
CREATE INDEX idx_dor_resource ON do_registry (do_type, resource_id);
CREATE INDEX idx_dor_tenant ON do_registry (tenant_id, do_type);
CREATE INDEX idx_dunning_notification_attempts_product_user_recent
  ON dunning_notification_attempts (tenant_id, product_id, end_user_id, subscription_provider, provider_subscription_id, last_attempt_at DESC, notification_id);
CREATE INDEX idx_dunning_notification_attempts_tenant_recent
  ON dunning_notification_attempts (tenant_id, last_attempt_at DESC, notification_id);
CREATE INDEX idx_email_attachment_ocr_usage_space_time
  ON email_attachment_ocr_usage(tenant_id, space_id, created_at);
CREATE INDEX idx_email_inbound_attachments_expiry
  ON email_inbound_attachments(expires_at);
CREATE INDEX idx_email_reply_routes_scope
  ON email_reply_routes(tenant_id, space_id, task_id, status, expires_at);
CREATE INDEX idx_email_verification_tokens_hash ON email_verification_tokens(token_hash);
CREATE INDEX idx_email_verification_tokens_user ON email_verification_tokens(product_space_id, end_user_id);
CREATE INDEX idx_eval_results_run ON eval_results (run_id, case_index);
CREATE INDEX idx_eval_runs_suite ON eval_runs (suite_id, created_at DESC);
CREATE INDEX idx_eval_suites_space ON eval_suites (space_id);
CREATE INDEX idx_extension_provider_cleanup_project_status
  ON extension_provider_cleanup_operations(tenant_id,space_id,project_id,status,updated_at DESC);
CREATE INDEX idx_extension_provider_connections_account
  ON extension_provider_connections(tenant_id,space_id,provider,account_id,status);
CREATE UNIQUE INDEX idx_extension_provider_connections_active_telegram_bot
  ON extension_provider_connections(tenant_id,space_id,account_id)
  WHERE provider='telegram' AND status='active';
CREATE INDEX idx_extension_provider_connections_project
  ON extension_provider_connections(tenant_id,space_id,project_id,installation_id,status);
CREATE INDEX idx_extension_provider_revocation_project_status
  ON extension_provider_revocation_outcomes(tenant_id,space_id,project_id,status,updated_at DESC);
CREATE INDEX idx_extension_provider_routes_installation
  ON extension_provider_routes(tenant_id,space_id,installation_id,connection_id);
CREATE UNIQUE INDEX idx_extension_provider_setup_pending_account
  ON extension_provider_cleanup_operations(provider,account_id)
  WHERE operation_kind='setup' AND status='pending';
CREATE UNIQUE INDEX idx_extension_provider_setup_pending_scope
  ON extension_provider_cleanup_operations(tenant_id,space_id,project_id,installation_id,connection_id)
  WHERE operation_kind='setup' AND status='pending';
CREATE UNIQUE INDEX idx_extension_provider_whatsapp_phone
  ON extension_provider_connections(account_id)
  WHERE provider='whatsapp' AND status='active';
CREATE INDEX idx_extension_publisher_keys_status
  ON extension_publisher_keys(tenant_id,space_id,status,publisher_id);
CREATE INDEX idx_extension_resource_jobs_actor
  ON extension_resource_jobs(tenant_id,space_id,project_id,installation_id,actor_id,created_at);
CREATE INDEX idx_extension_resource_jobs_dispatch
  ON extension_resource_jobs(status,updated_at,deadline_at);
CREATE INDEX idx_extension_resource_jobs_installation
  ON extension_resource_jobs(tenant_id,space_id,project_id,installation_id,requirement_id,status,created_at);
CREATE INDEX idx_fde_graduations_developer ON fde_graduations(developer_id, created_at DESC);
CREATE INDEX idx_fde_graduations_space ON fde_graduations(space_id, created_at);
CREATE INDEX idx_ff_name ON feature_flags (name, enabled);
CREATE INDEX idx_gdpr_erasure_outbox_due
  ON gdpr_erasure_outbox (status, next_attempt_at, created_at);
CREATE INDEX idx_gdpr_subject ON gdpr_requests (subject_id, request_type);
CREATE INDEX idx_gdpr_tenant ON gdpr_requests (tenant_id, status, created_at DESC);
CREATE UNIQUE INDEX idx_higgsfield_accounts_owner_scope
  ON assistant_higgsfield_accounts(tenant_id,space_id,COALESCE(project_id,''),owner_user_id);
CREATE INDEX idx_higgsfield_accounts_scope
  ON assistant_higgsfield_accounts(tenant_id,space_id,project_id,status,updated_at);
CREATE INDEX idx_higgsfield_estimates_owner
  ON assistant_higgsfield_estimates(account_id,owner_user_id,expires_at);
CREATE INDEX idx_higgsfield_requests_owner
  ON assistant_higgsfield_requests(tenant_id,space_id,project_id,owner_user_id,created_at);
CREATE INDEX idx_ik_expires ON idempotency_keys (expires_at)
  WHERE status != 'completed';
CREATE INDEX idx_ik_tenant ON idempotency_keys (tenant_id, resource_type);
CREATE INDEX idx_invoices_org ON invoices(org_id);
CREATE UNIQUE INDEX idx_invoices_stripe_id ON invoices(stripe_invoice_id)
  WHERE stripe_invoice_id IS NOT NULL;
CREATE INDEX idx_kb_cache_cleanup_due
  ON kb_document_deletion_operations(operation_kind, cache_cleanup_status, state, next_attempt_at, created_at);
CREATE INDEX idx_kb_chunks_sparse_scope
  ON kb_chunks(tenant_id, space_id, project_id, required_role_rank, deleted_at);
CREATE INDEX idx_kb_docs_project ON kb_documents(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_kb_docs_space   ON kb_documents(space_id);
CREATE INDEX idx_kb_docs_status  ON kb_documents(status);
CREATE INDEX idx_kb_docs_tenant  ON kb_documents(tenant_id);
CREATE INDEX idx_kb_document_deletion_due
  ON kb_document_deletion_operations(state, next_attempt_at, lease_until, created_at);
CREATE INDEX idx_kb_document_deletion_scope
  ON kb_document_deletion_operations(tenant_id, space_id, state);
CREATE INDEX idx_kb_document_idempotency_document
  ON kb_document_idempotency_requests(document_id, tenant_id, space_id);
CREATE INDEX idx_kb_document_mutation_lease_expiry
  ON kb_document_mutation_leases(lease_until);
CREATE INDEX idx_kb_documents_archive_scope
  ON kb_documents(tenant_id, space_id, project_id, status, id);
CREATE INDEX idx_kb_documents_embedding_model ON kb_documents(status, embedding_model);
CREATE INDEX idx_kb_documents_pdf_source
  ON kb_documents(tenant_id, space_id, project_id, source_sha256)
  WHERE source_sha256 IS NOT NULL;
CREATE INDEX idx_kb_documents_source_lineage
  ON kb_documents(tenant_id,space_id,project_id,source_adapter,source_state,id);
CREATE INDEX idx_kb_external_publication_documents_document
  ON kb_external_publication_documents(tenant_id, space_id, project_id, document_id);
CREATE INDEX idx_kb_external_publication_documents_revision
  ON kb_external_publication_documents(tenant_id,space_id,project_id,publication_id,publication_revision,document_id);
CREATE INDEX idx_kb_external_publication_events_scope
  ON kb_external_publication_events(tenant_id,space_id,project_id,publication_id,to_revision);
CREATE INDEX idx_kb_external_publication_tombstones_scope
  ON kb_external_publication_tombstones(tenant_id,space_id,project_id,deleted_at);
CREATE INDEX idx_kb_external_publications_scope
  ON kb_external_publications(tenant_id, space_id, project_id);
CREATE INDEX idx_kb_source_refresh_latest
  ON kb_source_refresh_operations(tenant_id,space_id,document_id,created_at DESC);
CREATE UNIQUE INDEX idx_kb_source_refresh_one_active
  ON kb_source_refresh_operations(tenant_id,space_id,document_id)
  WHERE state IN ('fetching','preview_ready');
CREATE INDEX idx_kb_source_refresh_schedules_due
  ON kb_source_refresh_schedules(enabled,next_run_at,lease_expires_at);
CREATE INDEX idx_kb_source_refresh_schedules_owner
  ON kb_source_refresh_schedules(tenant_id,space_id,project_id,owner_user_id,enabled);
CREATE UNIQUE INDEX idx_kb_space_cache_erasure_request
  ON kb_document_deletion_operations(erasure_request_id, space_id)
  WHERE operation_kind = 'space_cache' AND erasure_request_id IS NOT NULL;
CREATE INDEX idx_kb_website_crawl_expiry
  ON kb_website_crawl_operations(tenant_id,expires_at,id);
CREATE INDEX idx_kb_website_crawl_pages_queue
  ON kb_website_crawl_pages(operation_id,status,depth,created_at,id);
CREATE INDEX idx_kb_website_refresh_usage_outbox_pending
  ON kb_website_refresh_usage_outbox(status,created_at,run_id);
CREATE INDEX idx_live_runtime_observation_audit
  ON workspace_live_runtime_observation_audit(runtime_id, allocation_generation, created_at);
CREATE INDEX idx_live_runtime_observations_current
  ON workspace_live_runtime_observations(runtime_id, allocation_generation, revoked_at, valid_until);
CREATE INDEX idx_llm_token_reservations_org_status ON llm_token_reservations(org_id,status,expires_at,created_at);
CREATE INDEX idx_llm_token_reservations_run ON llm_token_reservations(org_id,run_id,status);
CREATE INDEX idx_managed_execution_approvals_scope ON managed_execution_approvals(tenant_id,space_id,status,expires_at);
CREATE INDEX idx_managed_reconciliation_findings_queue
  ON managed_service_reconciliation_findings(status, kind, provider, last_seen_at);
CREATE INDEX idx_managed_service_accounts_agentport
  ON managed_service_accounts(tenant_id, agentport_agent_id, agentport_account_id);
CREATE INDEX idx_managed_service_accounts_owner
  ON managed_service_accounts(tenant_id, owner_type, owner_id, lifecycle_state);
CREATE INDEX idx_managed_service_accounts_project
  ON managed_service_accounts(tenant_id, space_id, project_id, provider, lifecycle_state);
CREATE INDEX idx_managed_service_capability_audit_version
  ON managed_service_capability_audit(provider,service_id,version,created_at);
CREATE INDEX idx_managed_service_commercial_agreement_audit_agreement
  ON managed_service_commercial_agreement_audit(agreement_id, created_at);
CREATE INDEX idx_managed_service_commercial_agreements_provider
  ON managed_service_commercial_agreements(provider, verification_status);
CREATE INDEX idx_managed_service_cost_budget_alert_delivery_due
  ON managed_service_cost_budget_alert_deliveries(status,next_at,lease_until,created_at);
CREATE INDEX idx_managed_service_cost_budget_alert_delivery_owner
  ON managed_service_cost_budget_alert_deliveries(tenant_id,space_id,user_id,status,created_at DESC);
CREATE INDEX idx_managed_service_cost_budget_alert_owner
  ON managed_service_cost_budget_alerts(tenant_id,space_id,project_id,acknowledged_at,created_at DESC);
CREATE INDEX idx_managed_service_cost_budget_email_due
  ON managed_service_cost_budget_email_deliveries(status,next_at,lease_until,created_at);
CREATE INDEX idx_managed_service_cost_budget_email_owner
  ON managed_service_cost_budget_email_deliveries(tenant_id,space_id,user_id,status,created_at DESC);
CREATE INDEX idx_managed_service_cost_budget_owner
  ON managed_service_cost_budgets(tenant_id,space_id,project_id,updated_at);
CREATE UNIQUE INDEX idx_managed_service_cost_budget_scope
  ON managed_service_cost_budgets(tenant_id,space_id,COALESCE(project_id,''),provider,service_id,provenance,currency);
CREATE INDEX idx_managed_service_cost_observation_operation
  ON managed_service_provider_cost_observations(tenant_id,operation_ref_sha256);
CREATE INDEX idx_managed_service_cost_observation_period
  ON managed_service_provider_cost_observations(tenant_id,space_id,provider,service_id,period_start,period_end,currency);
CREATE INDEX idx_managed_service_cost_receipt_operation
  ON managed_service_provider_cost_receipts(tenant_id,operation_ref_hash);
CREATE INDEX idx_managed_service_cost_receipt_period
  ON managed_service_provider_cost_receipts(tenant_id,space_id,provider,service_id,period_start,period_end,currency);
CREATE INDEX idx_managed_service_credit_reservations_operation
  ON managed_service_credit_reservations(org_id, provider, service_id, operation_id);
CREATE INDEX idx_managed_service_credit_reservations_quota
  ON managed_service_credit_reservations(org_id, status, expires_at);
CREATE INDEX idx_managed_service_entitlement_audit_scope
  ON managed_service_entitlement_audit(plan_tier,provider,service_id,operation_name,region,created_at);
CREATE INDEX idx_managed_service_entitlements_admission
  ON managed_service_plan_entitlements(plan_tier,provider,service_id,operation_name,region,status);
CREATE INDEX idx_managed_service_meter_outbox_retry
  ON managed_service_meter_outbox(status,next_attempt_at,created_at);
CREATE INDEX idx_managed_service_model_entitlement_audit_scope
  ON managed_service_model_entitlement_audit(plan_tier,provider,service_id,operation_name,model_id,region,created_at);
CREATE INDEX idx_managed_service_model_entitlements_admission
  ON managed_service_model_entitlements(plan_tier,provider,service_id,operation_name,region,model_id,status);
CREATE INDEX idx_managed_service_model_results_expiry
  ON managed_service_model_results(expires_at);
CREATE INDEX idx_managed_service_offering_audit_offering
  ON managed_service_offering_audit(offering_id, created_at);
CREATE INDEX idx_managed_service_operation_quotes_offering
  ON managed_service_operation_quotes(tenant_id, offering_id, status, expires_at) WHERE offering_id IS NOT NULL;
CREATE INDEX idx_managed_service_operation_quotes_owner
  ON managed_service_operation_quotes(tenant_id, space_id, requester_user_id, status, expires_at);
CREATE INDEX idx_managed_service_operations_account
  ON managed_service_operations(tenant_id, account_id, created_at);
CREATE INDEX idx_managed_service_operations_due_reconciliation
  ON managed_service_operations(provider, service_id, status, next_reconcile_at);
CREATE INDEX idx_managed_service_operations_expired_userport
  ON managed_service_operations(lease_until, created_at)
  WHERE operation_name IN ('agentport_connector_sync','agentport_connector_revoke') AND status='running';
CREATE UNIQUE INDEX idx_managed_service_operations_quote
  ON managed_service_operations(quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX idx_managed_service_operations_reconcile
  ON managed_service_operations(tenant_id, status, updated_at);
CREATE INDEX idx_managed_service_owner_links_active
  ON managed_service_owner_links(tenant_id,owner_type,owner_id,status);
CREATE UNIQUE INDEX idx_managed_service_owner_links_one_active
  ON managed_service_owner_links(tenant_id,owner_type,owner_id,agentport_principal_id) WHERE status='active';
CREATE INDEX idx_managed_service_payer_mandate_audit
  ON managed_service_payer_mandate_audit(mandate_id,created_at);
CREATE UNIQUE INDEX idx_managed_service_payer_mandates_one_active
  ON managed_service_payer_mandates(tenant_id,payer_type,payer_id,mandate_key) WHERE status='active';
CREATE INDEX idx_managed_service_payer_mandates_scope
  ON managed_service_payer_mandates(tenant_id,payer_type,payer_id,status);
CREATE INDEX idx_managed_service_reservations_agent_period
  ON managed_service_credit_reservations(org_id,agentport_agent_id,payer_mandate_id,status,created_at);
CREATE INDEX idx_managed_service_subscription_charges_tenant ON managed_service_subscription_charges(tenant_id, status, period_start);
CREATE INDEX idx_managed_service_subscriptions_due
  ON managed_service_subscriptions(renewal_state, current_period_end);
CREATE INDEX idx_market_radar_live ON market_radar_signals(verified, observed_at DESC);
CREATE INDEX idx_marketplace_license_refund_cases_order
  ON marketplace_license_refund_cases(provider_order_id, tenant_id, listing_id);
CREATE INDEX idx_marketplace_license_refund_cases_review
  ON marketplace_license_refund_cases(state, created_at, id);
CREATE UNIQUE INDEX idx_marketplace_license_tenant_listing ON marketplace_license_purchases(tenant_id, listing_id);
CREATE INDEX idx_mcp_servers_provider ON mcp_servers (space_id, connector_provider);
CREATE UNIQUE INDEX idx_mcp_servers_provider_pin
  ON mcp_servers (space_id, tenant_id, name)
  WHERE connector_provider IN ('composio', 'pipedream');
CREATE INDEX idx_mcp_servers_space ON mcp_servers (space_id, enabled);
CREATE INDEX idx_mcp_servers_tenant ON mcp_servers (tenant_id);
CREATE INDEX idx_ml_installs ON marketplace_listings (status, install_count DESC);
CREATE INDEX idx_ml_rating ON marketplace_listings (status, avg_rating DESC);
CREATE INDEX idx_ml_status ON marketplace_listings (status, category, published_at DESC);
CREATE INDEX idx_ml_tenant ON marketplace_listings (tenant_id);
CREATE INDEX idx_modal_sandbox_operation_events_scope
  ON modal_sandbox_operation_events(tenant_id,space_id,project_id,operation_id,created_at);
CREATE INDEX idx_modal_sandbox_operations_recovery
  ON modal_sandbox_operations(state,updated_at);
CREATE INDEX idx_modal_sandbox_operations_scope
  ON modal_sandbox_operations(tenant_id,space_id,project_id,created_at);
CREATE INDEX idx_mr_listing ON marketplace_reviews (listing_id, created_at DESC);
CREATE UNIQUE INDEX idx_mr_unique ON marketplace_reviews (listing_id, tenant_id);
CREATE UNIQUE INDEX idx_nemail_addresses_address ON nemail_addresses(address) WHERE deleted_at IS NULL;
CREATE INDEX idx_nemail_api_keys_tenant ON nemail_api_keys(nemail_tenant_id);
CREATE INDEX idx_nemail_attachments_message ON nemail_attachments(nemail_tenant_id, message_id);
CREATE UNIQUE INDEX idx_nemail_deliveries_message_recipient ON nemail_deliveries(message_id, recipient) WHERE message_id IS NOT NULL;
CREATE INDEX idx_nemail_deliveries_status ON nemail_deliveries(nemail_tenant_id, status, created_at);
CREATE INDEX idx_nemail_deliveries_tenant ON nemail_deliveries(nemail_tenant_id, created_at);
CREATE INDEX idx_nemail_events_pending ON nemail_events(created_at) WHERE dispatched_at IS NULL;
CREATE UNIQUE INDEX idx_nemail_events_unique ON nemail_events(event_type, COALESCE(message_id, ''), COALESCE(delivery_id, ''));
CREATE UNIQUE INDEX idx_nemail_inboxes_address ON nemail_inboxes(address) WHERE status != 'deleted';
CREATE INDEX idx_nemail_inboxes_tenant ON nemail_inboxes(nemail_tenant_id, status, created_at);
CREATE UNIQUE INDEX idx_nemail_messages_dedup ON nemail_messages(inbox_id, message_id_header) WHERE message_id_header IS NOT NULL AND direction = 'inbound';
CREATE UNIQUE INDEX idx_nemail_messages_dedup_raw ON nemail_messages(inbox_id, raw_sha256)
  WHERE direction = 'inbound' AND message_id_header IS NULL AND raw_sha256 IS NOT NULL;
CREATE INDEX idx_nemail_messages_inbox ON nemail_messages(nemail_tenant_id, inbox_id, received_at);
CREATE INDEX idx_nemail_messages_thread ON nemail_messages(nemail_tenant_id, thread_id, received_at);
CREATE INDEX idx_nemail_tenants_org ON nemail_tenants(org_id) WHERE org_id IS NOT NULL;
CREATE INDEX idx_nemail_threads_inbox ON nemail_threads(nemail_tenant_id, inbox_id, last_message_at);
CREATE INDEX idx_nemail_usage_period ON nemail_usage(nemail_tenant_id, period);
CREATE INDEX idx_nemail_webhook_deliveries_due ON nemail_webhook_deliveries(next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_notification_delivery_receipt ON notification_delivery_attempts (tenant_id, provider_receipt_id);
CREATE INDEX idx_notification_delivery_tenant_recent
  ON notification_delivery_attempts (tenant_id, last_attempt_at DESC, notification_id);
CREATE INDEX idx_notification_preferences_digest
  ON notification_preferences (digest_enabled, space_id, user_id);
CREATE INDEX idx_notification_preferences_tenant
  ON notification_preferences (tenant_id);
CREATE INDEX idx_notifications_tenant_user
  ON notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX idx_notifications_unread
  ON notifications (tenant_id, user_id, read_at)
  WHERE read_at IS NULL;
CREATE INDEX idx_op_space ON oauth_providers (space_id, enabled);
CREATE UNIQUE INDEX idx_op_unique ON oauth_providers (space_id, provider);
CREATE INDEX idx_openrouter_generation_lookup
  ON openrouter_generation_receipts(generation_id, usage_event_id);
CREATE INDEX idx_openrouter_reconciliation_reports_day ON openrouter_reconciliation_reports(report_day,created_at);
CREATE INDEX idx_org_members_user ON org_members(user_id);
CREATE INDEX idx_os_state ON oauth_sessions (state, expires_at);
CREATE INDEX idx_password_reset_tokens_hash ON password_reset_tokens(token_hash);
CREATE INDEX idx_password_reset_tokens_user ON password_reset_tokens(product_space_id, end_user_id);
CREATE INDEX idx_platform_failures_reviewed ON platform_failures(reviewed, failed_at DESC);
CREATE INDEX idx_platform_failures_type ON platform_failures(message_type, failed_at DESC);
CREATE INDEX idx_portal_domains_tenant_kind_hostname
  ON portal_domains (tenant_id, kind, hostname);
CREATE INDEX idx_product_account_security_outbox_due
  ON product_account_security_outbox(status, next_attempt_at, lease_until);
CREATE INDEX idx_product_auth_email_outbox_due
  ON product_auth_email_outbox(status, next_attempt_at, lease_until);
CREATE INDEX idx_product_auth_email_outbox_subject
  ON product_auth_email_outbox(tenant_id, product_space_id, end_user_id, message_kind, status);
CREATE UNIQUE INDEX idx_product_end_users_login
  ON product_end_users(product_space_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX idx_product_end_users_phone
  ON product_end_users(product_space_id, phone_e164)
  WHERE phone_e164 IS NOT NULL;
CREATE INDEX idx_product_end_users_product ON product_end_users(product_space_id);
CREATE INDEX idx_product_user_subscriptions_provider_customer
  ON product_user_subscriptions(provider, provider_customer_id);
CREATE INDEX idx_product_webhooks_product ON product_webhooks(product_space_id);
CREATE INDEX idx_project_agent_email_addresses_scope
  ON project_agent_email_addresses(tenant_id, space_id, project_id, agent_id, status);
CREATE INDEX idx_project_main_private_state_backups_due
  ON project_main_private_state_backups(state,expires_at);
CREATE INDEX idx_project_main_private_state_backups_scope
  ON project_main_private_state_backups(tenant_id,space_id,project_id,created_at);
CREATE UNIQUE INDEX idx_project_main_restart_recipe_audit_revision
  ON project_main_restart_recipe_audit(tenant_id,space_id,project_id,new_version);
CREATE INDEX idx_project_main_runtime_budget_reservation
  ON project_main_runtime_registry(budget_reservation_id);
CREATE INDEX idx_project_main_runtime_profile_audit_scope
  ON project_main_runtime_profile_audit(tenant_id,space_id,project_id,created_at);
CREATE INDEX idx_project_main_runtime_state
  ON project_main_runtime_registry(tenant_id,state,last_seen_at);
CREATE INDEX idx_project_steward_decisions_scope
  ON project_steward_decisions(tenant_id, space_id, project_id, created_at DESC);
CREATE INDEX idx_project_steward_runs_claim ON project_steward_runs(claimed_day, lease_until);
CREATE INDEX idx_provider_event_dead_letters_created ON provider_event_dead_letters(created_at);
CREATE INDEX idx_provisioner_cleanup_outbox_due
  ON provisioner_cleanup_outbox (next_attempt_at);
CREATE INDEX idx_public_api_keys_tenant ON public_api_keys (tenant_id, status);
CREATE INDEX idx_queue_health_checks_status_observed
  ON queue_health_checks(status, observed_at DESC);
CREATE INDEX idx_queue_log_type ON queue_events_log(event_type, processed_at DESC);
CREATE INDEX idx_run_timeline_steps_tenant_started ON run_timeline_steps (tenant_id, started_at);
CREATE INDEX idx_sa_prefix ON service_accounts (key_prefix);
CREATE INDEX idx_sa_tenant ON service_accounts (tenant_id);
CREATE INDEX idx_sandbox_agent37_usage_owner_period
  ON sandbox_agent37_usage_snapshots(tenant_id,owner_id,period_start,period_end,observed_at);
CREATE INDEX idx_sandbox_agentport_operations_due
  ON sandbox_agentport_operations(status, updated_at);
CREATE INDEX idx_sandbox_agentport_operations_revoke_due
  ON sandbox_agentport_operations(operation, status, next_reconcile_at, lease_until);
CREATE INDEX idx_sandbox_agentport_shares_agent
  ON sandbox_agentport_shares(tenant_id, agentport_agent_id, status);
CREATE INDEX idx_sandbox_agentport_shares_owner
  ON sandbox_agentport_shares(tenant_id, owner_id, space_id, project_id, status);
CREATE INDEX idx_sandbox_allocation_reconciliation_time
  ON sandbox_allocation_reconciliation_receipts(observed_at);
CREATE INDEX idx_sandbox_allocations_external ON sandbox_allocations(provider,external_id,status);
CREATE INDEX idx_sandbox_artifact_transfer_status
  ON sandbox_artifact_transfers(tenant_id,status,updated_at);
CREATE INDEX idx_sandbox_billing_reconciliation_status
  ON sandbox_billing_reconciliations(status,observed_at);
CREATE INDEX idx_sandbox_computers_owner ON sandbox_computers(tenant_id,owner_id,state);
CREATE INDEX idx_sandbox_computers_project ON sandbox_computers(tenant_id,space_id,project_id,branch,state);
CREATE INDEX idx_sandbox_connections_credential_check
  ON sandbox_connections(tenant_id, owner_id, credential_check_status, updated_at);
CREATE UNIQUE INDEX idx_sandbox_connections_idempotency ON sandbox_connections(tenant_id,owner_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_sandbox_connections_tenant ON sandbox_connections(tenant_id,provider,status);
CREATE INDEX idx_sandbox_executions_busy_accounts
  ON sandbox_executions(computer_id, status, account);
CREATE INDEX idx_sandbox_executions_status ON sandbox_executions(tenant_id,computer_id,status,created_at);
CREATE INDEX idx_sandbox_filesystems_scope ON sandbox_filesystems(tenant_id,space_id,project_id,branch,status);
CREATE INDEX idx_sandbox_grants_lookup ON sandbox_grants(tenant_id,grantee_type,grantee_id,revoked_at);
CREATE INDEX idx_sandbox_operations_pending ON sandbox_operations(status,updated_at);
CREATE INDEX idx_sandbox_provider_cost_period
  ON sandbox_provider_cost_receipts(tenant_id,provider,period_start,period_end,currency);
CREATE INDEX idx_sandbox_provider_deletion_pending
  ON sandbox_provider_deletion_operations(status,updated_at);
CREATE INDEX idx_sandbox_provider_deletion_scope
  ON sandbox_provider_deletion_operations(tenant_id,space_id,project_id,status);
CREATE INDEX idx_sandbox_provider_manual_receipt_tenant
  ON sandbox_provider_deletion_manual_receipts(tenant_id,recorded_at);
CREATE UNIQUE INDEX idx_sandbox_publications_idempotency
  ON sandbox_publications(tenant_id,filesystem_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_sandbox_publications_pending ON sandbox_publications(status,updated_at);
CREATE INDEX idx_sandbox_template_audit_version
  ON sandbox_template_audit(template_id,version,created_at);
CREATE INDEX idx_sandbox_usage_tenant_time ON sandbox_usage_events(tenant_id,created_at);
CREATE INDEX idx_sandbox_workspace_blobs_expiry
  ON sandbox_workspace_blobs(expires_at);
CREATE INDEX idx_sandbox_workspace_publication_blobs_blob
  ON sandbox_workspace_publication_blobs(blob_id);
CREATE INDEX idx_sandbox_workspace_snapshots_expiry
  ON sandbox_workspace_snapshots(status,expires_at);
CREATE INDEX idx_scheduled_job_dispatches_active
  ON scheduled_job_dispatches(job_id, status, lease_until);
CREATE INDEX idx_scheduled_job_dispatches_retention
  ON scheduled_job_dispatches(updated_at);
CREATE INDEX idx_scheduled_job_dispatches_unknown
  ON scheduled_job_dispatches(job_id, status) WHERE status = 'outcome_unknown';
CREATE INDEX idx_scheduled_job_revisions_job_state ON scheduled_job_revisions(job_id, state);
CREATE UNIQUE INDEX idx_scheduled_job_revisions_one_active ON scheduled_job_revisions(job_id) WHERE state = 'active';
CREATE UNIQUE INDEX idx_scheduled_job_revisions_one_pending ON scheduled_job_revisions(job_id) WHERE state = 'pending_confirmation';
CREATE INDEX idx_scheduled_job_runs_job ON scheduled_job_runs(job_id, fired_at DESC);
CREATE INDEX idx_scheduled_job_runs_project ON scheduled_job_runs(project_id, fired_at DESC);
CREATE INDEX idx_scheduled_job_runs_qa_seed_batch
  ON scheduled_job_runs(tenant_id,space_id,seed_batch_id) WHERE seed_batch_id IS NOT NULL;
CREATE UNIQUE INDEX idx_scheduled_job_runs_run_id
  ON scheduled_job_runs(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX idx_scheduled_jobs_dispatch ON scheduled_jobs(enabled, space_id);
CREATE INDEX idx_scheduled_jobs_due ON scheduled_jobs(enabled, status, next_run_at);
CREATE INDEX idx_scheduled_jobs_project ON scheduled_jobs(project_id);
CREATE INDEX idx_scheduled_jobs_seed_batch
  ON scheduled_jobs(tenant_id, space_id, seed_batch_id) WHERE seed_batch_id IS NOT NULL;
CREATE INDEX idx_scheduled_jobs_space ON scheduled_jobs(space_id);
CREATE INDEX idx_scheduled_jobs_workflow_template
  ON scheduled_jobs(space_id, workflow_template_id) WHERE workflow_template_id IS NOT NULL;
CREATE INDEX idx_sidecar_runtime_profile_audit_scope
  ON sidecar_runtime_execution_profile_audit(tenant_id, space_id, project_id, installation_id, container_id, created_at);
CREATE INDEX idx_sm_email ON space_members (space_id, email);
CREATE INDEX idx_sm_space ON space_members (space_id, suspended_at);
CREATE UNIQUE INDEX idx_sm_unique ON space_members (space_id, end_user_id);
CREATE INDEX idx_space_action_limit_revisions ON space_action_limit_revisions (tenant_id, space_id, created_at);
CREATE UNIQUE INDEX idx_space_business_role_review_active
  ON space_business_role_reviews(tenant_id,space_id,end_user_id,blueprint_id,artifact_sha256,business_role_id)
  WHERE status='proposal_only';
CREATE INDEX idx_space_business_role_review_member
  ON space_business_role_reviews(tenant_id,space_id,end_user_id,status,reviewed_at);
CREATE INDEX idx_space_chat_retention_due
  ON space_chat_retention (retention_days, last_swept_at);
CREATE UNIQUE INDEX idx_space_credentials_project
  ON space_credentials(space_id, project_id, name) WHERE scope = 'space' AND project_id IS NOT NULL;
CREATE INDEX idx_space_credentials_project_lookup
  ON space_credentials(tenant_id, space_id, project_id, name) WHERE project_id IS NOT NULL;
CREATE UNIQUE INDEX idx_space_credentials_space
  ON space_credentials(space_id, name) WHERE scope = 'space' AND project_id IS NULL;
CREATE INDEX idx_space_credentials_tenant ON space_credentials(tenant_id);
CREATE UNIQUE INDEX idx_space_credentials_user
  ON space_credentials(space_id, name, user_id) WHERE scope = 'user';
CREATE INDEX idx_space_credentials_user_lookup ON space_credentials(space_id, user_id) WHERE scope = 'user';
CREATE INDEX idx_space_department_leads_tenant
  ON space_department_leads (tenant_id, space_id);
CREATE INDEX idx_space_domains_space ON space_domains(tenant_id, space_id, status);
CREATE INDEX idx_space_member_invitation_email_outbox_due
  ON space_member_invitation_email_outbox(status, next_attempt_at, lease_until);
CREATE UNIQUE INDEX idx_space_member_invitations_pending_recipient
  ON space_member_invitations(tenant_id,space_id,recipient_email_hash) WHERE status='pending';
CREATE INDEX idx_space_member_invitations_recipient
  ON space_member_invitations(product_id,recipient_email_hash,status,expires_at);
CREATE INDEX idx_space_member_invitations_scope
  ON space_member_invitations(tenant_id,space_id,status,created_at);
CREATE UNIQUE INDEX idx_space_ownership_one_pending
  ON space_ownership_transfers(tenant_id, space_id) WHERE status='pending';
CREATE INDEX idx_space_provisioning_leases_expiry
  ON space_provisioning_leases (lease_expires_at);
CREATE INDEX idx_space_provisioning_outbox_retry
  ON space_provisioning_outbox(status, next_attempt_at, created_at);
CREATE INDEX idx_spaces_parent ON spaces(parent_space_id);
CREATE INDEX idx_spaces_pending_cleanup
  ON spaces(status, cleanup_completed_at, id);
CREATE INDEX idx_spaces_product_id ON spaces(product_id, status);
CREATE UNIQUE INDEX idx_spaces_product_slug ON spaces(product_slug)
  WHERE product_slug IS NOT NULL;
CREATE INDEX idx_spaces_spacetype ON spaces(spacetype_id);
CREATE INDEX idx_spaces_tenant ON spaces(tenant_id);
CREATE INDEX idx_spacetypes_org ON spacetypes(org_id);
CREATE INDEX idx_status_incident_updates_incident ON status_incident_updates (incident_id, created_at);
CREATE INDEX idx_status_incidents_state ON status_incidents (state, resolved_at);
CREATE INDEX idx_stt_space_type ON space_type_tools (space_type_id, enabled);
CREATE INDEX idx_stt_tenant ON space_type_tools (tenant_id);
CREATE UNIQUE INDEX idx_stt_unique ON space_type_tools (space_type_id, tool_id);
CREATE INDEX idx_subscriptions_org ON subscriptions(org_id);
CREATE INDEX idx_synthetic_results_created_at
  ON synthetic_results (created_at);
CREATE UNIQUE INDEX idx_template_subscription_provider_id ON template_subscriptions(provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;
CREATE INDEX idx_template_subscription_refund_listing
  ON marketplace_template_subscription_refund_cases(listing_id, created_at DESC, id DESC);
CREATE INDEX idx_template_subscription_refund_review
  ON marketplace_template_subscription_refund_cases(state, created_at DESC, id DESC);
CREATE INDEX idx_template_subscription_refund_space
  ON marketplace_template_subscription_refund_cases(space_id, created_at DESC, id DESC);
CREATE INDEX idx_template_subscriptions_listing ON template_subscriptions(marketplace_listing_id, status, updated_at DESC);
CREATE INDEX idx_template_subscriptions_space ON template_subscriptions(space_id, status);
CREATE INDEX idx_threads_space_user
  ON threads (space_id, end_user_id, last_message_at DESC);
CREATE INDEX idx_threads_tenant
  ON threads (tenant_id, created_at DESC);
CREATE INDEX idx_threads_tenant_activity
  ON threads (tenant_id, last_active_at DESC);
CREATE INDEX idx_triggers_project ON triggers(project_id, enabled);
CREATE INDEX idx_triggers_space ON triggers(space_id, enabled);
CREATE INDEX idx_triggers_tenant ON triggers(tenant_id);
CREATE INDEX idx_ts_tenant ON thread_sessions (tenant_id, space_id);
CREATE INDEX idx_ts_thread ON thread_sessions (thread_id, created_at ASC);
CREATE INDEX idx_usage_events_chain_id ON usage_events(chain_id,recorded_at) WHERE chain_id IS NOT NULL;
CREATE UNIQUE INDEX idx_usage_events_hash ON usage_events(event_hash) WHERE event_hash IS NOT NULL;
CREATE INDEX idx_usage_events_installation_time
  ON usage_events(org_id, installation_id, recorded_at);
CREATE INDEX idx_usage_events_person_time ON usage_events(org_id, originator_user_id, recorded_at);
CREATE INDEX idx_usage_events_project_time
  ON usage_events(org_id, space_id, project_id, recorded_at);
CREATE INDEX idx_usage_events_seed_batch
  ON usage_events(org_id, seed_batch_id) WHERE seed_batch_id IS NOT NULL;
CREATE INDEX idx_usage_events_service_identity
  ON usage_events(org_id, space_id, service_identity_id, recorded_at);
CREATE INDEX idx_usage_org_event_window
  ON usage_events(org_id, event_type, recorded_at);
CREATE INDEX idx_usage_org_month ON usage_events(org_id, recorded_at);
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_org ON users(org_id);
CREATE INDEX idx_virtual_cli_latest
  ON virtual_cli_commands(tenant_id, space_id, project_id, user_id, name, version DESC);
CREATE INDEX idx_wd_pending ON webhook_deliveries (status, next_attempt_at)
  WHERE status = 'pending';
CREATE INDEX idx_wd_sub ON webhook_deliveries (subscription_id, created_at DESC);
CREATE INDEX idx_web_push_subscriptions_user
  ON web_push_subscriptions(tenant_id, user_id);
CREATE INDEX idx_website_widget_usage_expiry ON website_widget_usage (expires_at);
CREATE INDEX idx_whatsapp_auth_lookup
  ON whatsapp_auth_challenges(product_space_id, phone_e164, created_at DESC);
CREATE UNIQUE INDEX idx_whatsapp_auth_magic
  ON whatsapp_auth_challenges(product_space_id, magic_hash);
CREATE INDEX idx_whatsapp_customer_test_challenge_scope
  ON assistant_channel_member_customer_test_challenges
    (tenant_id, space_id, user_id, project_id, installation_id, expires_at);
CREATE INDEX idx_whatsapp_customer_test_event_keys
  ON assistant_channel_member_customer_test_sessions (provider_route_key, started_event_key, ended_event_key);
CREATE INDEX idx_whatsapp_customer_test_event_receipts
  ON assistant_channel_member_customer_test_events (test_session_id, expires_at);
CREATE INDEX idx_whatsapp_customer_test_member_scope
  ON assistant_channel_member_customer_test_sessions
    (tenant_id, space_id, user_id, project_id, installation_id, status, expires_at);
CREATE UNIQUE INDEX idx_whatsapp_customer_test_one_active_sender
  ON assistant_channel_member_customer_test_sessions (channel, provider_route_key, sender_key)
  WHERE status = 'active';
CREATE INDEX idx_workflow_budget_installation_status
  ON workflow_budget_reservations(org_id, installation_id, status, expires_at);
CREATE INDEX idx_workflow_budget_org_status ON workflow_budget_reservations(org_id, status, expires_at);
CREATE INDEX idx_workflow_budget_project_status
  ON workflow_budget_reservations(org_id, space_id, project_id, status, expires_at);
CREATE INDEX idx_workflow_templates_status ON workflow_templates(status, sort_order);
CREATE INDEX idx_workspace_browser_profile_erasure
  ON workspace_browser_profile_registry(tenant_id,space_id,project_id,erasure_notified_at,last_seen_at);
CREATE INDEX idx_workspace_browser_session_erasure
  ON workspace_browser_session_registry(tenant_id,space_id,project_id,erasure_notified_at,closed_at,last_seen_at);
CREATE INDEX idx_workspace_erasure_backup_exports_scope
  ON workspace_erasure_backup_exports(tenant_id,jurisdiction,exported_at);
CREATE INDEX idx_workspace_runtime_erasure
  ON workspace_runtime_registry(tenant_id,space_id,project_id,erasure_notified_at,last_seen_at);
CREATE INDEX idx_workspace_runtime_snapshot_retention_due
  ON workspace_runtime_snapshot_retention(state,expires_at);
CREATE INDEX idx_workspace_runtime_snapshot_retention_scope
  ON workspace_runtime_snapshot_retention(tenant_id,space_id,project_id,created_at);
CREATE INDEX idx_ws_space ON webhook_subscriptions (space_id, enabled);
CREATE INDEX idx_ws_tenant ON webhook_subscriptions (tenant_id);
CREATE INDEX space_blackboard_cards_space ON space_blackboard_cards(tenant_id, space_id, updated_at);
CREATE INDEX space_blackboard_delivery_due ON space_blackboard_delivery(status,next_at,lease_until);
CREATE INDEX space_blackboard_events_inbox ON space_blackboard_events(tenant_id,space_id,project_id,created_at,event_id);
CREATE INDEX space_blackboard_policy_day ON space_blackboard_policy_uses(tenant_id,space_id,project_id,used_day);
CREATE INDEX space_blackboard_requests_source ON space_blackboard_requests(tenant_id,space_id,source_project_id,updated_at);
CREATE INDEX space_blackboard_requests_target ON space_blackboard_requests(tenant_id,space_id,target_project_id,updated_at);
CREATE INDEX space_blackboard_wakes_due ON space_blackboard_wakes(status,next_at,lease_until);
CREATE UNIQUE INDEX ux_msa_provider_ref
  ON managed_service_accounts(provider, provider_resource_ref)
  WHERE provider_resource_ref IS NOT NULL AND offering_id IS NOT NULL;
CREATE INDEX website_connections_owner ON website_connections(tenant_id,space_id,owner_user_id,status);
CREATE TRIGGER billing_shadow_decisions_no_delete
BEFORE DELETE ON billing_shadow_decisions
BEGIN
  SELECT RAISE(ABORT,'billing_shadow_decision_immutable');
END;
CREATE TRIGGER billing_shadow_decisions_no_update
BEFORE UPDATE ON billing_shadow_decisions
BEGIN
  SELECT RAISE(ABORT,'billing_shadow_decision_immutable');
END;
CREATE TRIGGER builder_reset_email_cancel_on_token_delete
AFTER DELETE ON builder_password_reset_tokens
BEGIN
  UPDATE builder_password_reset_email_outbox
     SET status = 'cancelled', encrypted_payload = '', active_notification_id = NULL,
         lease_token = NULL, lease_until = NULL, last_error_code = NULL, updated_at = datetime('now')
   WHERE token_id = OLD.id AND status IN ('pending', 'sending');
END;
CREATE TRIGGER builder_reset_email_cancel_on_token_use
AFTER UPDATE OF used_at ON builder_password_reset_tokens
WHEN NEW.used_at IS NOT NULL
BEGIN
  UPDATE builder_password_reset_email_outbox
     SET status = 'cancelled', encrypted_payload = '', active_notification_id = NULL,
         lease_token = NULL, lease_until = NULL, last_error_code = NULL, updated_at = datetime('now')
   WHERE token_id = NEW.id AND status IN ('pending', 'sending');
END;
CREATE TRIGGER credit_group_pool_reservation_admit
BEFORE INSERT ON credit_ledger_reservations
WHEN NEW.payer_kind='group_pool'
BEGIN
  SELECT CASE WHEN NEW.group_id IS NULL OR NEW.caller_id IS NULL
    THEN RAISE(ABORT,'credit_group_pool_caller_required') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_group_pools p WHERE p.pool_id=NEW.payer_id AND p.group_id=NEW.group_id
      AND p.status='active' AND julianday(p.expires_at)>julianday('now')
  ) THEN RAISE(ABORT,'credit_group_pool_unavailable') END;
  SELECT CASE WHEN COALESCE((
    SELECT SUM(CASE WHEN r.status='held' AND julianday(r.expires_at)>julianday('now') THEN r.credits
                    WHEN r.status='settled' THEN COALESCE(r.actual_credits,0) ELSE 0 END)
    FROM credit_ledger_reservations r WHERE r.payer_kind='group_pool'
      AND r.payer_id=NEW.payer_id AND r.group_id=NEW.group_id AND r.caller_id=NEW.caller_id
  ),0) + NEW.credits > (
    SELECT per_caller_cap FROM credit_group_pools WHERE pool_id=NEW.payer_id AND group_id=NEW.group_id
  ) THEN RAISE(ABORT,'credit_group_pool_caller_cap') END;
END;
CREATE TRIGGER credit_group_pool_transfer_preserve_holds
BEFORE INSERT ON credit_ledger
WHEN NEW.payer_kind='space_wallet' AND NEW.entry_type='pool_transfer' AND NEW.delta_credits<0
BEGIN
  SELECT CASE WHEN COALESCE((SELECT balance_credits FROM credit_ledger_buckets
    WHERE source_entry_id=NEW.related_entry_id AND payer_kind=NEW.payer_kind AND payer_id=NEW.payer_id),0) + NEW.delta_credits <
    COALESCE((SELECT SUM(a.credits) FROM credit_ledger_reservation_allocations a
      JOIN credit_ledger_reservations r USING(reservation_id)
      WHERE a.source_entry_id=NEW.related_entry_id AND r.status='held' AND julianday(r.expires_at)>julianday('now')),0)
    THEN RAISE(ABORT,'credit_bucket_reserved') END;
END;
CREATE TRIGGER credit_ledger_bucket_entry_validate
BEFORE INSERT ON credit_ledger
BEGIN
  SELECT CASE WHEN NEW.entry_type='grant' AND (NEW.delta_credits<=0 OR NEW.source_kind IS NULL)
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('debit','refund') AND NEW.related_entry_id IS NULL
      AND NOT (NEW.entry_type='debit' AND NEW.overdraft_allowed=1)
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('debit','refund') AND NEW.related_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM credit_ledger_buckets WHERE source_entry_id=NEW.related_entry_id
      AND payer_kind=NEW.payer_kind AND payer_id=NEW.payer_id)
    THEN RAISE(ABORT,'credit_ledger_source_not_found') END;
  SELECT CASE WHEN NEW.entry_type IN ('adjustment','pool_transfer') AND NEW.delta_credits>0 AND NEW.source_kind IS NULL
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('adjustment','pool_transfer') AND NEW.delta_credits<0 AND NEW.related_entry_id IS NULL
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('debit','adjustment','pool_transfer') AND NEW.delta_credits<0
    AND (NEW.overdraft_allowed=0 OR NEW.related_entry_id IS NOT NULL) AND
    (SELECT balance_credits FROM credit_ledger_buckets WHERE source_entry_id=NEW.related_entry_id) + NEW.delta_credits < 0
    THEN RAISE(ABORT,'credit_bucket_insufficient') END;
END;
CREATE TRIGGER credit_ledger_bucket_update
AFTER INSERT ON credit_ledger
BEGIN
  INSERT INTO credit_ledger_buckets(source_entry_id,payer_kind,payer_id,source_kind,expires_at,balance_credits,created_at)
    SELECT NEW.id,NEW.payer_kind,NEW.payer_id,NEW.source_kind,NEW.expires_at,NEW.delta_credits,NEW.created_at
    WHERE NEW.delta_credits>0 AND NEW.source_kind IS NOT NULL AND NEW.entry_type IN ('grant','adjustment','pool_transfer');
  UPDATE credit_ledger_buckets SET balance_credits=balance_credits+NEW.delta_credits
    WHERE NEW.delta_credits<0 AND source_entry_id=NEW.related_entry_id;
  UPDATE credit_ledger_buckets SET balance_credits=balance_credits+NEW.delta_credits
    WHERE NEW.entry_type='refund' AND source_entry_id=NEW.related_entry_id;
END;
CREATE TRIGGER credit_ledger_no_delete
BEFORE DELETE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_ledger_append_only');
END;
CREATE TRIGGER credit_ledger_no_update
BEFORE UPDATE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_ledger_append_only');
END;
CREATE TRIGGER credit_ledger_prevent_overdraft
BEFORE INSERT ON credit_ledger
WHEN NEW.overdraft_allowed=0 AND NEW.delta_credits < 0
BEGIN
  SELECT CASE WHEN COALESCE((SELECT balance_credits FROM credit_ledger_snapshots
    WHERE payer_kind=NEW.payer_kind AND payer_id=NEW.payer_id),0) + NEW.delta_credits < 0
    THEN RAISE(ABORT,'credit_balance_insufficient') END;
END;
CREATE TRIGGER credit_ledger_reservation_admit
BEFORE INSERT ON credit_ledger_reservations
BEGIN
  SELECT CASE WHEN NEW.credits > COALESCE((
    SELECT SUM(b.balance_credits - COALESCE(h.held_credits,0))
    FROM credit_ledger_buckets b
    LEFT JOIN (SELECT a.source_entry_id,SUM(a.credits) AS held_credits
      FROM credit_ledger_reservation_allocations a JOIN credit_ledger_reservations r USING(reservation_id)
      WHERE r.status='held' AND julianday(r.expires_at)>julianday('now') GROUP BY a.source_entry_id) h
      ON h.source_entry_id=b.source_entry_id
    WHERE b.payer_kind=NEW.payer_kind AND b.payer_id=NEW.payer_id
      AND (b.expires_at IS NULL OR julianday(b.expires_at)>julianday('now'))
  ),0) THEN RAISE(ABORT,'credit_balance_insufficient') END;
END;
CREATE TRIGGER credit_ledger_reservation_allocate
AFTER INSERT ON credit_ledger_reservations
BEGIN
  INSERT INTO credit_ledger_reservation_allocations(reservation_id,position,source_entry_id,credits)
  SELECT NEW.reservation_id,ROW_NUMBER() OVER (ORDER BY source_kind_order,expires_at,source_entry_id),source_entry_id,
    MIN(available,NEW.credits-(cumulative-available))
  FROM (
    SELECT b.source_entry_id,b.expires_at,
      CASE b.source_kind WHEN 'plan' THEN 0 ELSE 1 END AS source_kind_order,
      b.balance_credits-COALESCE(h.held_credits,0) AS available,
      SUM(b.balance_credits-COALESCE(h.held_credits,0)) OVER (
        ORDER BY CASE b.source_kind WHEN 'plan' THEN 0 ELSE 1 END,b.expires_at,b.source_entry_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cumulative
    FROM credit_ledger_buckets b
    LEFT JOIN (SELECT a.source_entry_id,SUM(a.credits) AS held_credits
      FROM credit_ledger_reservation_allocations a JOIN credit_ledger_reservations r USING(reservation_id)
      WHERE r.status='held' AND julianday(r.expires_at)>julianday('now') GROUP BY a.source_entry_id) h
      ON h.source_entry_id=b.source_entry_id
    WHERE b.payer_kind=NEW.payer_kind AND b.payer_id=NEW.payer_id
      AND (b.expires_at IS NULL OR julianday(b.expires_at)>julianday('now'))
  ) WHERE cumulative>NEW.credits-available AND NEW.credits-(cumulative-available)>0;
END;
CREATE TRIGGER credit_ledger_update_snapshot
AFTER INSERT ON credit_ledger
BEGIN
  INSERT INTO credit_ledger_snapshots(payer_kind,payer_id,balance_credits,last_entry_id,updated_at)
  VALUES(NEW.payer_kind,NEW.payer_id,NEW.delta_credits,NEW.id,NEW.created_at)
  ON CONFLICT(payer_kind,payer_id) DO UPDATE SET
    balance_credits=credit_ledger_snapshots.balance_credits+NEW.delta_credits,
    last_entry_id=NEW.id,
    updated_at=NEW.created_at;
END;
CREATE TRIGGER credit_ledger_validate_refund
BEFORE INSERT ON credit_ledger
WHEN NEW.entry_type = 'refund'
  AND NOT EXISTS (
    SELECT 1 FROM credit_ledger prior
    WHERE prior.payer_kind = NEW.payer_kind
      AND prior.payer_id = NEW.payer_id
      AND prior.idempotency_key = NEW.idempotency_key
  )
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_ledger source
    WHERE source.id = NEW.related_entry_id
      AND source.payer_kind = NEW.payer_kind
      AND source.payer_id = NEW.payer_id
      AND source.entry_type = 'grant'
      AND EXISTS (SELECT 1 FROM credit_ledger_buckets bucket WHERE bucket.source_entry_id = source.id)
      AND COALESCE((SELECT SUM(refund.delta_credits) FROM credit_ledger refund
        WHERE refund.related_entry_id = source.id AND refund.entry_type = 'refund'), 0) + NEW.delta_credits
        <= COALESCE((SELECT SUM(-debit.delta_credits) FROM credit_ledger debit
          WHERE debit.related_entry_id = source.id AND debit.entry_type = 'debit'), 0)
  ) THEN RAISE(ABORT, 'credit_refund_invalid') END;
END;
CREATE TRIGGER credit_wallet_usage_ledger_no_delete
BEFORE DELETE ON credit_wallet_usage_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_wallet_usage_ledger_append_only');
END;
CREATE TRIGGER credit_wallet_usage_ledger_no_update
BEFORE UPDATE ON credit_wallet_usage_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_wallet_usage_ledger_append_only');
END;
CREATE TRIGGER kb_chunks_ad AFTER DELETE ON kb_chunks BEGIN
  INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, content) VALUES('delete', old.rowid, old.content);
END;
CREATE TRIGGER kb_chunks_ai AFTER INSERT ON kb_chunks BEGIN
  INSERT INTO kb_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
END;
CREATE TRIGGER kb_chunks_au AFTER UPDATE OF content ON kb_chunks BEGIN
  INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, content) VALUES('delete', old.rowid, old.content);
  INSERT INTO kb_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
END;
CREATE TRIGGER kb_documents_connector_source_requires_host_grant
BEFORE INSERT ON kb_documents
WHEN NEW.source_adapter='connector'
  AND (NEW.source_connection_ref IS NULL OR length(NEW.source_connection_ref) NOT BETWEEN 1 AND 256
    OR NEW.source_grant_revision IS NULL)
BEGIN SELECT RAISE(ABORT, 'connector source requires host grant reference'); END;
CREATE TRIGGER kb_documents_connector_source_update_requires_host_grant
BEFORE UPDATE OF source_adapter,source_connection_ref,source_grant_revision ON kb_documents
WHEN NEW.source_adapter='connector'
  AND (NEW.source_connection_ref IS NULL OR length(NEW.source_connection_ref) NOT BETWEEN 1 AND 256
    OR NEW.source_grant_revision IS NULL)
BEGIN SELECT RAISE(ABORT, 'connector source requires host grant reference'); END;
CREATE TRIGGER kb_documents_current_website_source_requires_host_grant
BEFORE INSERT ON kb_documents
WHEN NEW.source_adapter='website' AND NEW.source_state='current'
  AND (NEW.source_connection_ref IS NULL OR length(NEW.source_connection_ref) NOT BETWEEN 1 AND 256
    OR NEW.source_grant_revision IS NULL)
BEGIN SELECT RAISE(ABORT, 'current website source requires host grant reference'); END;
CREATE TRIGGER kb_documents_current_website_source_update_requires_host_grant
BEFORE UPDATE OF source_adapter,source_connection_ref,source_grant_revision,source_state ON kb_documents
WHEN NEW.source_adapter='website' AND NEW.source_state='current'
  AND (NEW.source_connection_ref IS NULL OR length(NEW.source_connection_ref) NOT BETWEEN 1 AND 256
    OR NEW.source_grant_revision IS NULL)
BEGIN SELECT RAISE(ABORT, 'current website source requires host grant reference'); END;
CREATE TRIGGER kb_documents_website_connection_document_limit
BEFORE INSERT ON kb_documents
WHEN NEW.source_adapter='website' AND NEW.source_connection_ref IS NOT NULL
  AND (SELECT COUNT(*) FROM kb_documents WHERE tenant_id=NEW.tenant_id AND space_id=NEW.space_id
    AND source_connection_ref=NEW.source_connection_ref) >= 100
BEGIN SELECT RAISE(ABORT, 'website connection document limit exceeded'); END;
CREATE TRIGGER kb_external_publication_document_delete
AFTER DELETE ON kb_documents
BEGIN
  DELETE FROM kb_external_publication_documents
  WHERE document_id=OLD.id AND tenant_id=OLD.tenant_id AND space_id=OLD.space_id
    AND project_id=COALESCE(OLD.project_id, '_space');
END;
CREATE TRIGGER kb_external_publication_documents_scope_insert
BEFORE INSERT ON kb_external_publication_documents
WHEN NOT EXISTS (
  SELECT 1 FROM kb_external_publications p
  WHERE p.id=NEW.publication_id AND p.tenant_id=NEW.tenant_id
    AND p.space_id=NEW.space_id AND p.project_id=NEW.project_id
)
BEGIN SELECT RAISE(ABORT, 'external publication scope mismatch'); END;
CREATE TRIGGER kb_external_publication_documents_scope_update
BEFORE UPDATE ON kb_external_publication_documents
WHEN NOT EXISTS (
  SELECT 1 FROM kb_external_publications p
  WHERE p.id=NEW.publication_id AND p.tenant_id=NEW.tenant_id
    AND p.space_id=NEW.space_id AND p.project_id=NEW.project_id
)
BEGIN SELECT RAISE(ABORT, 'external publication scope mismatch'); END;
CREATE TRIGGER kb_search_cache_freshness_chunks_delete
AFTER DELETE ON kb_chunks
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_chunks_insert
AFTER INSERT ON kb_chunks
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_chunks_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON kb_chunks
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_chunks_update
AFTER UPDATE ON kb_chunks
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_documents_delete
AFTER DELETE ON kb_documents
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_documents_insert
AFTER INSERT ON kb_documents
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_documents_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON kb_documents
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_documents_update
AFTER UPDATE ON kb_documents
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_project_access_delete
AFTER DELETE ON project_access
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_project_access_insert
AFTER INSERT ON project_access
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_project_access_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON project_access
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_project_access_update
AFTER UPDATE ON project_access
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publication_membership_delete
AFTER DELETE ON kb_external_publication_documents
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publication_membership_insert
AFTER INSERT ON kb_external_publication_documents
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publication_membership_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON kb_external_publication_documents
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publication_membership_update
AFTER UPDATE ON kb_external_publication_documents
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publications_delete
AFTER DELETE ON kb_external_publications
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publications_insert
AFTER INSERT ON kb_external_publications
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publications_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON kb_external_publications
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_publications_update
AFTER UPDATE ON kb_external_publications
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_space_members_delete
AFTER DELETE ON space_members
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_space_members_insert
AFTER INSERT ON space_members
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_space_members_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON space_members
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_space_members_update
AFTER UPDATE OF tenant_id, space_id, end_user_id, role, suspended_at ON space_members
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id OR OLD.end_user_id != NEW.end_user_id
  OR OLD.role != NEW.role OR OLD.suspended_at IS NOT NEW.suspended_at
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_spaces_delete
AFTER DELETE ON spaces
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_spaces_insert
AFTER INSERT ON spaces
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_spaces_old_scope_update
AFTER UPDATE OF tenant_id, id ON spaces
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.id != NEW.id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_spaces_update
AFTER UPDATE OF tenant_id, id, status ON spaces
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.id != NEW.id OR OLD.status != NEW.status
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_website_connections_delete
AFTER DELETE ON website_connections
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_website_connections_insert
AFTER INSERT ON website_connections
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_website_connections_old_scope_update
AFTER UPDATE OF tenant_id, space_id ON website_connections
WHEN OLD.tenant_id != NEW.tenant_id OR OLD.space_id != NEW.space_id
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (OLD.tenant_id, OLD.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_search_cache_freshness_website_connections_update
AFTER UPDATE ON website_connections
BEGIN
  INSERT INTO kb_search_cache_freshness (tenant_id, space_id, generation, updated_at)
  VALUES (NEW.tenant_id, NEW.space_id, 1, datetime('now'))
  ON CONFLICT(tenant_id, space_id) DO UPDATE SET generation=generation+1, updated_at=datetime('now');
END;
CREATE TRIGGER kb_source_refresh_requires_current_website_source
BEFORE INSERT ON kb_source_refresh_operations
WHEN NOT EXISTS (
  SELECT 1 FROM kb_documents d JOIN website_connections wc
    ON wc.id=d.source_connection_ref AND wc.tenant_id=d.tenant_id AND wc.space_id=d.space_id
      AND wc.project_id=d.project_id AND wc.status='active'
  WHERE d.id=NEW.document_id AND d.tenant_id=NEW.tenant_id AND d.space_id=NEW.space_id
    AND d.project_id=NEW.project_id AND d.source_adapter='website' AND d.source_state='current'
    AND d.source_revision=NEW.source_revision AND d.source_connection_ref=NEW.connection_ref
)
BEGIN SELECT RAISE(ABORT, 'website refresh requires current source and grant'); END;
CREATE TRIGGER kb_source_refresh_schedule_pause_on_connection_revoke
AFTER UPDATE OF status ON website_connections
WHEN NEW.status!='active'
BEGIN
  UPDATE kb_source_refresh_schedules SET enabled=0,next_run_at=NULL,lease_token=NULL,lease_expires_at=NULL,
    last_result='paused',last_error_code='website_connection_revoked',generation=generation+1,updated_at=datetime('now')
  WHERE connection_ref=NEW.id AND tenant_id=NEW.tenant_id AND space_id=NEW.space_id AND enabled=1;
END;
CREATE TRIGGER kb_source_refresh_schedule_pause_on_source_change
AFTER UPDATE OF status,source_state,source_adapter,source_connection_ref ON kb_documents
WHEN NEW.status='deleting' OR NEW.source_state!='current' OR NEW.source_adapter!='website' OR NEW.source_connection_ref IS NULL
BEGIN
  UPDATE kb_source_refresh_schedules SET enabled=0,next_run_at=NULL,lease_token=NULL,lease_expires_at=NULL,
    last_result='paused',last_error_code='website_source_unavailable',generation=generation+1,updated_at=datetime('now')
  WHERE document_id=NEW.id AND enabled=1;
END;
CREATE TRIGGER kb_source_refresh_schedule_requires_current_grant
BEFORE INSERT ON kb_source_refresh_schedules
WHEN NEW.enabled=1 AND (
  NOT EXISTS (
    SELECT 1 FROM kb_documents d JOIN website_connections wc
      ON wc.id=d.source_connection_ref AND wc.tenant_id=d.tenant_id AND wc.space_id=d.space_id
        AND wc.project_id=d.project_id AND wc.owner_user_id=NEW.owner_user_id AND wc.status='active'
    WHERE d.id=NEW.document_id AND d.tenant_id=NEW.tenant_id AND d.space_id=NEW.space_id
      AND d.project_id=NEW.project_id AND d.source_adapter='website' AND d.source_state='current'
      AND d.source_connection_ref=NEW.connection_ref AND d.status='indexed'
  ) OR NOT EXISTS (
    SELECT 1 FROM project_access pa WHERE pa.tenant_id=NEW.tenant_id AND pa.space_id=NEW.space_id
      AND pa.project_id=NEW.project_id AND pa.user_id=NEW.owner_user_id AND pa.role_rank>=40
  )
)
BEGIN SELECT RAISE(ABORT, 'website refresh schedule requires current owner-approved source'); END;
CREATE TRIGGER kb_source_refresh_schedule_update_requires_current_grant
BEFORE UPDATE OF enabled,connection_ref,owner_user_id,document_id,tenant_id,space_id,project_id ON kb_source_refresh_schedules
WHEN NEW.enabled=1 AND (
  NOT EXISTS (
    SELECT 1 FROM kb_documents d JOIN website_connections wc
      ON wc.id=d.source_connection_ref AND wc.tenant_id=d.tenant_id AND wc.space_id=d.space_id
        AND wc.project_id=d.project_id AND wc.owner_user_id=NEW.owner_user_id AND wc.status='active'
    WHERE d.id=NEW.document_id AND d.tenant_id=NEW.tenant_id AND d.space_id=NEW.space_id
      AND d.project_id=NEW.project_id AND d.source_adapter='website' AND d.source_state='current'
      AND d.source_connection_ref=NEW.connection_ref AND d.status='indexed'
  ) OR NOT EXISTS (
    SELECT 1 FROM project_access pa WHERE pa.tenant_id=NEW.tenant_id AND pa.space_id=NEW.space_id
      AND pa.project_id=NEW.project_id AND pa.user_id=NEW.owner_user_id AND pa.role_rank>=40
  )
)
BEGIN SELECT RAISE(ABORT, 'website refresh schedule requires current owner-approved source'); END;
CREATE TRIGGER kb_website_crawl_delete_on_connection_change
AFTER UPDATE OF status,origins_json,knowledge_path_prefixes_json,owner_user_id,project_id ON website_connections
WHEN NEW.status!='active' OR NEW.origins_json!=OLD.origins_json
  OR NEW.knowledge_path_prefixes_json!=OLD.knowledge_path_prefixes_json
  OR NEW.owner_user_id!=OLD.owner_user_id OR NEW.project_id IS NOT OLD.project_id
BEGIN
  DELETE FROM kb_website_crawl_operations WHERE connection_ref=NEW.id AND tenant_id=NEW.tenant_id
    AND space_id=NEW.space_id AND project_id=COALESCE(OLD.project_id,NEW.project_id);
END;
CREATE TRIGGER kb_website_crawl_delete_on_owner_access_removal
AFTER DELETE ON project_access
BEGIN
  DELETE FROM kb_website_crawl_operations WHERE tenant_id=OLD.tenant_id AND space_id=OLD.space_id
    AND project_id=OLD.project_id AND owner_user_id=OLD.user_id;
END;
CREATE TRIGGER kb_website_crawl_delete_on_owner_demotion
AFTER UPDATE OF role_rank ON project_access
WHEN NEW.role_rank<40
BEGIN
  DELETE FROM kb_website_crawl_operations WHERE tenant_id=NEW.tenant_id AND space_id=NEW.space_id
    AND project_id=NEW.project_id AND owner_user_id=NEW.user_id;
END;
CREATE TRIGGER managed_service_offering_quote_expiry_insert
BEFORE INSERT ON managed_service_operation_quotes
WHEN NEW.offering_id IS NOT NULL
  AND (julianday(NEW.expires_at) IS NULL OR julianday(NEW.created_at) IS NULL
    OR (julianday(NEW.expires_at) - julianday(NEW.created_at)) * 86400.0 > 900.5)
BEGIN
  SELECT RAISE(ABORT, 'managed_service_quote_expiry_too_long');
END;
CREATE TRIGGER managed_service_telnyx_binding_insert
AFTER INSERT ON assistant_phone_bindings WHEN NEW.provider='telnyx'
BEGIN
  INSERT INTO managed_service_accounts(
    id,tenant_id,space_id,project_id,provider,service_id,connection_mode,provider_resource_ref,provider_account_ref,
    owner_type,owner_id,provider_payer_type,provider_payer_id,credit_payer_type,credit_payer_id,lifecycle_state,metadata_json,created_at,updated_at,
    access_mode,provisioning_strategy)
  SELECT 'telnyx-'||NEW.id,i.tenant_id,i.space_id,i.project_id,'telnyx','phone-number',
    CASE WHEN NEW.payer='managed' THEN 'naelao_managed' ELSE 'user_connected' END,
    COALESCE(NEW.provider_number_sid,NEW.id),NEW.provider_account_sid,'user',i.owner_user_id,
    CASE WHEN NEW.payer='managed' THEN 'platform' ELSE 'user' END,
    CASE WHEN NEW.payer='managed' THEN 'naelao' ELSE i.owner_user_id END,
    CASE WHEN NEW.payer='managed' THEN 'organization' ELSE NULL END,
    CASE WHEN NEW.payer='managed' THEN i.tenant_id ELSE NULL END,
    CASE NEW.status WHEN 'active' THEN 'active' WHEN 'billing_hold' THEN 'billing_hold'
      WHEN 'released' THEN 'retired' WHEN 'detached' THEN 'retired' WHEN 'failed' THEN 'failed'
      WHEN 'indeterminate' THEN 'unknown' ELSE 'provisioning' END,
    json_object('phone_binding_id',NEW.id,'purpose',NEW.purpose,'payer',NEW.payer),NEW.created_at,NEW.updated_at,
    CASE WHEN NEW.payer='managed' THEN 'managed' ELSE 'byok' END,
    CASE WHEN NEW.payer='managed' THEN 'managed_master' ELSE 'customer_connection' END
  FROM assistant_communication_identities i WHERE i.id=NEW.identity_id
  ON CONFLICT(id) DO UPDATE SET provider_resource_ref=excluded.provider_resource_ref,provider_account_ref=excluded.provider_account_ref,
    connection_mode=excluded.connection_mode,provider_payer_type=excluded.provider_payer_type,provider_payer_id=excluded.provider_payer_id,
    credit_payer_type=excluded.credit_payer_type,credit_payer_id=excluded.credit_payer_id,lifecycle_state=excluded.lifecycle_state,
    metadata_json=excluded.metadata_json,updated_at=excluded.updated_at,
    access_mode=excluded.access_mode,provisioning_strategy=excluded.provisioning_strategy;
END;
CREATE TRIGGER managed_service_telnyx_binding_update
AFTER UPDATE OF provider,payer,provider_account_sid,provider_number_sid,status,updated_at ON assistant_phone_bindings
WHEN NEW.provider='telnyx'
BEGIN
  INSERT INTO managed_service_accounts(
    id,tenant_id,space_id,project_id,provider,service_id,connection_mode,provider_resource_ref,provider_account_ref,
    owner_type,owner_id,provider_payer_type,provider_payer_id,credit_payer_type,credit_payer_id,lifecycle_state,metadata_json,created_at,updated_at,
    access_mode,provisioning_strategy)
  SELECT 'telnyx-'||NEW.id,i.tenant_id,i.space_id,i.project_id,'telnyx','phone-number',
    CASE WHEN NEW.payer='managed' THEN 'naelao_managed' ELSE 'user_connected' END,
    COALESCE(NEW.provider_number_sid,NEW.id),NEW.provider_account_sid,'user',i.owner_user_id,
    CASE WHEN NEW.payer='managed' THEN 'platform' ELSE 'user' END,
    CASE WHEN NEW.payer='managed' THEN 'naelao' ELSE i.owner_user_id END,
    CASE WHEN NEW.payer='managed' THEN 'organization' ELSE NULL END,
    CASE WHEN NEW.payer='managed' THEN i.tenant_id ELSE NULL END,
    CASE NEW.status WHEN 'active' THEN 'active' WHEN 'billing_hold' THEN 'billing_hold'
      WHEN 'released' THEN 'retired' WHEN 'detached' THEN 'retired' WHEN 'failed' THEN 'failed'
      WHEN 'indeterminate' THEN 'unknown' ELSE 'provisioning' END,
    json_object('phone_binding_id',NEW.id,'purpose',NEW.purpose,'payer',NEW.payer),NEW.created_at,NEW.updated_at,
    CASE WHEN NEW.payer='managed' THEN 'managed' ELSE 'byok' END,
    CASE WHEN NEW.payer='managed' THEN 'managed_master' ELSE 'customer_connection' END
  FROM assistant_communication_identities i WHERE i.id=NEW.identity_id
  ON CONFLICT(id) DO UPDATE SET provider_resource_ref=excluded.provider_resource_ref,provider_account_ref=excluded.provider_account_ref,
    connection_mode=excluded.connection_mode,provider_payer_type=excluded.provider_payer_type,provider_payer_id=excluded.provider_payer_id,
    credit_payer_type=excluded.credit_payer_type,credit_payer_id=excluded.credit_payer_id,lifecycle_state=excluded.lifecycle_state,
    metadata_json=excluded.metadata_json,updated_at=excluded.updated_at,
    access_mode=excluded.access_mode,provisioning_strategy=excluded.provisioning_strategy;
END;
CREATE TRIGGER marketplace_listings_fts_ad AFTER DELETE ON marketplace_listings BEGIN
  DELETE FROM marketplace_listings_fts WHERE id = old.id;
END;
CREATE TRIGGER marketplace_listings_fts_ai AFTER INSERT ON marketplace_listings BEGIN
  INSERT INTO marketplace_listings_fts(id, name, description, category) VALUES (new.id, new.name, new.description, new.category);
END;
CREATE TRIGGER marketplace_listings_fts_au AFTER UPDATE OF name, description, category ON marketplace_listings BEGIN
  DELETE FROM marketplace_listings_fts WHERE id = old.id;
  INSERT INTO marketplace_listings_fts(id, name, description, category) VALUES (new.id, new.name, new.description, new.category);
END;
CREATE TRIGGER openrouter_reconciliation_reports_no_delete BEFORE DELETE ON openrouter_reconciliation_reports
BEGIN SELECT RAISE(ABORT,'openrouter_reconciliation_reports_append_only'); END;
CREATE TRIGGER openrouter_reconciliation_reports_no_update BEFORE UPDATE ON openrouter_reconciliation_reports
BEGIN SELECT RAISE(ABORT,'openrouter_reconciliation_reports_append_only'); END;
CREATE TRIGGER platform_provenance_no_delete BEFORE DELETE ON platform_provenance
BEGIN SELECT RAISE(ABORT, 'provenance is append-only'); END;
CREATE TRIGGER platform_provenance_no_update BEFORE UPDATE ON platform_provenance
BEGIN SELECT RAISE(ABORT, 'provenance is append-only'); END;
CREATE TRIGGER product_account_security_generation_journal
AFTER UPDATE OF security_generation ON product_end_users
WHEN NEW.security_generation = OLD.security_generation + 1
BEGIN
  INSERT INTO product_account_security_outbox
    (operation_id, tenant_id, product_space_id, end_user_id, security_generation)
  SELECT lower(hex(randomblob(16))),
         COALESCE((SELECT p.tenant_id FROM products p WHERE p.id = u.product_space_id),
                  (SELECT s.tenant_id FROM spaces s WHERE s.id = u.product_space_id)),
         u.product_space_id, u.end_user_id, u.security_generation
    FROM product_end_users u
   WHERE u.product_space_id = NEW.product_space_id AND u.end_user_id = NEW.end_user_id
     AND COALESCE((SELECT p.tenant_id FROM products p WHERE p.id = u.product_space_id),
                  (SELECT s.tenant_id FROM spaces s WHERE s.id = u.product_space_id)) IS NOT NULL;

  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'product_account_security_outbox_missing') END;
END;
CREATE TRIGGER product_account_suspend_advance_security_generation
AFTER UPDATE OF suspended_at ON product_end_users
WHEN OLD.suspended_at IS NULL AND NEW.suspended_at IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  UPDATE product_end_users
     SET security_generation = security_generation + 1
   WHERE product_space_id = NEW.product_space_id AND end_user_id = NEW.end_user_id;
END;
CREATE TRIGGER product_email_verification_apply_account_state
AFTER UPDATE OF used_at ON email_verification_tokens
WHEN OLD.used_at IS NULL AND NEW.used_at IS NOT NULL
BEGIN
  UPDATE product_end_users
     SET email_verified_at = COALESCE(email_verified_at, datetime('now'))
   WHERE product_space_id = NEW.product_space_id
     AND end_user_id = NEW.end_user_id
     AND deleted_at IS NULL;

  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'product_email_verification_target_missing') END;
END;
CREATE TRIGGER product_password_reset_apply_security_generation
AFTER UPDATE OF used_at ON password_reset_tokens
WHEN OLD.used_at IS NULL AND NEW.used_at IS NOT NULL AND NEW.pending_password_hash IS NOT NULL
BEGIN
  UPDATE product_end_users
     SET password_hash = NEW.pending_password_hash,
         security_generation = security_generation + 1
   WHERE product_space_id = NEW.product_space_id
     AND end_user_id = NEW.end_user_id
     AND deleted_at IS NULL;

  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'product_account_reset_target_missing') END;

  UPDATE password_reset_tokens SET pending_password_hash = NULL WHERE id = NEW.id;
END;
CREATE TRIGGER spaces_hierarchy_depth_insert
BEFORE INSERT ON spaces WHEN NEW.depth NOT IN (0, 1)
BEGIN
  SELECT RAISE(ABORT, 'space hierarchy depth must be 0 or 1');
END;
CREATE TRIGGER spaces_hierarchy_depth_update
BEFORE UPDATE OF depth, parent_space_id ON spaces
WHEN NEW.depth NOT IN (0, 1)
  OR (NEW.depth = 0 AND NEW.parent_space_id IS NOT NULL)
  OR (NEW.depth = 1 AND NEW.parent_space_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'invalid two-tier space hierarchy');
END;
CREATE TRIGGER trg_modal_sandbox_operation_created_event
AFTER INSERT ON modal_sandbox_operations
BEGIN
  INSERT INTO modal_sandbox_operation_events(event_id,operation_id,tenant_id,space_id,project_id,actor_id,region,state,revision,error_code,created_at)
  VALUES('mse_' || lower(hex(randomblob(16))),NEW.operation_id,NEW.tenant_id,NEW.space_id,NEW.project_id,
    NEW.actor_id,NEW.region,NEW.state,NEW.revision,NULL,NEW.created_at);
END;
CREATE TRIGGER trg_space_business_role_review_member_changed
AFTER UPDATE OF role,suspended_at ON space_members
WHEN NEW.role!=OLD.role OR NEW.suspended_at IS NOT OLD.suspended_at
BEGIN
  UPDATE space_business_role_reviews SET status='revoked',revoked_at=datetime('now')
   WHERE space_id=OLD.space_id AND tenant_id=OLD.tenant_id AND end_user_id=OLD.end_user_id AND status='proposal_only';
END;
CREATE TRIGGER trg_space_business_role_review_member_removed
AFTER DELETE ON space_members
BEGIN
  UPDATE space_business_role_reviews SET status='revoked',revoked_at=datetime('now')
   WHERE space_id=OLD.space_id AND tenant_id=OLD.tenant_id AND end_user_id=OLD.end_user_id AND status='proposal_only';
END;
CREATE TRIGGER trg_space_business_role_review_space_deleted
AFTER UPDATE OF status ON spaces
WHEN NEW.status='deleted' AND OLD.status!='deleted'
BEGIN
  UPDATE space_business_role_reviews SET status='revoked',revoked_at=datetime('now')
   WHERE space_id=NEW.id AND tenant_id=NEW.tenant_id AND status='proposal_only';
END;
CREATE TRIGGER trg_space_member_invitation_role_insert
BEFORE INSERT ON space_member_invitations
WHEN NOT (
  (NEW.blueprint_id IS NULL AND NEW.artifact_sha256 IS NULL AND NEW.business_role_id IS NULL)
  OR
  (NEW.blueprint_id IS NOT NULL AND NEW.artifact_sha256 IS NOT NULL AND NEW.business_role_id IS NOT NULL
    AND length(NEW.artifact_sha256)=64)
)
BEGIN
  SELECT RAISE(ABORT,'space_member_invitation_role_binding_invalid');
END;
CREATE TRIGGER trg_space_member_invitation_role_update
BEFORE UPDATE OF blueprint_id,artifact_sha256,business_role_id ON space_member_invitations
WHEN NOT (
  (NEW.blueprint_id IS NULL AND NEW.artifact_sha256 IS NULL AND NEW.business_role_id IS NULL)
  OR
  (NEW.blueprint_id IS NOT NULL AND NEW.artifact_sha256 IS NOT NULL AND NEW.business_role_id IS NOT NULL
    AND length(NEW.artifact_sha256)=64)
)
BEGIN
  SELECT RAISE(ABORT,'space_member_invitation_role_binding_invalid');
END;
CREATE TRIGGER trg_space_member_invitations_space_deleted
AFTER UPDATE OF status ON spaces
WHEN NEW.status='deleted' AND OLD.status!='deleted'
BEGIN
  UPDATE space_member_invitations SET status='revoked',revoked_at=datetime('now')
   WHERE space_id=NEW.id AND tenant_id=NEW.tenant_id AND status='pending';
END;
CREATE TRIGGER usage_quota_daily_after_delete AFTER DELETE ON usage_events
WHEN OLD.event_type IN ('llm_tokens','decision_tokens') AND date(OLD.recorded_at) IS NOT NULL
  AND (OLD.schema_version<2 OR OLD.payer_kind='plan_quota')
BEGIN
  UPDATE usage_quota_daily SET total_quantity=total_quantity-OLD.quantity
    WHERE org_id=OLD.org_id AND event_type=OLD.event_type AND usage_day=date(OLD.recorded_at);
  DELETE FROM usage_quota_daily WHERE org_id=OLD.org_id AND event_type=OLD.event_type
    AND usage_day=date(OLD.recorded_at) AND total_quantity=0;
END;
CREATE TRIGGER usage_quota_daily_after_insert AFTER INSERT ON usage_events
WHEN NEW.event_type IN ('llm_tokens','decision_tokens') AND date(NEW.recorded_at) IS NOT NULL
  AND (NEW.schema_version<2 OR NEW.payer_kind='plan_quota')
BEGIN
  INSERT INTO usage_quota_daily(org_id,event_type,usage_day,total_quantity)
  VALUES(NEW.org_id,NEW.event_type,date(NEW.recorded_at),NEW.quantity)
  ON CONFLICT(org_id,event_type,usage_day) DO UPDATE SET total_quantity=total_quantity+excluded.total_quantity;
END;
CREATE TRIGGER usage_quota_daily_after_update AFTER UPDATE OF org_id,event_type,quantity,recorded_at,schema_version,payer_kind ON usage_events
BEGIN
  UPDATE usage_quota_daily SET total_quantity=total_quantity-OLD.quantity
    WHERE org_id=OLD.org_id AND event_type=OLD.event_type AND usage_day=date(OLD.recorded_at)
      AND OLD.event_type IN ('llm_tokens','decision_tokens') AND date(OLD.recorded_at) IS NOT NULL
      AND (OLD.schema_version<2 OR OLD.payer_kind='plan_quota');
  DELETE FROM usage_quota_daily WHERE org_id=OLD.org_id AND event_type=OLD.event_type
    AND usage_day=date(OLD.recorded_at) AND total_quantity=0;
  INSERT INTO usage_quota_daily(org_id,event_type,usage_day,total_quantity)
    SELECT NEW.org_id,NEW.event_type,date(NEW.recorded_at),NEW.quantity
    WHERE NEW.event_type IN ('llm_tokens','decision_tokens') AND date(NEW.recorded_at) IS NOT NULL
      AND (NEW.schema_version<2 OR NEW.payer_kind='plan_quota')
    ON CONFLICT(org_id,event_type,usage_day) DO UPDATE SET total_quantity=total_quantity+excluded.total_quantity;
END;
CREATE TRIGGER usage_quota_hourly_after_delete AFTER DELETE ON usage_events
WHEN OLD.event_type IN ('llm_tokens','decision_tokens') AND strftime('%Y-%m-%d %H:00:00',OLD.recorded_at) IS NOT NULL
  AND (OLD.schema_version<2 OR OLD.payer_kind='plan_quota')
BEGIN
  UPDATE usage_quota_hourly SET total_quantity=total_quantity-OLD.quantity
    WHERE org_id=OLD.org_id AND event_type=OLD.event_type AND usage_hour=strftime('%Y-%m-%d %H:00:00',OLD.recorded_at);
  DELETE FROM usage_quota_hourly WHERE org_id=OLD.org_id AND event_type=OLD.event_type
    AND usage_hour=strftime('%Y-%m-%d %H:00:00',OLD.recorded_at) AND total_quantity=0;
END;
CREATE TRIGGER usage_quota_hourly_after_insert AFTER INSERT ON usage_events
WHEN NEW.event_type IN ('llm_tokens','decision_tokens') AND strftime('%Y-%m-%d %H:00:00',NEW.recorded_at) IS NOT NULL
  AND (NEW.schema_version<2 OR NEW.payer_kind='plan_quota')
BEGIN
  INSERT INTO usage_quota_hourly(org_id,event_type,usage_hour,total_quantity)
  VALUES(NEW.org_id,NEW.event_type,strftime('%Y-%m-%d %H:00:00',NEW.recorded_at),NEW.quantity)
  ON CONFLICT(org_id,event_type,usage_hour) DO UPDATE SET total_quantity=total_quantity+excluded.total_quantity;
END;
CREATE TRIGGER usage_quota_hourly_after_update AFTER UPDATE OF org_id,event_type,quantity,recorded_at,schema_version,payer_kind ON usage_events
BEGIN
  UPDATE usage_quota_hourly SET total_quantity=total_quantity-OLD.quantity
    WHERE org_id=OLD.org_id AND event_type=OLD.event_type AND usage_hour=strftime('%Y-%m-%d %H:00:00',OLD.recorded_at)
      AND OLD.event_type IN ('llm_tokens','decision_tokens') AND strftime('%Y-%m-%d %H:00:00',OLD.recorded_at) IS NOT NULL
      AND (OLD.schema_version<2 OR OLD.payer_kind='plan_quota');
  DELETE FROM usage_quota_hourly WHERE org_id=OLD.org_id AND event_type=OLD.event_type
    AND usage_hour=strftime('%Y-%m-%d %H:00:00',OLD.recorded_at) AND total_quantity=0;
  INSERT INTO usage_quota_hourly(org_id,event_type,usage_hour,total_quantity)
    SELECT NEW.org_id,NEW.event_type,strftime('%Y-%m-%d %H:00:00',NEW.recorded_at),NEW.quantity
    WHERE NEW.event_type IN ('llm_tokens','decision_tokens') AND strftime('%Y-%m-%d %H:00:00',NEW.recorded_at) IS NOT NULL
      AND (NEW.schema_version<2 OR NEW.payer_kind='plan_quota')
    ON CONFLICT(org_id,event_type,usage_hour) DO UPDATE SET total_quantity=total_quantity+excluded.total_quantity;
END;
