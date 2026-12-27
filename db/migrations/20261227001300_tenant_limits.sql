-- migrate:up

-- How long the audit log is kept is part of a plan, like any other limit.
ALTER TABLE core.plan_limits DROP CONSTRAINT plan_limits_metric_check;
ALTER TABLE core.plan_limits ADD CONSTRAINT plan_limits_metric_check CHECK (metric IN (
  'seats', 'projects', 'storage_bytes', 'api_requests_per_minute', 'ai_credits_per_month', 'audit_retention_days'));
-- A misspelled override would otherwise be ignored without a word.
ALTER TABLE core.limit_overrides ADD CONSTRAINT limit_overrides_metric_check CHECK (metric IN (
  'seats', 'projects', 'storage_bytes', 'api_requests_per_minute', 'ai_credits_per_month', 'audit_retention_days'));
INSERT INTO core.plan_limits (plan_key, metric, max_value) VALUES
  ('free', 'audit_retention_days', 30), ('pro', 'audit_retention_days', 365), ('enterprise', 'audit_retention_days', 1095);

-- The one definition of what an organization may use. It runs with the caller's rights, so a tenant sees only
-- its own. Without a paid-up subscription the Free limits apply. A null max_value means unlimited.
CREATE FUNCTION app.effective_limits(p_org uuid) RETURNS TABLE (plan_key text, metric text, max_value bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT l.plan_key, l.metric, CASE WHEN o.org_id IS NULL THEN l.max_value ELSE o.max_value END
  FROM core.plan_limits l
  LEFT JOIN core.limit_overrides o
    ON o.org_id = p_org AND o.metric = l.metric AND (o.expires_at IS NULL OR o.expires_at > now())
  WHERE l.plan_key = COALESCE((
    SELECT s.plan_key FROM core.subscriptions s
    WHERE s.org_id = p_org AND s.status IN ('trialing', 'active', 'past_due')), 'free')
$$;
GRANT EXECUTE ON FUNCTION app.effective_limits(uuid) TO app_core, saas_maintenance;
GRANT SELECT ON core.plan_limits TO saas_maintenance;

-- Set in the transaction that makes the change, so a retry knows whether the first attempt went through even
-- if the process died before saving its response.
ALTER TABLE core.idempotency_keys ADD COLUMN applied_at timestamptz;
COMMENT ON COLUMN core.idempotency_keys.applied_at IS
  'When the change was committed. Set without a response, it means the change went through but its answer was lost.';

-- Deletes audit entries older than each organization's plan allows. Run repeatedly until it returns 0.
-- For 7 days after a subscription changes nothing is deleted, so a lapsed payment or a mistaken downgrade
-- can be put right before history is lost.
CREATE FUNCTION app.delete_expired_audit_logs(p_batch int DEFAULT 5000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE org record; n int; total int := 0;
BEGIN
  FOR org IN
    SELECT o.id, l.max_value AS days FROM core.organizations o
    CROSS JOIN LATERAL app.effective_limits(o.id) l
    WHERE l.metric = 'audit_retention_days' AND l.max_value IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM core.subscriptions s
                      WHERE s.org_id = o.id AND s.updated_at > now() - interval '7 days')
  LOOP
    DELETE FROM core.audit_logs a WHERE (a.org_id, a.id, a.occurred_at) IN (
      SELECT x.org_id, x.id, x.occurred_at FROM core.audit_logs x
      WHERE x.org_id = org.id AND x.occurred_at < now() - make_interval(days => org.days::int)
      LIMIT p_batch - total);
    GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
    EXIT WHEN total >= p_batch;
  END LOOP;
  RETURN total;
END $$;
ALTER FUNCTION app.delete_expired_audit_logs(int) OWNER TO saas_maintenance;

-- Months that hold no rows any more. Dropping a partition is instant, unlike keeping hundreds of empty ones.
CREATE FUNCTION app.drop_empty_audit_partitions() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET timezone = 'UTC' SET lock_timeout = '5s'
AS $$
DECLARE part record; used boolean; dropped int := 0;
BEGIN
  FOR part IN
    SELECT c.oid::regclass AS name, substring(c.relname FROM '_y(\d{4}m\d{2})$') AS month
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'core.audit_logs'::regclass
  LOOP
    CONTINUE WHEN part.month IS NULL
      OR to_date(part.month, 'YYYY"m"MM') >= date_trunc('month', now()) - interval '1 month';
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', part.name) INTO used;
    IF NOT used THEN
      EXECUTE format('DROP TABLE %s', part.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;
GRANT EXECUTE ON FUNCTION app.drop_empty_audit_partitions() TO app_system;

-- Sign-in history belongs to people, not to organizations, so it has one period: twelve months.
CREATE FUNCTION app.drop_old_login_events() RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT app.drop_old_partitions('identity.login_events'::regclass, 12) $$;
GRANT EXECUTE ON FUNCTION app.drop_old_login_events() TO app_system;
-- The general version could remove any month of any log, which no job needs.
REVOKE EXECUTE ON FUNCTION app.drop_old_partitions(regclass, int) FROM app_system;

SET LOCAL ROLE saas_maintenance;
REVOKE ALL ON FUNCTION app.delete_expired_audit_logs(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_expired_audit_logs(int) TO app_system;
RESET ROLE;

-- migrate:down
GRANT EXECUTE ON FUNCTION app.drop_old_partitions(regclass, int) TO app_system;
DROP FUNCTION app.drop_old_login_events, app.drop_empty_audit_partitions, app.delete_expired_audit_logs, app.effective_limits;
ALTER TABLE core.idempotency_keys DROP COLUMN applied_at;
REVOKE SELECT ON core.plan_limits FROM saas_maintenance;
DELETE FROM core.plan_limits WHERE metric = 'audit_retention_days';
ALTER TABLE core.limit_overrides DROP CONSTRAINT limit_overrides_metric_check;
ALTER TABLE core.plan_limits DROP CONSTRAINT plan_limits_metric_check;
ALTER TABLE core.plan_limits ADD CONSTRAINT plan_limits_metric_check CHECK (metric IN (
  'seats', 'projects', 'storage_bytes', 'api_requests_per_minute', 'ai_credits_per_month'));
