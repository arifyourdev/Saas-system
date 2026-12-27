-- migrate:up

CREATE TABLE core.projects (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  key text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('planned', 'active', 'paused', 'completed', 'cancelled')),
  visibility text NOT NULL DEFAULT 'org' CHECK (visibility IN ('org', 'private')),
  lead_user_id uuid,
  start_date date,
  due_date date,
  archived_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, key),
  FOREIGN KEY (org_id, lead_user_id) REFERENCES core.organization_members,
  FOREIGN KEY (org_id, created_by) REFERENCES core.organization_members,
  CONSTRAINT projects_dates CHECK (due_date >= start_date)
);
CREATE INDEX projects_purge_idx ON core.projects (deleted_at) WHERE deleted_at IS NOT NULL;
COMMENT ON TABLE core.projects IS 'A project. The key prefixes task numbers, such as ENG-42, and stays reserved until the project is purged.';

-- Separate from projects so that creating a task does not change the project row and its version.
CREATE TABLE core.project_counters (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  last_task_number int NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, project_id),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE
);
COMMENT ON TABLE core.project_counters IS 'Last task number issued in a project.';

CREATE TABLE core.project_members (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role_id uuid NOT NULL,
  role_scope text NOT NULL GENERATED ALWAYS AS ('project') STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id, user_id),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members,
  FOREIGN KEY (org_id, role_id, role_scope) REFERENCES core.roles (org_id, id, scope)
);
CREATE INDEX project_members_user_idx ON core.project_members (org_id, user_id);
CREATE INDEX project_members_role_idx ON core.project_members (org_id, role_id);
COMMENT ON TABLE core.project_members IS 'A person''s role in one project.';

CREATE TABLE core.project_teams (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  team_id uuid NOT NULL,
  role_id uuid NOT NULL,
  role_scope text NOT NULL GENERATED ALWAYS AS ('project') STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id, team_id),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE,
  FOREIGN KEY (org_id, team_id) REFERENCES core.teams ON DELETE CASCADE,
  FOREIGN KEY (org_id, role_id, role_scope) REFERENCES core.roles (org_id, id, scope)
);
CREATE INDEX project_teams_team_idx ON core.project_teams (org_id, team_id);
CREATE INDEX project_teams_role_idx ON core.project_teams (org_id, role_id);
COMMENT ON TABLE core.project_teams IS 'A role given to every member of a team in one project.';

CREATE TABLE core.milestones (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  due_date date,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, project_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE
);
COMMENT ON TABLE core.milestones IS 'A dated goal within a project.';

