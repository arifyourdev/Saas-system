-- Small assertion helpers. They run with the caller's rights, so policies and grants still apply.
CREATE SCHEMA test;
CREATE FUNCTION test.ok(cond boolean, name text) RETURNS text LANGUAGE sql
AS $$ SELECT CASE WHEN cond THEN 'ok - ' ELSE 'not ok - ' END || name $$;

-- Passes when the statement fails with the expected SQLSTATE and, optionally, constraint name.
CREATE FUNCTION test.throws(stmt text, state text, name text, want_constraint text DEFAULT NULL) RETURNS text LANGUAGE plpgsql
AS $$
DECLARE got text; msg text; con text;
BEGIN
  BEGIN
    EXECUTE stmt;
    RETURN 'not ok - ' || name || ' (no error)';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS got = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, con = CONSTRAINT_NAME;
  END;
  IF got = state AND (want_constraint IS NULL OR con = want_constraint) THEN RETURN 'ok - ' || name; END IF;
  RETURN format('not ok - %s (got %s %s: %s)', name, got, con, msg);
END $$;

CREATE FUNCTION test.lives(stmt text, name text) RETURNS text LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE stmt; RETURN 'ok - ' || name;
EXCEPTION WHEN OTHERS THEN RETURN format('not ok - %s (%s: %s)', name, SQLSTATE, SQLERRM);
END $$;

-- Fixed, readable IDs: test.id('a', 'project') is the same everywhere.
CREATE FUNCTION test.id(org text, what text) RETURNS uuid LANGUAGE sql IMMUTABLE
AS $$ SELECT md5('test:' || org || ':' || what)::uuid $$;

CREATE FUNCTION test.act_as(org text, person text DEFAULT 'owner') RETURNS void LANGUAGE sql
AS $$ SELECT set_config('app.org_id', COALESCE(test.id(org, 'org')::text, ''), true),
             set_config('app.user_id', COALESCE(test.id(org, person)::text, ''), true) $$;

-- Every table that belongs to tenants, with the role that uses it. The tests loop over this.
CREATE VIEW test.tenant_tables AS
SELECT c.oid, c.oid::regclass::text AS name, n.nspname, c.relname,
  CASE n.nspname WHEN 'ai' THEN 'app_ai' ELSE 'app_core' END AS app_role
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('core', 'ai') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped);

GRANT USAGE ON SCHEMA test TO PUBLIC;
GRANT SELECT ON test.tenant_tables TO PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA test TO PUBLIC;
