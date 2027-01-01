-- Skewed test data: one very large tenant and many small ones. Runs as an administrator, bypassing policies.
-- psql -v big_tasks=1000000 -v small_orgs=1000 -v small_tasks=200 -f volume.sql
-- The first `medium_orgs` of the small ones get 30 people, 5 projects and 5 times the tasks. Left out, there are none.
\set ON_ERROR_STOP on
\if :{?medium_orgs} \else \set medium_orgs 0 \endif
\if :{?small_people} \else \set small_people 8 \endif
SET synchronous_commit = off;
SET maintenance_work_mem = '256MB';
SET search_path = core, extensions;
-- Loads parents before children, so foreign keys hold. Skipping their triggers here makes loading much faster.
SET session_replication_role = replica;
SELECT setseed(0.42);
BEGIN;
CREATE TEMP TABLE o AS
  SELECT uuidv7() AS org_id, g AS n,
    CASE WHEN g = 1 THEN 500 WHEN g <= 1 + :medium_orgs THEN 30 ELSE :small_people END AS people,
    CASE WHEN g = 1 THEN 100 WHEN g <= 1 + :medium_orgs THEN 5 ELSE 2 END AS projects,
    CASE WHEN g = 1 THEN :big_tasks WHEN g <= 1 + :medium_orgs THEN 5 * :small_tasks ELSE :small_tasks END AS tasks
  FROM generate_series(1, :small_orgs + 1) g;
INSERT INTO organizations (id, slug, name) SELECT org_id, 'volume-' || n, 'Volume ' || n FROM o;
INSERT INTO roles (org_id, system_key, scope, name) SELECT org_id, t.key, t.scope, t.name FROM o, role_templates t;
INSERT INTO role_permissions SELECT r.org_id, r.id, p.permission_key FROM roles r
  JOIN role_template_permissions p ON p.role_key = r.system_key JOIN o USING (org_id);
CREATE TEMP TABLE m AS SELECT org_id, n, uuidv7() AS user_id, i FROM o, generate_series(0, people - 1) i;
INSERT INTO identity.users (id, email, display_name) SELECT user_id, 'u' || i || '@volume-' || n || '.test', 'User ' || i FROM m;
INSERT INTO organization_members (org_id, user_id, role_id)
  SELECT m.org_id, m.user_id, r.id FROM m JOIN roles r ON r.org_id = m.org_id
    AND r.system_key = CASE WHEN m.i = 0 THEN 'owner' ELSE 'member' END;
CREATE TEMP TABLE p AS SELECT org_id, uuidv7() AS project_id, i FROM o, generate_series(0, projects - 1) i;
INSERT INTO projects (org_id, id, key, name, created_by)
  SELECT p.org_id, p.project_id, 'P' || (p.i + 1), 'Project ' || p.i, m.user_id FROM p JOIN m ON m.org_id = p.org_id AND m.i = 0;
CREATE TEMP TABLE s AS SELECT p.org_id, p.project_id, uuidv7() AS status_id, c.*
  FROM p, (VALUES (0, 'Backlog', 'backlog'), (1, 'To do', 'todo'), (2, 'In progress', 'in_progress'), (3, 'Done', 'done')) c (pos, name, category);
INSERT INTO workflow_statuses (org_id, id, project_id, name, category, position) SELECT org_id, status_id, project_id, name, category, pos FROM s;
ANALYZE o; CREATE INDEX ON m (org_id, i); ANALYZE m; CREATE INDEX ON p (org_id, i); ANALYZE p; CREATE INDEX ON s (project_id, pos); ANALYZE s;
-- 70% of tasks are done, as in a project that has run for a while.
INSERT INTO tasks (org_id, project_id, number, title, description, status_id, priority, assignee_user_id, rank, due_date,
    completed_at, created_by, created_at, updated_at)
  SELECT o.org_id, p.project_id, g / o.projects + 1,
    (ARRAY['Fix', 'Design', 'Review', 'Test', 'Document'])[g % 5 + 1] || ' ' ||
    (ARRAY['login', 'invoice', 'dashboard', 'export', 'search', 'webhook', 'profile'])[g % 7 + 1] || ' ' || left(md5(g::text), 8)
      || CASE WHEN g % 2000 = 0 THEN ' kraken' ELSE '' END,
    repeat('Details about this piece of work. ', 5), s.status_id, g % 5, m.user_id, lpad(g::text, 9, '0') || '5',
    current_date + (g % 120) - 60, CASE WHEN s.pos = 3 THEN now() - make_interval(hours => g % 2000) END, m.user_id,
    now() - make_interval(hours => 2000 + g % 5000), now() - make_interval(mins => g % 100000)
  FROM o CROSS JOIN LATERAL generate_series(0, o.tasks - 1) g
  JOIN p ON p.org_id = o.org_id AND p.i = g % o.projects
  JOIN s ON s.project_id = p.project_id AND s.pos = CASE WHEN (g / o.projects) % 10 < 7 THEN 3 ELSE (g / o.projects) % 10 - 7 END
  JOIN m ON m.org_id = o.org_id AND m.i = (g * 7) % o.people;
INSERT INTO project_counters SELECT org_id, project_id, max(number) FROM tasks JOIN p USING (org_id, project_id) GROUP BY 1, 2;
INSERT INTO task_activity (org_id, occurred_at, project_id, task_id, actor_user_id, action)
  SELECT org_id, now() - make_interval(mins => number % 40000), project_id, id, created_by, 'task.updated' FROM tasks WHERE number % 4 = 0;
INSERT INTO notifications (org_id, recipient_user_id, type, dedupe_key, project_id, task_id, actor_user_id, read_at)
  SELECT org_id, assignee_user_id, 'task.assigned', id, project_id, id, created_by, CASE WHEN number % 12 > 0 THEN now() END
  FROM tasks WHERE number % 4 = 0 AND assignee_user_id IS NOT NULL;
COMMIT;
SET session_replication_role = origin;
VACUUM ANALYZE tasks, task_activity, notifications, organization_members, projects, workflow_statuses, roles, role_permissions, identity.users;
SELECT count(*) AS tasks, pg_size_pretty(pg_total_relation_size('tasks')) AS size FROM tasks;
