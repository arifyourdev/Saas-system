-- Plan limits, negotiated overrides and how long history is kept.
CREATE FUNCTION test.max_of(o text, m text) RETURNS bigint LANGUAGE sql
AS $$ SELECT max_value FROM app.effective_limits(test.id(o, 'org')) WHERE metric = m $$;
GRANT EXECUTE ON FUNCTION test.max_of(text, text) TO PUBLIC;

BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a') \g /dev/null
SELECT test.ok(count(*) = 6 AND bool_and(plan_key = 'pro'), 'every metric has a limit, from the subscribed plan') FROM app.effective_limits(test.id('a', 'org'));
SELECT test.ok(test.max_of('a', 'seats') = 10, 'an override replaces the limit of the plan');
SELECT test.ok(test.max_of('a', 'projects') IS NULL, 'no maximum means unlimited');
SELECT test.ok(bool_and(plan_key = 'free'), 'another organization''s plan and overrides stay hidden') FROM app.effective_limits(test.id('b', 'org'));
UPDATE core.subscriptions SET status = 'past_due';
SELECT test.ok(test.max_of('a', 'api_requests_per_minute') = 3000, 'a late payment does not cut anyone off');
UPDATE core.subscriptions SET status = 'unpaid';
SELECT test.ok(test.max_of('a', 'api_requests_per_minute') = 600, 'an unpaid subscription falls back to Free');
ROLLBACK;

BEGIN;
UPDATE core.limit_overrides SET expires_at = now() - interval '1 second';
SELECT test.ok(test.max_of('a', 'seats') = 200, 'an expired override no longer counts');
SELECT test.throws(format('INSERT INTO core.limit_overrides VALUES (%L, ''seat'', 1, ''typo'')', test.id('a', 'org')), '23514', 'an override needs a known metric');
SELECT test.ok(count(*) = 0, 'every plan has a value for every metric')
FROM core.plans p CROSS JOIN (SELECT DISTINCT metric FROM core.plan_limits) m
WHERE NOT EXISTS (SELECT 1 FROM core.plan_limits l WHERE l.plan_key = p.key AND l.metric = m.metric);
ROLLBACK;

-- Organization a is on Pro (365 days), b has just been moved to Free (30 days).
BEGIN;
SET LOCAL ROLE saas_owner; -- as the real months are
CREATE TABLE core.audit_logs_y2020m01 PARTITION OF core.audit_logs FOR VALUES FROM ('2020-01-01+00') TO ('2020-02-01+00');
CREATE TABLE core.audit_logs_y2020m02 PARTITION OF core.audit_logs FOR VALUES FROM ('2020-02-01+00') TO ('2020-03-01+00');
RESET ROLE;
INSERT INTO core.audit_logs (org_id, actor_type, action, target_type, occurred_at)
  SELECT test.id(o, 'org'), 'user', 'aged.' || age, 'x', now() - make_interval(days => age)
  FROM unnest(ARRAY['a', 'b']) o, unnest(ARRAY[20, 100, 400]) age;
INSERT INTO core.audit_logs (org_id, actor_type, action, target_type, occurred_at)
  VALUES (test.id('b', 'org'), 'user', 'aged.long', 'x', '2020-01-10+00');
ALTER TABLE core.subscriptions DISABLE TRIGGER note_plan_change;
UPDATE core.subscriptions SET plan_changed_at = now() - interval '8 days' WHERE org_id = test.id('a', 'org');
UPDATE core.subscriptions SET plan_key = 'free', plan_changed_at = now() - interval '6 days' WHERE org_id = test.id('b', 'org');
CREATE FUNCTION test.ages(o text) RETURNS text LANGUAGE sql
AS $$ SELECT COALESCE(string_agg(substr(action, 6), ' ' ORDER BY occurred_at DESC), '') FROM core.audit_logs WHERE org_id = test.id(o, 'org') AND action LIKE 'aged.%' $$;

SET LOCAL ROLE app_system;
SELECT test.ok(app.drop_empty_audit_partitions() = 1, 'an empty old month is dropped, one with entries is not');
SELECT test.ok(app.delete_expired_audit_logs() = 1, 'only entries past the plan''s period are deleted');
RESET ROLE;
SELECT test.ok(test.ages('a') = '20 100', 'Pro keeps a year');
SELECT test.ok(test.ages('b') = '20 100 400 long', 'nothing is deleted in the week after a plan change');
UPDATE core.subscriptions SET plan_changed_at = now() - interval '8 days';
SET LOCAL ROLE app_system;
SELECT test.ok(app.delete_expired_audit_logs(2) = 2, 'work is split into batches');
SELECT test.ok(app.delete_expired_audit_logs(2) = 1, 'and continues where it stopped');
SELECT test.ok(app.drop_empty_audit_partitions() = 1, 'the emptied month is dropped next');
SELECT test.ok(app.drop_old_login_events() = 0, 'recent sign-in history is kept');
SELECT test.throws('SELECT app.drop_old_partitions(''core.audit_logs'', 3)', '42501', 'jobs cannot drop months that still hold entries');
RESET ROLE;
SELECT test.ok(test.ages('b') = '20', 'Free keeps 30 days');
UPDATE core.limit_overrides SET metric = 'audit_retention_days', max_value = NULL WHERE org_id = test.id('a', 'org');
UPDATE core.audit_logs SET occurred_at = now() - interval '900 days' WHERE action = 'aged.100';
SELECT test.ok(app.delete_expired_audit_logs() = 0, 'an unlimited override keeps everything');
ROLLBACK;
