-- Read-only, single synthetic staging Space. Mirrors Billing's workflow-reservation sums.
WITH qa AS (
  SELECT s.id, s.tenant_id,
    COALESCE(NULLIF(o.plan_tier,''), (SELECT plan_tier FROM subscriptions WHERE org_id=s.tenant_id LIMIT 1), 'free') AS plan_tier
  FROM spaces s LEFT JOIN orgs o ON o.id=s.tenant_id
  WHERE s.id='afdb4a74-7af9-440f-80b5-a84bcba16752' AND s.status='active'
), meter AS (
  SELECT plan_tier,
    CASE plan_tier WHEN 'free' THEN 5000 WHEN 'growth' THEN 100000 WHEN 'business' THEN 1000000 WHEN 'enterprise' THEN 10000000 ELSE 0 END AS plan_limit,
    (SELECT COALESCE(SUM(quantity),0) FROM usage_events WHERE org_id=qa.tenant_id AND event_type='infra_credits'
      AND recorded_at>=datetime('now','start of month') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown'))) AS settled,
    (SELECT COALESCE(SUM(credits),0) FROM workflow_budget_reservations WHERE org_id=qa.tenant_id AND status='held' AND julianday(expires_at)>julianday('now')) AS workflow_holds,
    (SELECT COALESCE(SUM(credits),0) FROM managed_service_credit_reservations WHERE org_id=qa.tenant_id
      AND (status='uncertain' OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))) AS service_holds
  FROM qa
)
SELECT datetime('now') AS checked_utc, plan_tier, plan_limit, settled, workflow_holds, service_holds,
  MAX(0, plan_limit - settled - workflow_holds - service_holds) AS infra_headroom_credits
FROM meter;
