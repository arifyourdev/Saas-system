-- migrate:up

CREATE TABLE core.daily_project_stats (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  day date NOT NULL,
  tasks_created int NOT NULL DEFAULT 0,
  tasks_completed int NOT NULL DEFAULT 0,
  tasks_open int NOT NULL DEFAULT 0,
  tasks_overdue int NOT NULL DEFAULT 0,
  cycle_seconds_total bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, project_id, day),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE
);
CREATE INDEX daily_project_stats_day_idx ON core.daily_project_stats (org_id, day);
COMMENT ON TABLE core.daily_project_stats IS 'Daily totals per project, recalculated from tasks. Dashboards read this and never scan tasks.';

CREATE TABLE core.daily_member_stats (
  org_id uuid NOT NULL,
  user_id uuid NOT NULL,
  day date NOT NULL,
  tasks_completed int NOT NULL DEFAULT 0,
  comments_added int NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, user_id, day),
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members
);
CREATE INDEX daily_member_stats_day_idx ON core.daily_member_stats (org_id, day);
COMMENT ON TABLE core.daily_member_stats IS 'Daily totals per person. Individual rows are shown only if the organization enables it.';

CREATE TABLE core.saved_reports (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  is_shared boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, created_by) REFERENCES core.organization_members
);
COMMENT ON TABLE core.saved_reports IS 'Custom reports: chosen metrics, filters and grouping. Never contains SQL.';

CREATE TRIGGER touch BEFORE UPDATE ON core.saved_reports FOR EACH ROW EXECUTE FUNCTION app.touch();
SELECT app.protect_tenant_table(t, 'app_core') FROM unnest(ARRAY[
  'core.daily_project_stats', 'core.daily_member_stats', 'core.saved_reports']::regclass[]) t;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.daily_project_stats, core.daily_member_stats, core.saved_reports TO app_core;

-- migrate:down
DROP TABLE core.saved_reports, core.daily_member_stats, core.daily_project_stats;
