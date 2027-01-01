-- The queries that carry most of the load, aimed at the largest tenant. Used by the plan test and by
-- explain.sql, so the documented plans and the tested plans are the same.
CREATE TEMP TABLE hot AS
  SELECT t.org_id AS org, t.project_id AS prj, t.id AS task, t.assignee_user_id AS usr, t.status_id AS status, t.updated_at AS seen, r.role_id AS role
  FROM core.tasks t JOIN core.organizations o ON o.id = t.org_id AND o.slug = 'volume-1'
  JOIN core.organization_members r ON r.org_id = t.org_id AND r.user_id = t.assignee_user_id
  WHERE t.completed_at IS NULL AND t.number % 4 = 0 LIMIT 1;
CREATE TEMP TABLE key_queries AS
SELECT q.n, q.name, q.index_name,
  replace(replace(replace(replace(replace(replace(q.sql, ':prj', quote_literal(prj)), ':task', quote_literal(task)),
    ':usr', quote_literal(usr)), ':status', quote_literal(status)), ':seen', quote_literal(seen)), ':role', quote_literal(role)) AS sql
FROM hot, (VALUES
  (1, 'One board column', 'tasks_board_idx',
   'SELECT id, number, title, rank FROM core.tasks WHERE project_id = :prj AND status_id = :status AND deleted_at IS NULL ORDER BY rank, id LIMIT 50'),
  (2, 'Recently updated, next page', 'tasks_recent_idx',
   'SELECT id, number, title FROM core.tasks WHERE project_id = :prj AND deleted_at IS NULL AND (updated_at, id) < (:seen, :task) ORDER BY updated_at DESC, id DESC LIMIT 50'),
  (3, 'My open tasks', 'tasks_assignee_idx',
   'SELECT id, number, title, due_date FROM core.tasks WHERE assignee_user_id = :usr AND deleted_at IS NULL AND completed_at IS NULL ORDER BY due_date, id LIMIT 50'),
  (4, 'Overdue in the organization', 'tasks_due_idx',
   'SELECT id, number, title, due_date FROM core.tasks WHERE due_date < current_date AND deleted_at IS NULL AND completed_at IS NULL ORDER BY due_date, id LIMIT 50'),
  (5, 'History of a task', 'task_id_occurred_at',
   'SELECT occurred_at, action FROM core.task_activity WHERE task_id = :task ORDER BY occurred_at DESC LIMIT 50'),
  (6, 'Permissions of a member', 'role_permissions_pkey',
   'SELECT permission_key FROM core.role_permissions WHERE role_id = :role'),
  (7, 'Everything assigned to someone', 'tasks_assigned_idx',
   'SELECT id, number, title FROM core.tasks WHERE assignee_user_id = :usr AND deleted_at IS NULL ORDER BY id DESC LIMIT 50'),
  (8, 'Newest notifications', 'notifications_feed_idx',
   'SELECT id, type, task_id FROM core.notifications WHERE recipient_user_id = :usr ORDER BY id DESC LIMIT 50'),
  (9, 'A whole board', 'tasks_board_idx',
   'SELECT top.id FROM core.workflow_statuses s CROSS JOIN LATERAL (SELECT id FROM core.tasks WHERE project_id = :prj AND status_id = s.id AND deleted_at IS NULL ORDER BY rank, id LIMIT 51) top WHERE s.project_id = :prj')
) q (n, name, index_name, sql);
GRANT SELECT ON hot, key_queries TO app_core;
