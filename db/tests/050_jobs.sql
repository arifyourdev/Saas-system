-- Queue claiming, purging and partition maintenance.
BEGIN;
INSERT INTO ai.runs (org_id, conversation_id, user_id, feature, model, prompt_version, request_key, max_cost_micros)
  SELECT test.id('a', 'org'), test.id('a', 'conversation'), test.id('a', 'dev'), 'chat', 'm', 'v1', 'x' || i, 1 FROM generate_series(1, 5) i;
SET LOCAL ROLE app_ai;
SELECT test.ok(count(*) FILTER (WHERE org_id = test.id('a', 'org')) = 2 AND count(*) FILTER (WHERE org_id = test.id('b', 'org')) = 1,
  'claiming limits runs per organization') FROM app.claim_ai_runs('w1', 10, interval '1 minute', 2);
SELECT test.ok(count(*) = 0, 'an organization at its limit gets no more') FROM app.claim_ai_runs('w2', 10, interval '1 minute', 2);
RESET ROLE;
UPDATE ai.runs SET lease_expires_at = now() - interval '1 second' WHERE org_id = test.id('b', 'org');
SET LOCAL ROLE app_ai;
SELECT test.ok(count(*) = 1 AND bool_and(org_id = test.id('b', 'org')), 'a run whose worker vanished is claimed again') FROM app.claim_ai_runs('w2', 10, interval '1 minute', 2);
ROLLBACK;

BEGIN; -- soft-delete purge
UPDATE core.tasks SET deleted_at = now() - interval '31 days' WHERE id IN (test.id('a', 'task1'), test.id('a', 'subtask'), test.id('a', 'task3'));
UPDATE core.tasks SET deleted_at = now() - interval '29 days' WHERE id = test.id('a', 'task2');
SET LOCAL ROLE app_system;
SELECT app.purge_soft_deleted(), app.purge_soft_deleted() \g /dev/null
RESET ROLE;
SELECT test.ok(array_agg(id ORDER BY number) = ARRAY[test.id('a', 'task1'), test.id('a', 'task2')], 'purge waits 30 days, and waits for files') FROM core.tasks WHERE org_id = test.id('a', 'org');
UPDATE core.attachments SET deleted_at = now() - interval '31 days', object_purged_at = now() WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_system;
SELECT app.purge_soft_deleted() \g /dev/null
RESET ROLE;
SELECT test.ok(count(*) = 1, 'the task goes once its file is gone') FROM core.tasks WHERE org_id = test.id('a', 'org');
SELECT test.ok(count(*) = 4, 'other organizations are untouched') FROM core.tasks WHERE org_id = test.id('b', 'org');
ROLLBACK;

-- Committed, so that the owner check at commit runs exactly as it would for a scheduled job.
SELECT test.make_org('c') \g /dev/null
SET ROLE app_system;
SELECT test.throws(format('SELECT app.purge_organization(%L)', test.id('c', 'org')), '55000', 'an open organization cannot be purged');
RESET ROLE;
UPDATE core.organizations SET deleted_at = now() - interval '31 days' WHERE id = test.id('c', 'org');
SET ROLE app_system;
SELECT app.purge_organization(test.id('c', 'org')) \g /dev/null
RESET ROLE;
CREATE FUNCTION test.rows_left(org uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE t record; n bigint; found text := '';
BEGIN
  FOR t IN SELECT * FROM test.tenant_tables LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE org_id = $1', t.name) INTO n USING org;
    IF n > 0 THEN found := found || t.name || ' '; END IF;
  END LOOP;
  RETURN found;
END $$;
SELECT test.ok(test.rows_left(test.id('c', 'org')) = '', 'purging an organization leaves nothing in any table ' || test.rows_left(test.id('c', 'org')));

BEGIN;
SELECT test.ok(app.ensure_month_partitions(3) = 0, 'creating partitions again changes nothing');
SELECT test.ok(app.ensure_month_partitions(5) = 6, 'partitions are created further ahead');
CREATE TABLE core.audit_logs_y2020m01 PARTITION OF core.audit_logs FOR VALUES FROM ('2020-01-01+00') TO ('2020-02-01+00');
SELECT test.ok(app.drop_old_partitions('core.audit_logs', 24) = 1, 'old partitions are dropped');
SELECT test.throws('SELECT app.drop_old_partitions(''core.audit_logs'', 1)', 'P0001', 'recent history cannot be dropped');
ROLLBACK;
