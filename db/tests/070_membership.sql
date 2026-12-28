-- Joining, leaving, and closing an organization.
BEGIN; SET LOCAL ROLE app_core;
SELECT set_config('app.org_id', '', true), set_config('app.user_id', test.id('a', 'dev')::text, true) \g /dev/null
SELECT test.ok(count(*) = 1 AND bool_and(id = test.id('a', 'dev')), 'before choosing an organization, people see only themselves') FROM (SELECT id FROM identity.users) u;
SELECT test.ok(app.count_owned_organizations() = 0, 'a member owns nothing');
SELECT test.act_as('a') \g /dev/null
SELECT test.ok(app.count_owned_organizations() = 1, 'an owner owns one');
SELECT test.throws('SELECT app.organizations_to_purge()', '42501', 'the application cannot list closed organizations');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a') \g /dev/null
UPDATE core.organization_members SET status = 'suspended' WHERE user_id = test.id('a', 'dev');
SELECT test.ok((SELECT count(*) FROM core.team_members) = 1 AND (SELECT count(*) FROM core.project_members) = 1, 'suspending keeps teams and projects');
UPDATE core.organization_members SET status = 'removed', removed_at = now() WHERE user_id = test.id('a', 'dev');
SELECT test.ok((SELECT count(*) FROM core.team_members) = 0 AND (SELECT count(*) FROM core.project_members) = 0, 'removing ends access to teams and projects');
SELECT test.ok(count(*) = 3, 'tasks still name who worked on them') FROM core.tasks WHERE assignee_user_id = test.id('a', 'dev');
RESET ROLE;
SELECT test.ok((SELECT count(*) FROM core.team_members WHERE org_id = test.id('b', 'org')) = 1, 'other organizations keep theirs');
ROLLBACK;

BEGIN;
UPDATE core.invitations SET accepted_at = now(), expires_at = now() - interval '1 day' WHERE org_id = test.id('a', 'org');
UPDATE core.invitations SET revoked_at = now() WHERE org_id = test.id('b', 'org');
SET LOCAL ROLE app_core;
SELECT test.ok(count(*) = 1, 'an accepted invitation is still found') FROM app.find_invitation(decode(md5('invitea'), 'hex'));
SELECT test.ok(count(*) = 0, 'a revoked one is not') FROM app.find_invitation(decode(md5('inviteb'), 'hex'));
RESET ROLE;
UPDATE core.invitations SET accepted_at = NULL WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_core;
SELECT test.ok(count(*) = 0, 'nor is an expired one') FROM app.find_invitation(decode(md5('invitea'), 'hex'));
RESET ROLE;
UPDATE core.invitations SET created_at = now() - interval '99 days', expires_at = now() - interval '91 days' WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(app.delete_old_invitations() = 1, 'an invitation is deleted 90 days after it ended');
SELECT test.ok(app.delete_old_invitations() = 0, 'a recent one is kept');
ROLLBACK;

-- Invitations found by a verified address instead of the link.
BEGIN;
UPDATE core.invitations SET email = 'DEV@b.test' WHERE org_id = test.id('a', 'org');
CREATE FUNCTION pg_temp.found() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM app.my_invitations()';
SET LOCAL ROLE app_core;
SELECT set_config('app.org_id', '', true), set_config('app.user_id', test.id('b', 'dev')::text, true) \g /dev/null
SELECT test.ok(pg_temp.found() = 0, 'an address that was not verified finds nothing');
RESET ROLE; UPDATE identity.users SET email_verified_at = now(); SET LOCAL ROLE app_core;
SELECT test.ok(count(*) = 1 AND bool_and(org_id = test.id('a', 'org') AND organization_name = 'Org a'), 'a verified address finds its invitation in any organization') FROM app.my_invitations();
SELECT set_config('app.user_id', test.id('a', 'dev')::text, true) \g /dev/null
SELECT test.ok(pg_temp.found() = 0, 'nobody else finds it');
SELECT set_config('app.user_id', '', true) \g /dev/null
SELECT test.ok(pg_temp.found() = 0, 'without a user nothing is found');
SELECT set_config('app.user_id', test.id('b', 'dev')::text, true) \g /dev/null
RESET ROLE; UPDATE core.invitations SET expires_at = now(); SET LOCAL ROLE app_core;
SELECT test.ok(pg_temp.found() = 0, 'nor is an expired one found');
RESET ROLE; UPDATE core.invitations SET expires_at = now() + interval '1 day', revoked_at = now(); SET LOCAL ROLE app_core;
SELECT test.ok(pg_temp.found() = 0, 'nor a revoked one');
RESET ROLE; UPDATE core.invitations SET revoked_at = NULL; UPDATE core.organizations SET deleted_at = now(); SET LOCAL ROLE app_core;
SELECT test.ok(pg_temp.found() = 0, 'nor one to a closed organization');
SET LOCAL ROLE app_ai;
SELECT test.throws('SELECT * FROM app.my_invitations()', '42501', 'the AI service cannot ask');
ROLLBACK;

BEGIN;
UPDATE core.organizations SET deleted_at = now() - interval '31 days' WHERE id = test.id('a', 'org');
UPDATE core.organizations SET deleted_at = now() - interval '29 days' WHERE id = test.id('b', 'org');
UPDATE core.attachments SET object_purged_at = now() WHERE org_id = test.id('b', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(count(*) = 0, 'nothing is due while files or days remain') FROM app.organizations_to_purge();
RESET ROLE;
UPDATE core.attachments SET object_purged_at = now();
SET LOCAL ROLE app_system;
SELECT test.ok(count(*) = 1 AND bool_and(id = test.id('a', 'org')), 'an organization is due after 30 days, once its files are gone') FROM app.organizations_to_purge() id;
ROLLBACK;
