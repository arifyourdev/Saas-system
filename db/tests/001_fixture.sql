-- Two organizations with a row in every tenant table, created through the application's own roles.
CREATE FUNCTION test.make_org(o text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE org uuid := test.id(o, 'org'); own uuid := test.id(o, 'owner'); dev uuid := test.id(o, 'dev');
  prj uuid := test.id(o, 'project'); owner_role uuid;
BEGIN
  SET LOCAL ROLE app_identity;
  INSERT INTO identity.users (id, email, display_name) VALUES
    (own, 'owner@' || o || '.test', 'Owner ' || o), (dev, 'dev@' || o || '.test', 'Dev ' || o);
  INSERT INTO identity.password_credentials (user_id, password_hash) VALUES (own, '$argon2id$not-a-real-hash');

  SET LOCAL ROLE app_core;
  PERFORM test.act_as(o);
  INSERT INTO core.organizations (id, slug, name) VALUES (org, 'org-' || o, 'Org ' || o);
  owner_role := app.provision_organization_roles();
  INSERT INTO core.organization_members (org_id, user_id, role_id) VALUES (org, own, owner_role);
  INSERT INTO core.organization_members (org_id, user_id, role_id)
    SELECT org, dev, id FROM core.roles WHERE system_key = 'member';
  INSERT INTO core.teams (org_id, id, name) VALUES (org, test.id(o, 'team'), 'Core');
  INSERT INTO core.team_members (org_id, team_id, user_id) VALUES (org, test.id(o, 'team'), dev);
  INSERT INTO core.invitations (org_id, id, email, role_id, token_hash, invited_by, expires_at)
    VALUES (org, test.id(o, 'invite'), 'new@' || o || '.test', owner_role, decode(md5('invite' || o), 'hex'), own, now() + interval '7 days');
  INSERT INTO core.support_access_grants (org_id, operator_user_id, reason, expires_at)
    VALUES (org, own, 'customer asked for help', now() + interval '1 hour');
  INSERT INTO core.projects (org_id, id, key, name, created_by) VALUES (org, prj, 'ONE', 'One', own), (org, test.id(o, 'project2'), 'TWO', 'Two', own);
  INSERT INTO core.project_counters VALUES (org, prj, 3);
  INSERT INTO core.project_members (org_id, project_id, user_id, role_id) SELECT org, prj, dev, id FROM core.roles WHERE system_key = 'developer';
  INSERT INTO core.project_teams (org_id, project_id, team_id, role_id) SELECT org, prj, test.id(o, 'team'), id FROM core.roles WHERE system_key = 'team_lead';
  INSERT INTO core.milestones (org_id, id, project_id, name) VALUES (org, test.id(o, 'milestone'), prj, 'Beta');
  INSERT INTO core.workflow_statuses (org_id, id, project_id, name, category, position) VALUES
    (org, test.id(o, 'status'), prj, 'To do', 'todo', 1), (org, test.id(o, 'status2'), test.id(o, 'project2'), 'To do', 'todo', 1);
  INSERT INTO core.tasks (org_id, id, project_id, number, title, status_id, milestone_id, assignee_user_id, rank, created_by)
    SELECT org, test.id(o, 'task' || i), prj, i, 'Task ' || i || ' kraken', test.id(o, 'status'), test.id(o, 'milestone'), dev, 'a' || i, own
    FROM generate_series(1, 3) i;
  INSERT INTO core.tasks (org_id, id, project_id, number, parent_id, title, status_id, rank, created_by)
    VALUES (org, test.id(o, 'subtask'), prj, 4, test.id(o, 'task1'), 'Subtask', test.id(o, 'status'), 'b', own);
  INSERT INTO core.task_dependencies (org_id, blocker_task_id, blocked_task_id, created_by) VALUES (org, test.id(o, 'task1'), test.id(o, 'task2'), own);
  INSERT INTO core.labels (org_id, id, name, color) VALUES (org, test.id(o, 'label'), 'bug', '#ff0000');
  INSERT INTO core.task_labels VALUES (org, test.id(o, 'task1'), test.id(o, 'label'));
  INSERT INTO core.task_watchers VALUES (org, test.id(o, 'task1'), dev);
  INSERT INTO core.comments (org_id, id, task_id, author_user_id, body) VALUES (org, test.id(o, 'comment'), test.id(o, 'task1'), dev, 'Hello');
  INSERT INTO core.comment_mentions VALUES (org, test.id(o, 'comment'), own);
  INSERT INTO core.attachments (org_id, id, task_id, comment_id, uploaded_by, file_name, content_type, size_bytes, storage_key)
    VALUES (org, test.id(o, 'file'), test.id(o, 'task1'), test.id(o, 'comment'), dev, 'a.txt', 'text/plain', 5, 'org/' || org || '/a');
  INSERT INTO core.task_activity (org_id, project_id, task_id, actor_user_id, action) VALUES (org, prj, test.id(o, 'task1'), dev, 'task.created');
  INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key) VALUES (org, dev, 'mention', 'e1');
  INSERT INTO core.notification_preferences (org_id, user_id, type) VALUES (org, dev, 'mention');
  INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload) VALUES (org, 'task.created', test.id(o, 'task1'), '{}');
  INSERT INTO core.processed_events (consumer, event_id, org_id) VALUES ('notifications', test.id(o, 'event'), org);
  INSERT INTO core.idempotency_keys (user_id, org_id, key, request_hash) VALUES (own, org, 'same-key-1', '\x00');
  INSERT INTO core.audit_logs (org_id, actor_type, actor_user_id, action, target_type) VALUES (org, 'user', own, 'org.created', 'organization');
  INSERT INTO core.security_alerts (org_id, rule, severity) VALUES (org, 'mass_export', 'high');
  INSERT INTO core.billing_customers (org_id, provider_customer_id, billing_email) VALUES (org, 'cus_' || o, 'billing@' || o || '.test');
  INSERT INTO core.subscriptions (org_id, id, plan_key, status) VALUES (org, test.id(o, 'sub'), 'pro', 'active');
  INSERT INTO core.invoices (org_id, id, subscription_id, provider_invoice_id, status, currency, subtotal_minor, total_minor, issued_at)
    VALUES (org, test.id(o, 'invoice'), test.id(o, 'sub'), 'in_' || o, 'paid', 'usd', 1000, 1000, now());
  INSERT INTO core.payments (org_id, invoice_id, provider_payment_id, status, currency, amount_minor)
    VALUES (org, test.id(o, 'invoice'), 'pi_' || o, 'succeeded', 'usd', 1000);
  INSERT INTO core.usage_counters (org_id, metric, used) VALUES (org, 'storage_bytes', 5);
  INSERT INTO core.usage_warnings (org_id, metric, month) VALUES (org, 'storage_bytes', '2020-01-01');
  INSERT INTO core.daily_project_stats (org_id, project_id, day) VALUES (org, prj, current_date);
  INSERT INTO core.daily_member_stats (org_id, user_id, day) VALUES (org, dev, current_date);
  INSERT INTO core.saved_reports (org_id, name, definition, created_by) VALUES (org, 'Weekly', '{}', own);
  INSERT INTO core.ai_indexing (org_id) VALUES (org);
  INSERT INTO core.ai_requests (org_id, id, user_id, conversation_id, project_id, feature, reserved_credits)
    VALUES (org, test.id(o, 'run'), dev, test.id(o, 'conversation'), prj, 'chat', 50);
  INSERT INTO core.ai_proposals (org_id, id, run_id, project_id, requested_by, changes, request_key)
    VALUES (org, test.id(o, 'proposal'), test.id(o, 'run'), prj, dev, '[]', 'call1');

  SET LOCAL ROLE app_ai;
  INSERT INTO ai.conversations (org_id, id, user_id) VALUES (org, test.id(o, 'conversation'), dev);
  INSERT INTO ai.runs (org_id, id, conversation_id, user_id, feature, model, prompt_version, max_cost_micros)
    VALUES (org, test.id(o, 'run'), test.id(o, 'conversation'), dev, 'chat', 'claude-opus-5-6', 'v1', 500000);
  INSERT INTO ai.messages (org_id, conversation_id, seq, run_id, role, content) VALUES (org, test.id(o, 'conversation'), 1, test.id(o, 'run'), 'user', '"hi"');
  INSERT INTO ai.run_steps (org_id, run_id, seq, kind, model, input_tokens, output_tokens, duration_ms) VALUES (org, test.id(o, 'run'), 1, 'model', 'claude-opus-5-6', 10, 5, 100);
  INSERT INTO ai.preferences (org_id, content, created_by) VALUES (org, 'Sprints last two weeks', own);
  INSERT INTO ai.chunks (org_id, project_id, source_type, source_id, source_version, seq, content, embedding_model, embedding)
    VALUES (org, prj, 'task', test.id(o, 'task1'), 1, 1, 'text', 'voyage-4', array_fill(0.1::real, ARRAY[1024])::extensions.vector::extensions.halfvec);

  SET LOCAL ROLE postgres;
  INSERT INTO core.limit_overrides (org_id, metric, max_value, reason) VALUES (org, 'seats', 10, 'test');
END $$;
BEGIN; SELECT test.make_org('a'); COMMIT;
BEGIN; SELECT test.make_org('b'); COMMIT;
SELECT test.ok(count(*) = 2, 'fixture created through application roles') FROM core.organizations;
