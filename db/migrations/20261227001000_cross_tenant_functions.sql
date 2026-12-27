-- migrate:up
-- Every function here looks past row-level security on purpose. Keep them few and small, and review changes
-- as security changes. Each either applies the tenant filter itself or returns only identifiers.

CREATE POLICY definer_read ON core.tasks FOR SELECT TO saas_definer USING (true);
CREATE POLICY definer_read ON core.invitations FOR SELECT TO saas_definer USING (true);
CREATE POLICY definer_read ON core.billing_customers FOR SELECT TO saas_definer USING (true);
CREATE POLICY definer_claim ON ai.runs TO saas_definer USING (true) WITH CHECK (true);
GRANT SELECT ON core.tasks, core.invitations, core.billing_customers TO saas_definer;
GRANT SELECT, UPDATE ON ai.runs TO saas_definer;

-- Full-text search. PostgreSQL does not use the text index under row-level security (spike 001), so this
-- applies the tenant and project filters itself. Callers read the rows by ID under normal policies.
CREATE FUNCTION app.search_task_ids(p_query text, p_project_ids uuid[], p_limit int DEFAULT 50)
RETURNS TABLE (task_id uuid, score real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT t.id, ts_rank(t.search, q) AS score
  FROM core.tasks t, websearch_to_tsquery('english', p_query) q
  WHERE t.org_id = (SELECT app.current_org_id())
    AND t.search @@ q
    AND t.project_id = ANY (p_project_ids)
    AND t.deleted_at IS NULL
  ORDER BY score DESC, t.id DESC
  LIMIT least(p_limit, 200)
$$;

-- An invited person has a token but no tenant yet.
CREATE FUNCTION app.find_invitation(p_token_hash bytea)
RETURNS TABLE (org_id uuid, invitation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT i.org_id, i.id FROM core.invitations i
  WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;

-- A payment webhook names the provider's customer, not our tenant.
CREATE FUNCTION app.find_org_by_billing_customer(p_provider text, p_customer_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT b.org_id FROM core.billing_customers b
  WHERE b.provider = p_provider AND b.provider_customer_id = p_customer_id
$$;

-- Takes queued runs, and runs whose worker disappeared, for one AI worker. Returns identifiers only: the
-- worker then opens a normal tenant transaction for each. p_max_per_org stops one tenant using every worker.
CREATE FUNCTION app.claim_ai_runs(p_worker text, p_limit int, p_lease interval, p_max_per_org int)
RETURNS TABLE (org_id uuid, run_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH busy AS (
    SELECT r.org_id, count(*) AS n FROM ai.runs r
    WHERE r.status = 'running' AND r.lease_expires_at >= now() GROUP BY r.org_id
  ), ranked AS (
    SELECT r.org_id, r.id, r.created_at,
      row_number() OVER (PARTITION BY r.org_id ORDER BY r.created_at, r.id) + COALESCE(b.n, 0) AS slot
    FROM ai.runs r LEFT JOIN busy b ON b.org_id = r.org_id
    WHERE r.status = 'queued' OR (r.status = 'running' AND r.lease_expires_at < now())
  ), picked AS (
    SELECT r.org_id, r.id FROM ai.runs r JOIN ranked k ON k.org_id = r.org_id AND k.id = r.id
    WHERE k.slot <= p_max_per_org
      AND (r.status = 'queued' OR (r.status = 'running' AND r.lease_expires_at < now()))
    ORDER BY k.created_at, r.id
    LIMIT p_limit
    FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE ai.runs r SET status = 'running', lease_owner = p_worker, lease_expires_at = now() + p_lease,
    attempts = r.attempts + 1, started_at = COALESCE(r.started_at, now())
  FROM picked p WHERE r.org_id = p.org_id AND r.id = p.id
  RETURNING r.org_id, r.id
$$;

ALTER FUNCTION app.search_task_ids(text, uuid[], int) OWNER TO saas_definer;
ALTER FUNCTION app.find_invitation(bytea) OWNER TO saas_definer;
ALTER FUNCTION app.find_org_by_billing_customer(text, text) OWNER TO saas_definer;
ALTER FUNCTION app.claim_ai_runs(text, int, interval, int) OWNER TO saas_definer;

-- Copies the built-in roles into the organization being created and returns the Owner role.
CREATE FUNCTION app.provision_organization_roles() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE v_org uuid := app.current_org_id(); v_owner uuid;
BEGIN
  IF v_org IS NULL THEN RAISE EXCEPTION 'no organization in context' USING ERRCODE = '42501'; END IF;
  INSERT INTO core.roles (org_id, system_key, scope, name, description)
    SELECT v_org, t.key, t.scope, t.name, t.description FROM core.role_templates t;
  INSERT INTO core.role_permissions (org_id, role_id, permission_key)
    SELECT v_org, r.id, p.permission_key FROM core.roles r
    JOIN core.role_template_permissions p ON p.role_key = r.system_key WHERE r.org_id = v_org;
  SELECT r.id INTO v_owner FROM core.roles r WHERE r.org_id = v_org AND r.system_key = 'owner';
  RETURN v_owner;
END $$;

-- Hard-deletes rows that were soft-deleted more than 30 days ago. Run repeatedly until it returns 0.
-- Attachments go only after their S3 object is confirmed deleted, and block their task until then.
CREATE FUNCTION app.purge_soft_deleted(p_batch int DEFAULT 1000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE cutoff timestamptz := now() - interval '30 days'; n int; total int := 0;
BEGIN
  DELETE FROM core.attachments a WHERE (a.org_id, a.id) IN (
    SELECT x.org_id, x.id FROM core.attachments x
    WHERE x.deleted_at < cutoff AND x.object_purged_at IS NOT NULL LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.comments c WHERE (c.org_id, c.id) IN (
    SELECT x.org_id, x.id FROM core.comments x WHERE x.deleted_at < cutoff LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.tasks t WHERE (t.org_id, t.id) IN (
    SELECT x.org_id, x.id FROM core.tasks x WHERE x.deleted_at < cutoff
      AND NOT EXISTS (SELECT 1 FROM core.attachments a WHERE a.org_id = x.org_id AND a.task_id = x.id)
      AND NOT EXISTS (SELECT 1 FROM core.tasks s
                      WHERE s.org_id = x.org_id AND s.project_id = x.project_id AND s.parent_id = x.id)
    LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.projects p WHERE (p.org_id, p.id) IN (
    SELECT x.org_id, x.id FROM core.projects x WHERE x.deleted_at < cutoff
      AND NOT EXISTS (SELECT 1 FROM core.tasks t WHERE t.org_id = x.org_id AND t.project_id = x.id)
    LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM ai.conversations c WHERE (c.org_id, c.id) IN (
    SELECT x.org_id, x.id FROM ai.conversations x WHERE x.deleted_at < cutoff LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  RETURN total;
END $$;

-- Removes an organization and everything it owns, 30 days after it was closed. The caller must delete the
-- organization's S3 prefix first.
CREATE FUNCTION app.purge_organization(p_org uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE t text;
BEGIN
  PERFORM 1 FROM core.organizations o WHERE o.id = p_org AND o.deleted_at < now() - interval '30 days' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization is not due for purging' USING ERRCODE = '55000';
  END IF;
  -- Children before parents. A new table that is missing here makes the final DELETE fail, not leak.
  FOREACH t IN ARRAY ARRAY[
    'ai.chunks', 'ai.preferences', 'ai.conversations',
    'core.ai_proposals', 'core.saved_reports', 'core.daily_member_stats', 'core.daily_project_stats',
    'core.payments', 'core.invoices', 'core.subscriptions', 'core.billing_customers', 'core.usage_counters',
    'core.limit_overrides', 'core.security_alerts', 'core.audit_logs', 'core.idempotency_keys',
    'core.processed_events', 'core.outbox_events', 'core.notification_preferences', 'core.notifications',
    'core.task_activity', 'core.attachments', 'core.comments', 'core.tasks', 'core.projects', 'core.labels',
    'core.teams', 'core.invitations', 'core.support_access_grants', 'core.organization_members', 'core.roles']
  LOOP
    EXECUTE format('DELETE FROM %s WHERE org_id = $1', t) USING p_org;
  END LOOP;
  DELETE FROM core.organizations o WHERE o.id = p_org;
END $$;

ALTER FUNCTION app.provision_organization_roles() OWNER TO saas_maintenance;
ALTER FUNCTION app.purge_soft_deleted(int) OWNER TO saas_maintenance;
ALTER FUNCTION app.purge_organization(uuid) OWNER TO saas_maintenance;

-- Function owners changed above, so grants are made as the new owner.
SET LOCAL ROLE saas_definer;
REVOKE ALL ON FUNCTION app.search_task_ids(text, uuid[], int), app.find_invitation(bytea),
  app.find_org_by_billing_customer(text, text), app.claim_ai_runs(text, int, interval, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_task_ids(text, uuid[], int), app.find_invitation(bytea) TO app_core;
GRANT EXECUTE ON FUNCTION app.find_org_by_billing_customer(text, text) TO app_system;
GRANT EXECUTE ON FUNCTION app.claim_ai_runs(text, int, interval, int) TO app_ai;
SET LOCAL ROLE saas_maintenance;
REVOKE ALL ON FUNCTION app.provision_organization_roles(), app.purge_soft_deleted(int),
  app.purge_organization(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.provision_organization_roles() TO app_core;
GRANT EXECUTE ON FUNCTION app.purge_soft_deleted(int), app.purge_organization(uuid) TO app_system;
RESET ROLE;

SELECT app.ensure_month_partitions(3);

-- migrate:down
DROP FUNCTION app.purge_organization, app.purge_soft_deleted, app.provision_organization_roles,
  app.claim_ai_runs, app.find_org_by_billing_customer, app.find_invitation, app.search_task_ids;
DROP POLICY definer_claim ON ai.runs;
DROP POLICY definer_read ON core.billing_customers;
DROP POLICY definer_read ON core.invitations;
DROP POLICY definer_read ON core.tasks;
