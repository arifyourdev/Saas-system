-- migrate:up

-- Tenant and user context. Set per transaction with set_config(name, value, true), never per session.
CREATE FUNCTION app.current_org_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- Maintains updated_at and the version number used for If-Match checks.
CREATE FUNCTION app.touch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

-- Applies the standard tenant policy. Every table with an org_id goes through this, or states its own
-- policy next to its definition. db/tests/010_catalog.sql fails if one is missed.
CREATE FUNCTION app.protect_tenant_table(p_table regclass, p_role regrole) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s TO %s
       USING (org_id = (SELECT app.current_org_id()))
       WITH CHECK (org_id = (SELECT app.current_org_id()))', p_table, p_role);
  EXECUTE format('CREATE POLICY maintenance ON %s TO saas_maintenance USING (true) WITH CHECK (true)', p_table);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO saas_maintenance', p_table);
END $$;

-- Creates monthly partitions from last month to p_months ahead. Safe to run repeatedly.
CREATE FUNCTION app.ensure_month_partitions(p_months int DEFAULT 3) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET timezone = 'UTC'
AS $$
DECLARE
  parent record; month_start timestamptz; part text; created int := 0;
BEGIN
  FOR parent IN
    SELECT c.oid, n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'p' AND n.nspname IN ('core', 'identity')
  LOOP
    FOR i IN -1..p_months LOOP
      month_start := date_trunc('month', now()) + make_interval(months => i);
      part := parent.relname || to_char(month_start, '"_y"YYYY"m"MM');
      IF to_regclass(format('%I.%I', parent.nspname, part)) IS NULL THEN
        EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES FROM (%L) TO (%L)',
          parent.nspname, part, parent.nspname, parent.relname, month_start, month_start + interval '1 month');
        created := created + 1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN created;
END $$;

-- Retention: removes whole months older than p_keep_months.
CREATE FUNCTION app.drop_old_partitions(p_parent regclass, p_keep_months int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET timezone = 'UTC'
AS $$
DECLARE part record; dropped int := 0;
BEGIN
  IF p_keep_months < 3 THEN RAISE EXCEPTION 'refusing to keep fewer than 3 months'; END IF;
  FOR part IN
    SELECT c.oid::regclass AS name, substring(c.relname FROM '_y(\d{4}m\d{2})$') AS month
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = p_parent
  LOOP
    IF part.month IS NOT NULL
       AND to_date(part.month, 'YYYY"m"MM') < date_trunc('month', now()) - make_interval(months => p_keep_months) THEN
      EXECUTE format('DROP TABLE %s', part.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;

-- Functions are executable by everyone unless revoked. Default to closed.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO app_core, app_identity, app_system, app_ai, saas_maintenance, saas_definer;
GRANT EXECUTE ON FUNCTION app.current_org_id(), app.current_user_id()
  TO app_core, app_identity, app_system, app_ai, saas_maintenance, saas_definer;
GRANT EXECUTE ON FUNCTION app.ensure_month_partitions(int), app.drop_old_partitions(regclass, int) TO app_system;

GRANT USAGE ON SCHEMA identity TO app_identity, app_core, saas_maintenance;
GRANT USAGE ON SCHEMA core TO app_core, app_identity, app_system, saas_maintenance, saas_definer;
GRANT USAGE ON SCHEMA ai TO app_ai, saas_maintenance, saas_definer;
-- Needed to transfer ownership of reviewed functions to these roles.
GRANT CREATE ON SCHEMA app TO saas_maintenance, saas_definer;

-- migrate:down
REVOKE ALL ON SCHEMA app, identity, core, ai
  FROM app_core, app_identity, app_system, app_ai, saas_maintenance, saas_definer;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
DROP FUNCTION app.drop_old_partitions, app.ensure_month_partitions, app.protect_tenant_table,
  app.touch, app.current_user_id, app.current_org_id;
