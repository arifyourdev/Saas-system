-- What each role must not be able to do, whatever the application code says.
BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a') \g /dev/null
SELECT test.throws('SELECT * FROM identity.password_credentials', '42501', 'tenant role cannot read password hashes');
SELECT test.throws('SELECT * FROM identity.refresh_tokens', '42501', 'tenant role cannot read refresh tokens');
SELECT test.throws('SELECT * FROM identity.mfa_factors', '42501', 'tenant role cannot read MFA secrets');
SELECT test.throws('UPDATE identity.users SET display_name = ''x''', '42501', 'tenant role cannot change users');
SELECT test.throws('UPDATE core.audit_logs SET action = ''x''', '42501', 'audit log cannot be changed');
SELECT test.throws('DELETE FROM core.audit_logs', '42501', 'audit log cannot be deleted');
SELECT test.throws('DELETE FROM core.tasks', '42501', 'tasks cannot be hard-deleted');
SELECT test.throws('SELECT * FROM core.outbox_events', '42501', 'tenant role cannot read the outbox');
SELECT test.throws('SELECT * FROM core.webhook_events', '42501', 'tenant role cannot read webhook payloads');
SELECT test.throws('SELECT * FROM ai.messages', '42501', 'tenant role cannot read AI transcripts');
SELECT test.throws('UPDATE core.limit_overrides SET max_value = 999', '42501', 'tenant role cannot raise its own limits');
SELECT test.throws('UPDATE core.plan_limits SET max_value = 999', '42501', 'tenant role cannot change plan limits');
SELECT test.throws(format('SELECT app.purge_organization(%L)', test.id('a', 'org')), '42501', 'tenant role cannot purge');
SELECT test.throws('INSERT INTO core.role_permissions SELECT org_id, id, ''billing.manage'' FROM core.roles WHERE system_key = ''viewer''', '42501', 'built-in roles cannot gain permissions');
SELECT test.throws('UPDATE core.roles SET name = ''x'' WHERE system_key = ''owner''', '42501', 'built-in roles cannot be renamed');
SELECT test.throws('INSERT INTO core.roles (org_id, system_key, scope, name) VALUES (app.current_org_id(), NULL, ''org'', ''Custom''); INSERT INTO core.role_permissions SELECT org_id, id, ''no.such'' FROM core.roles WHERE name = ''Custom''', '23503', 'custom roles accept only known permissions');
SELECT test.lives('INSERT INTO core.webhook_events (provider, provider_event_id, type, payload) VALUES (''stripe'', ''evt_1'', ''x'', ''{}''), (''stripe'', ''evt_1'', ''x'', ''{}'') ON CONFLICT DO NOTHING', 'a repeated webhook is accepted once');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_ai; SELECT test.act_as('a') \g /dev/null
SELECT test.throws('SELECT * FROM core.tasks', '42501', 'AI service cannot read tasks');
SELECT test.throws('SELECT * FROM identity.users', '42501', 'AI service cannot read users');
SELECT test.throws('UPDATE core.ai_proposals SET status = ''applied''', '42501', 'AI service cannot approve proposals');
SELECT test.throws('UPDATE ai.messages SET content = ''"x"''', '42501', 'AI transcripts are append-only');
SELECT test.throws('UPDATE ai.run_steps SET cost_micros = 0', '42501', 'AI cost history is append-only');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_identity;
SELECT test.throws('SELECT * FROM core.tasks', '42501', 'identity role cannot read tasks');
SELECT test.lives('INSERT INTO core.outbox_events (type, aggregate_id, payload) VALUES (''user.registered'', uuidv7(), ''{}'')', 'identity role can publish user events');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_system;
SELECT test.throws('SELECT * FROM core.tasks', '42501', 'system role cannot read tasks');
SELECT test.ok(count(*) >= 2, 'system role sees the outbox of every organization') FROM core.outbox_events;
SELECT test.ok(app.find_org_by_billing_customer('stripe', 'cus_a') = test.id('a', 'org'), 'a billing customer resolves to its organization');
ROLLBACK;

BEGIN; SET LOCAL ROLE saas_owner;
SELECT test.ok(count(*) = 0, 'the owner role is subject to policies too') FROM core.tasks;
SET LOCAL ROLE saas_maintenance;
SELECT test.ok(count(*) = 8, 'maintenance sees all tenants, once asked for') FROM core.tasks;
ROLLBACK;
