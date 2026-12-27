-- Business rules the database guarantees even if application code has a bug.
BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a') \g /dev/null
SELECT test.throws(format('UPDATE core.tasks SET parent_id = %L WHERE id = %L', test.id('a', 'subtask'), test.id('a', 'task2')), '23503', 'a subtask cannot have subtasks', 'tasks_parent_top_level');
SELECT test.throws(format('UPDATE core.tasks SET parent_id = %L WHERE id = %L', test.id('a', 'task2'), test.id('a', 'task1')), '23503', 'a task with subtasks cannot become one', 'tasks_parent_top_level');
SELECT test.throws(format('UPDATE core.tasks SET status_id = %L WHERE id = %L', test.id('a', 'status2'), test.id('a', 'task1')), '23503', 'status must belong to the same project');
SELECT test.throws(format('INSERT INTO core.task_dependencies (org_id, blocker_task_id, blocked_task_id, created_by) VALUES (%L, %L, %L, %L)', test.id('a', 'org'), test.id('a', 'task2'), test.id('a', 'task1'), test.id('a', 'owner')), '23514', 'a dependency cycle is rejected', 'task_dependencies_no_cycle');
SELECT test.lives(format('INSERT INTO core.task_dependencies (org_id, blocker_task_id, blocked_task_id, created_by) VALUES (%L, %L, %L, %L)', test.id('a', 'org'), test.id('a', 'task2'), test.id('a', 'task3'), test.id('a', 'owner')), 'a chain of dependencies is allowed');
SELECT test.throws(format('INSERT INTO core.task_dependencies (org_id, blocker_task_id, blocked_task_id, created_by) VALUES (%L, %L, %L, %L)', test.id('a', 'org'), test.id('a', 'task3'), test.id('a', 'task1'), test.id('a', 'owner')), '23514', 'a longer cycle is rejected', 'task_dependencies_no_cycle');
SELECT test.throws('UPDATE core.organization_members SET role_id = (SELECT id FROM core.roles WHERE system_key = ''developer'')', '23503', 'a project role cannot be used for the organization');
SELECT test.throws('UPDATE core.organization_members SET status = ''removed'', removed_at = now(); SET CONSTRAINTS ALL IMMEDIATE', '23514', 'the last owner cannot leave', 'organization_requires_owner');
SELECT test.lives(format('UPDATE core.organization_members SET role_id = (SELECT id FROM core.roles WHERE system_key = ''owner'') WHERE user_id = %L; UPDATE core.organization_members SET status = ''removed'', removed_at = now() WHERE user_id = %L; SET CONSTRAINTS ALL IMMEDIATE', test.id('a', 'dev'), test.id('a', 'owner')), 'ownership can be handed over');
SELECT test.throws('INSERT INTO core.subscriptions (org_id, plan_key, status) VALUES (app.current_org_id(), ''free'', ''active'')', '23505', 'only one live subscription', 'subscriptions_one_live');
SELECT test.throws(format('INSERT INTO core.invitations (org_id, email, role_id, token_hash, invited_by, expires_at) SELECT org_id, upper(email), role_id, ''\x01'', invited_by, expires_at FROM core.invitations'), '23505', 'one pending invitation per address, ignoring case', 'invitations_one_pending');
SELECT test.throws(format('INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key) VALUES (%L, %L, ''mention'', ''e1'')', test.id('a', 'org'), test.id('a', 'dev')), '23505', 'a redelivered event cannot notify twice');
SELECT test.throws(format('INSERT INTO core.idempotency_keys (user_id, org_id, key, request_hash) VALUES (%L, %L, ''same-key-1'', ''\x00'')', test.id('a', 'owner'), test.id('a', 'org')), '23505', 'an idempotency key is used once');
SELECT test.throws('UPDATE core.attachments SET storage_key = ''org/other/a''', '23514', 'files stay under the tenant''s prefix', 'attachments_key_prefix');
SELECT test.throws('UPDATE core.ai_proposals SET status = ''applied''', '23514', 'an AI proposal needs a named approver', 'ai_proposals_decision');
SELECT test.throws(format('INSERT INTO core.support_access_grants (org_id, operator_user_id, reason, expires_at) VALUES (%L, %L, ''much too long'', now() + interval ''2 days'')', test.id('a', 'org'), test.id('a', 'owner')), '23514', 'support access lasts 8 hours at most', 'support_access_max_8_hours');
UPDATE core.tasks SET title = 'Renamed' WHERE id = test.id('a', 'task1') AND version = 1;
SELECT test.ok(version = 2, 'an update increases the version') FROM core.tasks WHERE id = test.id('a', 'task1');
SELECT test.ok(version = 1, 'issuing task numbers does not change the project version') FROM core.projects WHERE id = test.id('a', 'project');
DELETE FROM core.milestones;
SELECT test.ok(bool_and(milestone_id IS NULL) AND count(*) = 4, 'deleting a milestone keeps its tasks') FROM core.tasks;
ROLLBACK;

BEGIN; SET LOCAL ROLE app_identity;
INSERT INTO identity.sessions (id, user_id, expires_at) VALUES (test.id('a', 'session'), test.id('a', 'owner'), now() + interval '1 day');
INSERT INTO identity.refresh_tokens (session_id, token_hash, expires_at) VALUES (test.id('a', 'session'), '\x01', now() + interval '1 day');
SELECT test.throws(format('INSERT INTO identity.refresh_tokens (session_id, token_hash, expires_at) VALUES (%L, ''\x02'', now())', test.id('a', 'session')), '23505', 'one live refresh token per session', 'refresh_tokens_one_live');
SELECT test.throws(format('INSERT INTO identity.users (email, display_name) VALUES (''OWNER@a.test'', ''x'')'), '23505', 'emails are unique, ignoring case');
SELECT test.throws(format('INSERT INTO identity.password_credentials VALUES (%L, ''plaintext'')', test.id('a', 'dev')), '23514', 'only Argon2id hashes are accepted');
SELECT test.throws(format('UPDATE identity.users SET status = ''erased'' WHERE id = %L', test.id('a', 'dev')), '23514', 'an erased user cannot keep an email', 'users_email_unless_erased');
ROLLBACK;