CREATE TABLE core.workflow_statuses (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  category text NOT NULL CHECK (category IN ('backlog', 'todo', 'in_progress', 'done', 'cancelled')),
  position int NOT NULL,
  wip_limit int CHECK (wip_limit > 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, project_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE
);
CREATE UNIQUE INDEX workflow_statuses_name_key ON core.workflow_statuses (org_id, project_id, lower(name));
COMMENT ON TABLE core.workflow_statuses IS 'Kanban columns of a project. Reports use the category, so teams can name columns freely.';

CREATE TABLE core.tasks (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  number int NOT NULL CHECK (number > 0),
  parent_id uuid,
  is_subtask boolean NOT NULL GENERATED ALWAYS AS (parent_id IS NOT NULL) STORED,
  parent_is_subtask boolean GENERATED ALWAYS AS (CASE WHEN parent_id IS NOT NULL THEN false END) STORED,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 50000),
  status_id uuid NOT NULL,
  priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4),
  milestone_id uuid,
  assignee_user_id uuid,
  rank text COLLATE "C" NOT NULL,
  estimate numeric(6, 2) CHECK (estimate >= 0),
  start_date date,
  due_date date,
  completed_at timestamptz,
  source text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'ai', 'import')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1,
  search tsvector NOT NULL GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, title), 'A') ||
    setweight(to_tsvector('english'::regconfig, description), 'B')) STORED,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, project_id, number),
  UNIQUE (org_id, project_id, id, is_subtask),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects,
  -- Status and milestone must belong to the same project as the task.
  FOREIGN KEY (org_id, project_id, status_id) REFERENCES core.workflow_statuses (org_id, project_id, id)
    DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (org_id, project_id, milestone_id) REFERENCES core.milestones (org_id, project_id, id)
    ON DELETE SET NULL (milestone_id) DEFERRABLE INITIALLY IMMEDIATE,
  -- parent_is_subtask is always false, so a parent must be a top-level task in the same project. This keeps
  -- subtasks one level deep under any concurrency, without a trigger.
  CONSTRAINT tasks_parent_top_level FOREIGN KEY (org_id, project_id, parent_id, parent_is_subtask)
    REFERENCES core.tasks (org_id, project_id, id, is_subtask) DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (org_id, assignee_user_id) REFERENCES core.organization_members,
  FOREIGN KEY (org_id, created_by) REFERENCES core.organization_members,
  CONSTRAINT tasks_dates CHECK (due_date >= start_date)
);
-- Not partial, so it also supports the foreign key to workflow_statuses. A separate index for that key made
-- the planner choose it for boards and sort the whole column.
CREATE INDEX tasks_board_idx ON core.tasks (org_id, project_id, status_id, rank, id);
CREATE INDEX tasks_recent_idx ON core.tasks (org_id, project_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX tasks_assignee_idx ON core.tasks (org_id, assignee_user_id, due_date, id)
  WHERE deleted_at IS NULL AND completed_at IS NULL;
CREATE INDEX tasks_due_idx ON core.tasks (org_id, due_date, id)
  WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL;
CREATE INDEX tasks_parent_idx ON core.tasks (org_id, project_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX tasks_milestone_idx ON core.tasks (org_id, project_id, milestone_id) WHERE milestone_id IS NOT NULL;
CREATE INDEX tasks_purge_idx ON core.tasks (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX tasks_search_idx ON core.tasks USING gin (org_id, search);
COMMENT ON TABLE core.tasks IS 'Tasks and subtasks. A subtask is a task with a parent_id.';
COMMENT ON COLUMN core.tasks.rank IS 'Fractional position within a column. Moving a card updates one row. Sorted bytewise.';
COMMENT ON COLUMN core.tasks.priority IS '0 none, 1 low, 2 medium, 3 high, 4 urgent.';

CREATE TABLE core.task_dependencies (
  org_id uuid NOT NULL,
  blocker_task_id uuid NOT NULL,
  blocked_task_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, blocker_task_id, blocked_task_id),
  FOREIGN KEY (org_id, blocker_task_id) REFERENCES core.tasks ON DELETE CASCADE,
  FOREIGN KEY (org_id, blocked_task_id) REFERENCES core.tasks ON DELETE CASCADE,
  FOREIGN KEY (org_id, created_by) REFERENCES core.organization_members,
  CONSTRAINT task_dependencies_not_self CHECK (blocker_task_id <> blocked_task_id)
);
CREATE INDEX task_dependencies_blocked_idx ON core.task_dependencies (org_id, blocked_task_id);
COMMENT ON TABLE core.task_dependencies IS 'Blocker and blocked pairs. May cross projects within an organization. Never forms a cycle.';

-- One organization's dependency changes take turns, so two inserts cannot each complete half of a cycle.
CREATE FUNCTION app.prevent_dependency_cycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('task_dependencies:' || NEW.org_id, 0));
  IF EXISTS (
    WITH RECURSIVE downstream (task_id) AS (
      SELECT NEW.blocked_task_id
      UNION
      SELECT d.blocked_task_id FROM core.task_dependencies d
      JOIN downstream s ON d.org_id = NEW.org_id AND d.blocker_task_id = s.task_id
    )
    SELECT 1 FROM downstream WHERE task_id = NEW.blocker_task_id
  ) THEN
    RAISE EXCEPTION 'this dependency would create a cycle'
      USING ERRCODE = '23514', CONSTRAINT = 'task_dependencies_no_cycle';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER no_cycle BEFORE INSERT OR UPDATE ON core.task_dependencies
  FOR EACH ROW EXECUTE FUNCTION app.prevent_dependency_cycle();

CREATE TABLE core.labels (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
  color text NOT NULL CHECK (color ~ '^#[0-9a-f]{6}$'),
  PRIMARY KEY (org_id, id)
);
CREATE UNIQUE INDEX labels_name_key ON core.labels (org_id, lower(name));
COMMENT ON TABLE core.labels IS 'Labels shared by all projects of an organization.';

CREATE TABLE core.task_labels (
  org_id uuid NOT NULL,
  task_id uuid NOT NULL,
  label_id uuid NOT NULL,
  PRIMARY KEY (org_id, task_id, label_id),
  FOREIGN KEY (org_id, task_id) REFERENCES core.tasks ON DELETE CASCADE,
  FOREIGN KEY (org_id, label_id) REFERENCES core.labels ON DELETE CASCADE
);
CREATE INDEX task_labels_label_idx ON core.task_labels (org_id, label_id);
COMMENT ON TABLE core.task_labels IS 'Labels on a task.';

CREATE TABLE core.task_watchers (
  org_id uuid NOT NULL,
  task_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (org_id, task_id, user_id),
  FOREIGN KEY (org_id, task_id) REFERENCES core.tasks ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members
);
COMMENT ON TABLE core.task_watchers IS 'People notified about changes to a task.';

CREATE TRIGGER touch BEFORE UPDATE ON core.projects FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON core.milestones FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON core.tasks FOR EACH ROW EXECUTE FUNCTION app.touch();

SELECT app.protect_tenant_table(t, 'app_core') FROM unnest(ARRAY[
  'core.projects', 'core.project_counters', 'core.project_members', 'core.project_teams', 'core.milestones',
  'core.workflow_statuses', 'core.tasks', 'core.task_dependencies', 'core.labels', 'core.task_labels',
  'core.task_watchers']::regclass[]) t;

-- No DELETE on projects or tasks: the application can only soft-delete them.
GRANT SELECT, INSERT, UPDATE ON core.projects, core.project_counters, core.tasks TO app_core;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.project_members, core.project_teams, core.milestones,
  core.workflow_statuses, core.task_dependencies, core.labels, core.task_labels, core.task_watchers TO app_core;

-- migrate:down
DROP TABLE core.task_watchers, core.task_labels, core.labels, core.task_dependencies, core.tasks,
  core.workflow_statuses, core.milestones, core.project_teams, core.project_members, core.project_counters, core.projects;
DROP FUNCTION app.prevent_dependency_cycle;
