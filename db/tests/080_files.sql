-- Files that nothing needs any more, and everything that goes with a deleted project.
-- Which files the worker was asked to delete since the last look.
CREATE FUNCTION test.asked() RETURNS text LANGUAGE sql AS $$
  WITH e AS (DELETE FROM core.outbox_events WHERE type = 'file.deletion_due' RETURNING org_id, aggregate_id, payload)
  SELECT COALESCE(string_agg(CASE WHEN e.org_id = test.id('a', 'org') THEN 'a' ELSE 'b' END
    || CASE WHEN (e.payload ->> 'unfinished')::boolean THEN ' unfinished' ELSE '' END, ', ' ORDER BY e.org_id = test.id('b', 'org')), '') FROM e $$;

BEGIN;
SELECT test.ok(app.request_file_deletions() = 0, 'files in use, and new uploads, are left alone');
UPDATE core.attachments SET created_at = now() - interval '25 hours';
SELECT test.ok(app.request_file_deletions(1) = 1, 'work is limited per run');
SELECT test.asked() \g /dev/null
SET LOCAL ROLE app_system;
SELECT test.ok(app.request_file_deletions() = 2, 'uploads never finished within a day are due');
RESET ROLE;
SELECT test.ok(test.asked() = 'a unfinished, b unfinished', 'and named as such');
UPDATE core.attachments SET scan_status = 'infected' WHERE org_id = test.id('a', 'org');
UPDATE core.attachments SET scan_status = 'clean' WHERE org_id = test.id('b', 'org');
SELECT app.request_file_deletions() \g /dev/null
SELECT test.ok(test.asked() = 'a', 'refused files are due, accepted ones are not');
SELECT app.request_file_deletions() \g /dev/null
SELECT test.ok(test.asked() = 'a', 'a file is asked for again until it is gone');
UPDATE core.attachments SET object_purged_at = now() WHERE org_id = test.id('a', 'org');
SELECT test.ok(app.request_file_deletions() = 0, 'and not after that');
UPDATE core.attachments SET scan_status = 'clean', object_purged_at = NULL;
UPDATE core.attachments SET deleted_at = now() - interval '10 minutes' WHERE org_id = test.id('a', 'org');
SELECT test.ok(app.request_file_deletions() = 0, 'a file just deleted is already being handled');
UPDATE core.attachments SET deleted_at = now() - interval '2 hours' WHERE org_id = test.id('a', 'org');
SELECT app.request_file_deletions() \g /dev/null
SELECT test.ok(test.asked() = 'a', 'one still there after an hour is asked for again');
UPDATE core.attachments SET deleted_at = NULL;
UPDATE core.organizations SET deleted_at = now() - interval '29 days' WHERE id = test.id('a', 'org');
UPDATE core.organizations SET deleted_at = now() - interval '31 days' WHERE id = test.id('b', 'org');
SELECT app.request_file_deletions() \g /dev/null
SELECT test.ok(test.asked() = 'b', 'files of a closed organization are due after 30 days');
ROLLBACK;

BEGIN; -- a deleted project
UPDATE core.attachments SET scan_status = 'clean';
UPDATE core.projects SET deleted_at = now() - interval '29 days' WHERE id = test.id('a', 'project');
SELECT app.purge_soft_deleted() \g /dev/null
SELECT test.ok(app.request_file_deletions() = 0 AND (SELECT count(*) FROM core.tasks WHERE org_id = test.id('a', 'org')) = 4, 'a deleted project keeps everything for 30 days');
UPDATE core.projects SET deleted_at = now() - interval '31 days' WHERE id = test.id('a', 'project');
UPDATE core.tasks SET deleted_at = now() - interval '31 days' WHERE id = test.id('a', 'task1'); -- due for both reasons, once
SELECT test.ok(app.request_file_deletions() = 1 AND test.asked() = 'a', 'then its files are due');
SET LOCAL ROLE app_system;
SELECT app.purge_soft_deleted(), app.purge_soft_deleted() \g /dev/null
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM core.tasks WHERE org_id = test.id('a', 'org')) = 1, 'its tasks go, except one whose file is still there');
UPDATE core.attachments SET object_purged_at = now() WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_system;
SELECT app.purge_soft_deleted(), app.purge_soft_deleted() \g /dev/null
RESET ROLE;
SELECT test.ok(NOT EXISTS (SELECT 1 FROM core.projects WHERE id = test.id('a', 'project'))
  AND NOT EXISTS (SELECT 1 FROM core.tasks WHERE org_id = test.id('a', 'org'))
  AND NOT EXISTS (SELECT 1 FROM core.task_activity WHERE org_id = test.id('a', 'org')), 'then the project goes with its last task and their history');
SELECT test.ok((SELECT count(*) FROM core.projects) = 3 AND (SELECT count(*) FROM core.tasks) = 4
  AND (SELECT count(*) FROM core.task_activity) = 1, 'nothing else is touched');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_core;
SELECT test.throws('SELECT app.request_file_deletions()', '42501', 'the application cannot start file deletions for everyone');
SELECT test.throws('SELECT app.expired_tasks()', '42501', 'nor list deleted tasks of everyone');
ROLLBACK;
