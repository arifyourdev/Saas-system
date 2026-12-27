-- Rules about the schema itself. These fail when a future migration forgets something.
SELECT test.ok(count(*) = 0, 'tenant tables force row-level security ' || COALESCE(string_agg(t.name, ', '), ''))
FROM test.tenant_tables t JOIN pg_class c USING (oid) WHERE NOT (c.relrowsecurity AND c.relforcerowsecurity);

SELECT test.ok(count(*) = 0, 'tenant tables have a tenant_isolation policy with a write check ' || COALESCE(string_agg(t.name, ', '), ''))
FROM test.tenant_tables t WHERE NOT EXISTS (
  SELECT 1 FROM pg_policies p WHERE p.schemaname = t.nspname AND p.tablename = t.relname AND p.policyname = 'tenant_isolation'
    AND p.qual LIKE '%current_org_id%' AND p.with_check LIKE '%current_org_id%');

SELECT test.ok(count(*) = 0, 'tables without org_id are on the reviewed list ' || COALESCE(string_agg(c.oid::regclass::text, ', '), ''))
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('core', 'ai') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND c.oid NOT IN (SELECT oid FROM test.tenant_tables)
  AND c.oid::regclass::text NOT IN ('core.organizations', 'core.database_clusters', 'core.permissions', 'core.role_templates',
    'core.role_template_permissions', 'core.plans', 'core.plan_limits', 'core.webhook_events', 'ai.model_prices');

SELECT test.ok(count(*) = 0, 'policies open to everything belong only to internal roles ' || COALESCE(string_agg(tablename || '.' || policyname, ', '), ''))
FROM pg_policies WHERE qual = 'true' AND roles && ARRAY['app_core', 'app_ai', 'public']::name[];

SELECT test.ok(count(*) = 0, 'references between tenant tables include org_id ' || COALESCE(string_agg(f.conname, ', '), ''))
FROM pg_constraint f JOIN test.tenant_tables a ON a.oid = f.conrelid JOIN test.tenant_tables b ON b.oid = f.confrelid
WHERE f.contype = 'f' AND f.conparentid = 0 AND NOT EXISTS (
  SELECT 1 FROM unnest(f.conkey, f.confkey) k (src, dst)
  JOIN pg_attribute x ON x.attrelid = f.conrelid AND x.attnum = k.src
  JOIN pg_attribute y ON y.attrelid = f.confrelid AND y.attnum = k.dst
  WHERE x.attname = 'org_id' AND y.attname = 'org_id');

-- Members, users and organizations are never deleted one by one, so references to them need no index.
SELECT test.ok(count(*) = 0, 'other foreign keys have a supporting index ' || COALESCE(string_agg(f.conrelid::regclass || '.' || f.conname, ', '), ''))
FROM pg_constraint f JOIN pg_class c ON c.oid = f.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE f.contype = 'f' AND n.nspname IN ('core', 'ai', 'identity') AND NOT c.relispartition
  AND f.confrelid::regclass::text NOT IN ('core.organization_members', 'identity.users', 'core.organizations', 'core.role_templates', 'core.permissions')
  AND NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indrelid = f.conrelid AND i.indnkeyatts > 0
      AND (SELECT array_agg(a.attname ORDER BY a.attname) FROM unnest((i.indkey::int2[])[0:least(cardinality(f.conkey), i.indnkeyatts) - 1]) k JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k)
        <@ (SELECT array_agg(a.attname) FROM unnest(f.conkey) k JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k)
      AND i.indnkeyatts >= (SELECT count(*) FROM unnest(f.conkey) k JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k WHERE a.attgenerated = ''));

SELECT test.ok(count(*) = 0, 'privileged functions fix their search_path and are not public ' || COALESCE(string_agg(p.oid::regprocedure::text, ', '), ''))
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('app', 'core', 'ai', 'identity') AND (
  (p.prosecdef AND NOT COALESCE(p.proconfig::text LIKE '%search_path=pg_catalog%', false))
  OR EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) x WHERE x.grantee = 0 AND x.privilege_type = 'EXECUTE'));

SELECT test.ok(count(*) = 0, 'application roles cannot bypass policies, own tables or touch partitions directly')
FROM (
  SELECT 1 FROM pg_roles WHERE rolname ~ '^(app|saas)_' AND (rolsuper OR rolbypassrls)
  UNION ALL SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname LIKE 'app\_%'
  UNION ALL SELECT 1 FROM pg_class c, unnest(ARRAY['app_core', 'app_ai', 'app_identity', 'app_system']) r
    WHERE c.relispartition AND c.relkind = 'r' AND has_table_privilege(r, c.oid, 'SELECT, INSERT, UPDATE, DELETE')) x;

SELECT test.ok(count(*) = 0, 'every table is documented and has a primary key ' || COALESCE(string_agg(c.oid::regclass::text, ', '), ''))
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('core', 'ai', 'identity') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND (obj_description(c.oid, 'pg_class') IS NULL OR NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary));

SELECT test.ok(count(*) = 12, 'partitions exist for this month and the next three')
FROM (VALUES ('core.task_activity'), ('core.audit_logs'), ('identity.login_events')) p (parent), generate_series(0, 3) i
WHERE to_regclass(parent || to_char(now() AT TIME ZONE 'UTC' + make_interval(months => i), '"_y"YYYY"m"MM')) IS NOT NULL;
