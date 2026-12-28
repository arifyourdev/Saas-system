-- Sessions as the realtime process sees them, and the life of a notification.
CREATE FUNCTION test.session(o text, person text, changes text DEFAULT '') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE sid uuid := gen_random_uuid();
BEGIN
  INSERT INTO identity.sessions (id, user_id, expires_at) VALUES (sid, test.id(o, person), now() + interval '1 day');
  IF changes <> '' THEN EXECUTE format('UPDATE identity.sessions SET %s WHERE id = %L', changes, sid); END IF;
  RETURN sid;
END $$;

BEGIN;
CREATE TEMP TABLE s ON COMMIT DROP AS SELECT
  test.session('a', 'dev') AS plain, test.session('b', 'dev', 'mfa_verified_at = now()') AS mfa,
  test.session('a', 'dev', 'revoked_at = now(), revoke_reason = ''user''') AS revoked,
  test.session('a', 'dev', 'expires_at = now() - interval ''1 second''') AS expired,
  test.session('a', 'owner') AS blocked;
UPDATE identity.users SET status = 'suspended' WHERE id = test.id('a', 'owner');
GRANT SELECT ON s TO app_core;
SET LOCAL ROLE app_core;
SELECT test.ok(string_agg(l.user_id::text || l.mfa::text, ' ' ORDER BY l.mfa) = test.id('a', 'dev') || 'false ' || test.id('b', 'dev') || 'true',
  'only live sessions of active people are found, with whose they are') FROM s, app.live_sessions(ARRAY[plain, mfa, revoked, expired, blocked]) l;
SELECT test.throws('SELECT * FROM identity.sessions', '42501', 'the application cannot read sessions in any other way');
SET LOCAL ROLE app_ai;
SELECT test.throws('SELECT * FROM app.live_sessions(''{}'')', '42501', 'the AI service cannot ask');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a') \g /dev/null
INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key, project_id, task_id)
  VALUES (test.id('a', 'org'), test.id('a', 'dev'), 'task.assigned', 'n1', test.id('a', 'project'), test.id('a', 'task1'));
SELECT test.throws(format('INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key, task_id) VALUES (%L, %L, ''x'', ''n2'', %L)',
  test.id('a', 'org'), test.id('a', 'dev'), test.id('b', 'task1')), '23503', 'a notification cannot point into another organization');
SELECT test.throws('SELECT app.delete_old_notifications()', '42501', 'the application cannot run the clean-up');
RESET ROLE;
DELETE FROM core.attachments; DELETE FROM core.comments; DELETE FROM core.task_dependencies;
DELETE FROM core.tasks WHERE org_id = test.id('a', 'org') AND parent_id IS NOT NULL;
DELETE FROM core.tasks WHERE id = test.id('a', 'task1');
SELECT test.ok(count(*) = 0, 'it goes when its task is erased') FROM core.notifications WHERE dedupe_key = 'n1';
ROLLBACK;

BEGIN;
INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key, created_at)
  SELECT test.id('a', 'org'), test.id('a', 'dev'), 'x', 'old' || i, now() - interval '91 days' FROM generate_series(1, 3) i;
INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key, created_at)
  VALUES (test.id('a', 'org'), test.id('a', 'dev'), 'x', 'recent', now() - interval '89 days');
SET LOCAL ROLE app_system;
SELECT test.ok(app.delete_old_notifications(2) = 2 AND app.delete_old_notifications(2) = 1 AND app.delete_old_notifications(2) = 0, 'old notifications go in batches');
RESET ROLE;
SELECT test.ok(count(*) = 3, 'those of the last 90 days stay') FROM core.notifications;
ROLLBACK;

-- Reminders. The fixture has three open tasks in each organization, all of 'dev'. It is 08:30 in New York, 12:30 UTC.
BEGIN;
UPDATE core.organizations SET settings = '{"timezone": "America/New_York"}' WHERE id = test.id('a', 'org');
UPDATE core.organizations SET settings = '{"timezone": "No/Such_Place"}' WHERE id = test.id('b', 'org');
UPDATE core.tasks SET due_date = '2031-07-02';
UPDATE core.tasks SET completed_at = now() WHERE id = test.id('a', 'task2');
UPDATE core.tasks SET due_date = '2031-07-01' WHERE id = test.id('a', 'task3');
SET LOCAL ROLE app_system;
SELECT test.ok(app.request_due_reminders('2031-07-01 12:30Z') = 1, 'only open tasks of someone, due tomorrow, where it is morning');
SELECT test.ok(app.request_due_reminders('2031-07-01 14:30Z') = 0, 'asking again two hours later adds nothing');
SELECT test.ok(app.request_due_reminders('2031-07-01 08:30Z') = 3, 'an unknown time zone counts as UTC and stops nobody else');
RESET ROLE;
SELECT test.ok(count(*) = 1 AND bool_and(aggregate_id = test.id('a', 'task1') AND payload = '{"dueDate": "2031-07-02"}'
    AND id::text ~ '^.{8}-.{4}-8.{3}-8.{3}-.{12}$'), 'the event names the task and the day')
  FROM core.outbox_events WHERE type = 'task.due_soon' AND org_id = test.id('a', 'org');
UPDATE core.tasks SET due_date = '2031-08-02';
UPDATE core.projects SET archived_at = now() WHERE org_id = test.id('b', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(app.request_due_reminders('2031-08-01 08:30Z') = 0, 'nothing for archived projects');
SET LOCAL ROLE app_core;
SELECT test.throws('SELECT app.request_due_reminders()', '42501', 'the application cannot ask for reminders');
ROLLBACK;
