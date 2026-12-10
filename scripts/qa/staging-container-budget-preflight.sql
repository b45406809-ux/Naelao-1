-- Read-only, single synthetic staging Space. Mirrors Billing's workflow-reservation sums.
WITH qa AS (
  SELECT s.id, s.tenant_id,
    COALESCE(NULLIF(o.plan_tier,''), (SELECT plan_tier FROM subscriptions WHERE org_id=s.tenant_id LIMIT 1), 'free') AS plan_tier
  FROM spaces s LEFT JOIN orgs o ON o.id=s.tenant_id
  WHERE s.id='afdb4a74-7af9-440f-80b5-a84bcba16752' AND s.status='active'
), meter AS (
  SELECT id, tenant_id, plan_tier,
    CASE plan_tier WHEN 'free' THEN 5000 WHEN 'growth' THEN 100000 WHEN 'business' THEN 1000000 WHEN 'enterprise' THEN 10000000 ELSE 0 END AS plan_limit,
    (SELECT COALESCE(SUM(quantity),0) FROM usage_events WHERE org_id=qa.tenant_id AND event_type='infra_credits'
      AND recorded_at>=datetime('now','start of month') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown'))) AS settled,
    (SELECT COALESCE(SUM(credits),0) FROM workflow_budget_reservations WHERE org_id=qa.tenant_id AND status='held' AND julianday(expires_at)>julianday('now')) AS workflow_holds,
    (SELECT COALESCE(SUM(credits),0) FROM managed_service_credit_reservations WHERE org_id=qa.tenant_id
      AND (status='uncertain' OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))) AS service_holds
  FROM qa
), scoped AS (
  SELECT r.status, r.updated_at, r.workflow_id, r.credits, r.expires_at
  FROM workflow_budget_reservations r JOIN meter m ON r.org_id=m.tenant_id AND r.space_id=m.id
  WHERE r.project_id='5155f53a-3fbd-4e05-96ae-97ab233a5c9a'
    AND r.budget_key='container:afdb4a74-7af9-440f-80b5-a84bcba16752:5155f53a-3fbd-4e05-96ae-97ab233a5c9a'
    AND r.installation_id IS NULL AND r.runtime_tier=5
)
SELECT datetime('now') AS checked_utc, plan_tier, plan_limit, settled, workflow_holds, service_holds,
  MAX(0, plan_limit - settled - workflow_holds - service_holds) AS infra_headroom_credits,
  COALESCE((SELECT state FROM project_main_runtime_registry r WHERE r.space_id=meter.id AND r.tenant_id=meter.tenant_id AND r.project_id='5155f53a-3fbd-4e05-96ae-97ab233a5c9a'), 'unregistered') AS runtime_state,
  COALESCE((SELECT allocation_generation FROM project_main_runtime_registry r WHERE r.space_id=meter.id AND r.tenant_id=meter.tenant_id AND r.project_id='5155f53a-3fbd-4e05-96ae-97ab233a5c9a'), 0) AS allocation_generation,
  COALESCE((SELECT profile FROM project_main_runtime_profiles p WHERE p.space_id=meter.id AND p.tenant_id=meter.tenant_id AND p.project_id='5155f53a-3fbd-4e05-96ae-97ab233a5c9a'), 'standard-1') AS project_profile,
  (SELECT COUNT(*) FROM scoped WHERE status='held' AND julianday(expires_at)>julianday('now')) AS project_held,
  (SELECT COUNT(*) FROM scoped WHERE status='settled') AS project_settled_count,
  (SELECT status FROM scoped ORDER BY updated_at DESC LIMIT 1) AS latest_reservation_status,
  (SELECT updated_at FROM scoped ORDER BY updated_at DESC LIMIT 1) AS latest_reservation_updated,
  (SELECT COALESCE(SUM(quantity),0) FROM usage_events u WHERE u.org_id=meter.tenant_id AND u.space_id=meter.id AND u.project_id='5155f53a-3fbd-4e05-96ae-97ab233a5c9a' AND u.event_type='infra_credits'
    AND u.run_id=(SELECT workflow_id FROM scoped ORDER BY updated_at DESC LIMIT 1)) AS latest_charge_credits
FROM meter;
