-- The assistant: settled credits, repeated proposals, waiting runs, the search index and old conversations.
BEGIN; SET LOCAL ROLE app_core; SELECT test.act_as('a', 'dev') \g /dev/null
SELECT test.throws('UPDATE core.ai_requests SET status = ''succeeded'', finished_at = now()', '23514', 'a run cannot end with credits still reserved', 'ai_requests_settled');
SELECT test.throws('UPDATE core.ai_requests SET used_credits = 3, finished_at = now()', '23514', 'nor be settled while it goes on', 'ai_requests_settled');
SELECT test.lives('UPDATE core.ai_requests SET status = ''succeeded'', used_credits = 3, finished_at = now()', 'it is settled when it ends');
SELECT test.throws('DELETE FROM core.ai_requests', '42501', 'the record of a run cannot be deleted');
SELECT test.throws('INSERT INTO core.ai_proposals (org_id, run_id, project_id, requested_by, changes, request_key) SELECT org_id, run_id, project_id, requested_by, changes, request_key FROM core.ai_proposals', '23505', 'one tool call makes one proposal', 'ai_proposals_request_key');
SELECT test.throws(format('INSERT INTO core.ai_proposals (org_id, run_id, project_id, requested_by, changes, request_key) SELECT org_id, %L, project_id, requested_by, changes, ''x'' FROM core.ai_proposals', test.id('b', 'run')), '23503', 'a proposal belongs to a run of the same organization', 'ai_proposals_org_id_run_id_fkey');
SELECT test.throws('SELECT app.expire_ai_proposals()', '42501', 'the application cannot run the jobs of the assistant');
SELECT test.throws('SELECT * FROM ai.chunks', '42501', 'the application cannot read the search index');
ROLLBACK;

BEGIN; SET LOCAL ROLE app_ai; SELECT test.act_as('a', 'dev') \g /dev/null
SELECT test.throws('SELECT * FROM core.ai_requests', '42501', 'the AI service cannot read who has which credits');
SELECT test.throws('DELETE FROM ai.runs', '42501', 'nor delete runs');
SELECT test.throws('UPDATE ai.model_prices SET input_micros_per_mtok = 0', '42501', 'nor change prices');
SELECT test.throws('INSERT INTO ai.runs (org_id, conversation_id, user_id, feature, model, prompt_version, max_cost_micros) SELECT org_id, conversation_id, user_id, ''delete_everything'', model, prompt_version, 1 FROM ai.runs', '23514', 'only known features run', 'runs_feature_check');
ROLLBACK;

BEGIN; -- a run that waits after an error of the provider
UPDATE ai.runs SET not_before = now() + interval '1 minute' WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_ai;
SELECT test.ok(count(*) = 1 AND bool_and(org_id = test.id('b', 'org')), 'a run that waits is not claimed') FROM app.claim_ai_runs('w1', 10, interval '1 minute', 5);
RESET ROLE;
UPDATE ai.runs SET not_before = now() - interval '1 second' WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_ai;
SELECT test.ok(count(*) = 1, 'until its time has come') FROM app.claim_ai_runs('w1', 10, interval '1 minute', 5);
RESET ROLE;
SELECT test.ok(not_before IS NULL AND attempts = 1, 'and then it no longer waits') FROM ai.runs WHERE org_id = test.id('a', 'org');
ROLLBACK;

BEGIN; DELETE FROM core.outbox_events; DELETE FROM core.ai_indexing;
UPDATE core.organizations SET ai_enabled = false WHERE id = test.id('b', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(app.request_ai_indexing() = 1 AND app.request_ai_indexing() = 0, 'an organization is read into the index once, and not if it turned the assistant off');
SELECT test.ok(bool_and(type = 'ai.indexing_due' AND org_id = test.id('a', 'org')) AND count(*) = 1, 'through one event') FROM core.outbox_events;
ROLLBACK;

BEGIN; DELETE FROM core.outbox_events;
SET LOCAL ROLE app_system;
SELECT test.ok(app.request_ai_checks() = 0, 'a run that just began needs no check');
RESET ROLE;
ALTER TABLE core.ai_requests DISABLE TRIGGER touch;
UPDATE core.ai_requests SET updated_at = now() - interval '11 minutes';
UPDATE core.ai_requests SET status = 'awaiting_approval' WHERE org_id = test.id('b', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(app.request_ai_checks() = 1, 'one without news for ten minutes does, unless it waits for a person');
SELECT test.ok(bool_and(aggregate_id = test.id('a', 'run')), 'by its own ID') FROM core.outbox_events;
ROLLBACK;

BEGIN; DELETE FROM core.outbox_events;
UPDATE core.ai_proposals SET expires_at = now() WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(app.expire_ai_proposals() = 1 AND app.expire_ai_proposals() = 0, 'a proposal expires once, and only when it is due');
SELECT test.ok(payload = jsonb_build_object('runId', test.id('a', 'run'), 'status', 'expired', 'recipientUserId', test.id('a', 'dev')), 'and its run hears of it') FROM core.outbox_events;
ROLLBACK;

BEGIN;
ALTER TABLE ai.conversations DISABLE TRIGGER touch;
UPDATE ai.conversations SET updated_at = now() - interval '13 months' WHERE org_id = test.id('a', 'org');
SET LOCAL ROLE app_system;
SELECT test.ok(app.delete_old_conversations() = 1 AND app.delete_old_conversations() = 0, 'a conversation goes after a year without use');
RESET ROLE;
SELECT test.ok(count(*) = 0, 'with its transcript') FROM ai.messages WHERE org_id = test.id('a', 'org');
SELECT test.ok(count(*) = 1, 'and others stay') FROM ai.conversations;
ROLLBACK;

SELECT test.ok(confdeltype = 'n', 'the record of a run outlives its project') FROM pg_constraint WHERE conname = 'ai_requests_org_id_project_id_fkey';
