-- Writes the table reference and ER diagrams in Markdown, from the live schema.
-- In Git Bash (PowerShell 5 would save the file as UTF-16):
-- docker compose -f infra/compose/compose.yaml exec -T postgres psql -U postgres -d saas -q -f /db/tools/describe.sql > docs/database/tables.md
\pset format unaligned
\pset tuples_only on
\pset recordsep '\n'
SET search_path = pg_catalog;
CREATE TEMP TABLE area (n int, title text, tables text[]);
INSERT INTO area VALUES
  (1, 'Identity', ARRAY['identity.users','identity.password_credentials','identity.external_identities','identity.mfa_factors','identity.recovery_codes','identity.devices','identity.sessions','identity.refresh_tokens','identity.one_time_tokens','identity.login_events','identity.platform_admins']),
  (2, 'Organizations and access', ARRAY['core.organizations','core.organization_members','core.roles','core.role_permissions','core.permissions','core.role_templates','core.role_template_permissions','core.teams','core.team_members','core.invitations','core.support_access_grants','core.database_clusters']),
  (3, 'Projects and tasks', ARRAY['core.projects','core.project_counters','core.project_members','core.project_teams','core.milestones','core.workflow_statuses','core.tasks','core.task_dependencies','core.labels','core.task_labels','core.task_watchers']),
  (4, 'Collaboration', ARRAY['core.comments','core.comment_mentions','core.attachments','core.task_activity','core.notifications','core.notification_preferences']),
  (5, 'Events, audit and security', ARRAY['core.outbox_events','core.processed_events','core.idempotency_keys','core.audit_logs','core.security_alerts']),
  (6, 'Billing', ARRAY['core.plans','core.plan_limits','core.limit_overrides','core.billing_customers','core.subscriptions','core.invoices','core.payments','core.usage_counters','core.usage_warnings','core.webhook_events']),
  (7, 'Analytics', ARRAY['core.daily_project_stats','core.daily_member_stats','core.saved_reports']),
  (8, 'AI', ARRAY['ai.conversations','ai.runs','ai.messages','ai.run_steps','ai.preferences','ai.chunks','ai.model_prices','core.ai_requests','core.ai_proposals','core.ai_indexing']);

-- Stops here if a table is missing from the list above.
DO $$ DECLARE missing text; BEGIN
  SELECT string_agg(c.oid::regclass::text, ', ') INTO missing FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('core','ai','identity') AND c.relkind IN ('r','p') AND NOT c.relispartition
    AND c.oid::regclass::text NOT IN (SELECT unnest(tables) FROM area);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'add to describe.sql: %', missing; END IF;
END $$;

CREATE TEMP VIEW col AS
SELECT a.attrelid AS rel, a.attnum, a.attname AS name,
  replace(replace(replace(format_type(a.atttypid, a.atttypmod), 'timestamp with time zone', 'timestamptz'), 'extensions.', ''), 'character varying', 'varchar') AS type,
  a.attnotnull AS required, a.attgenerated <> '' AS generated,
  CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS dflt,
  EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)) AS pk,
  EXISTS (SELECT 1 FROM pg_constraint f WHERE f.conrelid = a.attrelid AND f.contype = 'f' AND f.conparentid = 0 AND a.attnum = ANY (f.conkey)) AS fk,
  col_description(a.attrelid, a.attnum) AS note
FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attnum > 0 AND NOT a.attisdropped;

