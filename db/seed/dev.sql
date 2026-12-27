-- A small organization for local development. Goes through the same roles and policies as the application.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE app_identity;
INSERT INTO identity.users (id, email, email_verified_at, display_name) VALUES
  ('01900000-0000-7000-8000-000000000001', 'olivia@example.test', now(), 'Olivia Owner'),
  ('01900000-0000-7000-8000-000000000002', 'pat@example.test', now(), 'Pat Manager'),
  ('01900000-0000-7000-8000-000000000003', 'devi@example.test', now(), 'Devi Developer');

SET LOCAL ROLE app_core;
SET LOCAL app.org_id = '01900000-0000-7000-8000-0000000000a1';
SET LOCAL app.user_id = '01900000-0000-7000-8000-000000000001';
INSERT INTO core.organizations (id, slug, name) VALUES ('01900000-0000-7000-8000-0000000000a1', 'demo', 'Demo Company');
SELECT app.provision_organization_roles();
INSERT INTO core.organization_members (org_id, user_id, role_id)
  SELECT r.org_id, u.id::uuid, r.id FROM core.roles r JOIN (VALUES
    ('01900000-0000-7000-8000-000000000001', 'owner'),
    ('01900000-0000-7000-8000-000000000002', 'member'),
    ('01900000-0000-7000-8000-000000000003', 'member')) u (id, role) ON r.system_key = u.role;
INSERT INTO core.subscriptions (org_id, plan_key, status) VALUES ('01900000-0000-7000-8000-0000000000a1', 'free', 'active');
INSERT INTO core.projects (org_id, id, key, name, lead_user_id, created_by) VALUES
  ('01900000-0000-7000-8000-0000000000a1', '01900000-0000-7000-8000-0000000000b1', 'WEB', 'Website relaunch',
   '01900000-0000-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001');
INSERT INTO core.project_members (org_id, project_id, user_id, role_id)
  SELECT r.org_id, '01900000-0000-7000-8000-0000000000b1', u.id::uuid, r.id FROM core.roles r JOIN (VALUES
    ('01900000-0000-7000-8000-000000000002', 'project_manager'),
    ('01900000-0000-7000-8000-000000000003', 'developer')) u (id, role) ON r.system_key = u.role;
INSERT INTO core.workflow_statuses (org_id, project_id, name, category, position)
  SELECT '01900000-0000-7000-8000-0000000000a1', '01900000-0000-7000-8000-0000000000b1', name, category, position
  FROM (VALUES ('Backlog', 'backlog', 1), ('To do', 'todo', 2), ('In progress', 'in_progress', 3), ('Done', 'done', 4)) s (name, category, position);
INSERT INTO core.tasks (org_id, project_id, number, title, status_id, priority, rank, assignee_user_id, due_date, created_by)
  SELECT s.org_id, s.project_id, t.number, t.title, s.id, t.priority, 'm' || t.number,
    '01900000-0000-7000-8000-000000000003', current_date + t.due, '01900000-0000-7000-8000-000000000002'
  FROM (VALUES (1, 'Agree sitemap', 'Done', 2, -3), (2, 'Design home page', 'In progress', 3, 2),
    (3, 'Write product copy', 'To do', 2, 5), (4, 'Set up analytics', 'To do', 1, 9),
    (5, 'Launch checklist', 'Backlog', 4, 14)) t (number, title, status, priority, due)
  JOIN core.workflow_statuses s ON s.name = t.status;
INSERT INTO core.project_counters VALUES ('01900000-0000-7000-8000-0000000000a1', '01900000-0000-7000-8000-0000000000b1', 5);
COMMIT;
