-- migrate:up

-- A project belongs to one organization, and a status to one project. PostgreSQL takes columns as unrelated: it expected
-- one task in a project of 10,000. Every index then looked equally good, and which one it used was chance.
CREATE STATISTICS core.tasks_place (dependencies, ndistinct) ON org_id, project_id, status_id FROM core.tasks;

-- Such statistics are not used for indexes with a WHERE clause, which would then look far too cheap next to the others.
DROP INDEX core.tasks_recent_idx;
CREATE INDEX tasks_recent_idx ON core.tasks (org_id, project_id, updated_at DESC, id DESC);

-- Counts of open and closed tasks can be read from the index alone, without visiting every task.
DROP INDEX core.tasks_board_idx;
CREATE INDEX tasks_board_idx ON core.tasks (org_id, project_id, status_id, rank, id) INCLUDE (completed_at, deleted_at);

ANALYZE core.tasks;

-- migrate:down
DROP STATISTICS core.tasks_place;
DROP INDEX core.tasks_recent_idx;
CREATE INDEX tasks_recent_idx ON core.tasks (org_id, project_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
DROP INDEX core.tasks_board_idx;
CREATE INDEX tasks_board_idx ON core.tasks (org_id, project_id, status_id, rank, id);