CREATE FUNCTION pg_temp.table_doc(t regclass) RETURNS text LANGUAGE sql AS $$
SELECT concat_ws(E'\n',
  '### ' || t, '', obj_description(t, 'pg_class'), '',
  '| Column | Type | Key | Required | Default |', '|---|---|---|---|---|',
  (SELECT string_agg(format('| %s | %s | %s | %s | %s |', name, type, concat_ws(', ', CASE WHEN pk THEN 'PK' END, CASE WHEN fk THEN 'FK' END),
     CASE WHEN required THEN 'yes' ELSE '' END, CASE WHEN generated THEN 'generated' WHEN dflt IS NOT NULL THEN '`' || dflt || '`' ELSE '' END), E'\n' ORDER BY attnum) FROM col WHERE rel = t),
  '',
  (SELECT 'Notes: ' || string_agg('`' || name || '`: ' || note, ' ' ORDER BY attnum) || E'\n' FROM col WHERE rel = t AND note IS NOT NULL),
  (SELECT E'Foreign keys:\n\n' || string_agg('- `' || replace(replace(pg_get_constraintdef(oid), 'FOREIGN KEY ', ''), ' DEFERRABLE', ', deferrable') || '`', E'\n' ORDER BY conname) || E'\n'
     FROM pg_constraint WHERE conrelid = t AND contype = 'f' AND conparentid = 0),
  (SELECT E'Unique constraints and indexes:\n\n' || string_agg('- ' || CASE WHEN i.indisprimary THEN 'primary key ' WHEN i.indisunique THEN 'unique ' ELSE '' END
       || '`' || substring(pg_get_indexdef(i.indexrelid) FROM 'USING (.*)$') || '`', E'\n' ORDER BY i.indisprimary DESC, i.indisunique DESC, c.relname) || E'\n'
     FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = t),
  (SELECT E'Checks:\n\n' || string_agg('- `' || pg_get_constraintdef(oid) || '`', E'\n' ORDER BY conname) || E'\n'
     FROM pg_constraint WHERE conrelid = t AND contype = 'c'),
  'Removal: ' || CASE
     WHEN (SELECT partstrat FROM pg_partitioned_table WHERE partrelid = t) = 'r' THEN 'append-only; whole months are dropped after the retention period.'
     WHEN t = 'identity.users'::regclass THEN 'never removed; erasure clears personal data and sets `status` to `erased`.'
     WHEN EXISTS (SELECT 1 FROM col WHERE rel = t AND name = 'deleted_at') THEN 'soft delete with `deleted_at`, then purged after 30 days.'
     WHEN t = 'core.organization_members'::regclass THEN 'never removed on its own; `status` becomes `removed`.'
     ELSE 'hard delete.' END, '') $$;

SELECT E'# Table reference\n\nGenerated from the database by [describe.sql](../../db/tools/describe.sql). Do not edit by hand.\n\nEvery table with an `org_id` has forced row-level security. Diagrams show key columns only. References to\n`organizations`, `organization_members` and `users` are left out of the diagrams where they would add a line\nto almost every table; the table details list them all.\n';
SELECT concat_ws(E'\n', '## ' || a.n || '. ' || a.title, '', '```mermaid', 'erDiagram',
  (SELECT string_agg(DISTINCT format('  %s %s--%s %s : %s', split_part(f.confrelid::regclass::text, '.', 2),
      CASE WHEN EXISTS (SELECT 1 FROM col WHERE rel = f.conrelid AND attnum = ANY (f.conkey) AND NOT required AND NOT generated) THEN '|o' ELSE '||' END,
      CASE WHEN EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = f.conrelid AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL AND (i.indkey::int2[])[0:i.indnkeyatts - 1] <@ f.conkey) THEN 'o|' ELSE 'o{' END,
      split_part(f.conrelid::regclass::text, '.', 2),
      COALESCE((SELECT string_agg(name, '_' ORDER BY attnum) FROM col WHERE rel = f.conrelid AND attnum = ANY (f.conkey) AND name NOT IN ('org_id', 'role_scope', 'parent_is_subtask') AND (name <> 'project_id' OR cardinality(f.conkey) < 3)), 'org_id')), E'\n')
    FROM pg_constraint f WHERE f.contype = 'f' AND f.conparentid = 0 AND f.conrelid::regclass::text = ANY (a.tables)
      AND (f.confrelid::regclass::text NOT IN ('core.organizations', 'core.organization_members', 'identity.users')
        OR f.confrelid::regclass::text = ANY (a.tables))),
  (SELECT string_agg('  ' || split_part(t, '.', 2) || E' {\n' || (SELECT string_agg(format('    %s %s%s', regexp_replace(type, '[^a-z0-9]', '_', 'g'), name,
      CASE WHEN pk AND fk THEN ' PK, FK' WHEN pk THEN ' PK' WHEN fk THEN ' FK' ELSE '' END), E'\n' ORDER BY attnum)
      FROM col WHERE rel = t::regclass AND (pk OR fk OR name IN ('status', 'email', 'name', 'title', 'type', 'key', 'provider')) AND NOT generated) || E'\n  }', E'\n' ORDER BY ord)
    FROM unnest(a.tables) WITH ORDINALITY u (t, ord)),
  '```', '',
  (SELECT string_agg(pg_temp.table_doc(t::regclass), E'\n' ORDER BY ord) FROM unnest(a.tables) WITH ORDINALITY u (t, ord)))
FROM area a ORDER BY n;
