-- Daily aggregates bound admission reads while exact rolling-week boundary rows remain queryable.
CREATE TABLE usage_quota_daily (
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('llm_tokens','decision_tokens')),
  usage_day TEXT NOT NULL CHECK(length(usage_day)=10),
  total_quantity INTEGER NOT NULL CHECK(total_quantity>=0),
  PRIMARY KEY(org_id,event_type,usage_day)
);

INSERT INTO usage_quota_daily(org_id,event_type,usage_day,total_quantity)
SELECT org_id,event_type,date(recorded_at),SUM(quantity)
FROM usage_events
WHERE event_type IN ('llm_tokens','decision_tokens') AND date(recorded_at) IS NOT NULL
  AND (schema_version<2 OR payer_kind='plan_quota')
GROUP BY org_id,event_type,date(recorded_at);

CREATE TRIGGER usage_quota_daily_after_insert AFTER INSERT ON usage_events
WHEN NEW.event_type IN ('llm_tokens','decision_tokens') AND date(NEW.recorded_at) IS NOT NULL
  AND (NEW.schema_version<2 OR NEW.payer_kind='plan_quota')
BEGIN
  INSERT INTO usage_quota_daily(org_id,event_type,usage_day,total_quantity)
  VALUES(NEW.org_id,NEW.event_type,date(NEW.recorded_at),NEW.quantity)
  ON CONFLICT(org_id,event_type,usage_day) DO UPDATE SET total_quantity=total_quantity+excluded.total_quantity;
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

-- The rolling seven-day window uses exact hourly buckets plus raw events within its partial boundary hour.
CREATE TABLE usage_quota_hourly (
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('llm_tokens','decision_tokens')),
  usage_hour TEXT NOT NULL CHECK(length(usage_hour)=19),
  total_quantity INTEGER NOT NULL CHECK(total_quantity>=0),
  PRIMARY KEY(org_id,event_type,usage_hour)
);
INSERT INTO usage_quota_hourly(org_id,event_type,usage_hour,total_quantity)
SELECT org_id,event_type,strftime('%Y-%m-%d %H:00:00',recorded_at),SUM(quantity)
FROM usage_events
WHERE event_type IN ('llm_tokens','decision_tokens') AND strftime('%Y-%m-%d %H:00:00',recorded_at) IS NOT NULL
  AND (schema_version<2 OR payer_kind='plan_quota')
GROUP BY org_id,event_type,strftime('%Y-%m-%d %H:00:00',recorded_at);

CREATE TRIGGER usage_quota_hourly_after_insert AFTER INSERT ON usage_events
WHEN NEW.event_type IN ('llm_tokens','decision_tokens') AND strftime('%Y-%m-%d %H:00:00',NEW.recorded_at) IS NOT NULL
  AND (NEW.schema_version<2 OR NEW.payer_kind='plan_quota')
BEGIN
  INSERT INTO usage_quota_hourly(org_id,event_type,usage_hour,total_quantity)
  VALUES(NEW.org_id,NEW.event_type,strftime('%Y-%m-%d %H:00:00',NEW.recorded_at),NEW.quantity)
  ON CONFLICT(org_id,event_type,usage_hour) DO UPDATE SET total_quantity=total_quantity+excluded.total_quantity;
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
