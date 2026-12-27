-- migrate:up

CREATE TABLE core.comments (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  task_id uuid NOT NULL,
  author_user_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  edited_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, task_id, id),
  FOREIGN KEY (org_id, task_id) REFERENCES core.tasks ON DELETE CASCADE,
  FOREIGN KEY (org_id, author_user_id) REFERENCES core.organization_members
);
CREATE INDEX comments_purge_idx ON core.comments (deleted_at) WHERE deleted_at IS NOT NULL;
COMMENT ON TABLE core.comments IS 'Comments on a task, in Markdown. IDs are time-ordered, so sorting by id is sorting by creation.';

CREATE TABLE core.comment_mentions (
  org_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (org_id, comment_id, user_id),
  FOREIGN KEY (org_id, comment_id) REFERENCES core.comments ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members
);
COMMENT ON TABLE core.comment_mentions IS 'People mentioned in a comment.';

CREATE TABLE core.attachments (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  task_id uuid NOT NULL,
  comment_id uuid,
  uploaded_by uuid NOT NULL,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 104857600),
  storage_key text NOT NULL UNIQUE,
  sha256 bytea CHECK (length(sha256) = 32),
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'infected', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  object_purged_at timestamptz,
  PRIMARY KEY (org_id, id),
  -- No cascade: losing this row before the S3 object is deleted would orphan the file forever.
  FOREIGN KEY (org_id, task_id) REFERENCES core.tasks,
  FOREIGN KEY (org_id, task_id, comment_id) REFERENCES core.comments (org_id, task_id, id)
    ON DELETE SET NULL (comment_id),
  FOREIGN KEY (org_id, uploaded_by) REFERENCES core.organization_members,
  -- Files are stored under the tenant's own prefix.
  CONSTRAINT attachments_key_prefix CHECK (storage_key LIKE 'org/' || org_id || '/%')
);
CREATE INDEX attachments_task_idx ON core.attachments (org_id, task_id, comment_id);
CREATE INDEX attachments_purge_idx ON core.attachments (deleted_at) WHERE deleted_at IS NOT NULL;
COMMENT ON TABLE core.attachments IS 'Files stored in S3. Downloadable only once scan_status is clean.';

CREATE TABLE core.task_activity (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  actor_user_id uuid,
  actor_type text NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai', 'system')),
  action text NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (org_id, id, occurred_at),
  FOREIGN KEY (org_id, actor_user_id) REFERENCES core.organization_members,
  CONSTRAINT task_activity_actor CHECK (actor_type = 'system' OR actor_user_id IS NOT NULL)
) PARTITION BY RANGE (occurred_at);
CREATE TABLE core.task_activity_default PARTITION OF core.task_activity DEFAULT;
CREATE INDEX task_activity_task_idx ON core.task_activity (org_id, task_id, occurred_at DESC);
CREATE INDEX task_activity_project_idx ON core.task_activity (org_id, project_id, occurred_at DESC);
COMMENT ON TABLE core.task_activity IS 'What changed on a task, for people to read. Partitioned by month and append-only. An AI entry names the person who approved it.';

CREATE TABLE core.notifications (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  recipient_user_id uuid NOT NULL,
  type text NOT NULL,
  dedupe_key text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  PRIMARY KEY (org_id, id),
  -- A redelivered event cannot notify someone twice.
  UNIQUE (org_id, recipient_user_id, dedupe_key),
  FOREIGN KEY (org_id, recipient_user_id) REFERENCES core.organization_members
);
CREATE INDEX notifications_feed_idx ON core.notifications (org_id, recipient_user_id, id DESC);
CREATE INDEX notifications_unread_idx ON core.notifications (org_id, recipient_user_id) WHERE read_at IS NULL;
COMMENT ON TABLE core.notifications IS 'In-app notifications. Removed after 90 days.';

CREATE TABLE core.notification_preferences (
  org_id uuid NOT NULL,
  user_id uuid NOT NULL,
  type text NOT NULL,
  in_app boolean NOT NULL DEFAULT true,
  email boolean NOT NULL DEFAULT true,
  PRIMARY KEY (org_id, user_id, type),
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members
);
COMMENT ON TABLE core.notification_preferences IS 'Choices that differ from the default. No row means the default applies.';

CREATE TRIGGER touch BEFORE UPDATE ON core.comments FOR EACH ROW EXECUTE FUNCTION app.touch();

SELECT app.protect_tenant_table(t, 'app_core') FROM unnest(ARRAY[
  'core.comments', 'core.comment_mentions', 'core.attachments', 'core.task_activity', 'core.notifications',
  'core.notification_preferences']::regclass[]) t;

GRANT SELECT, INSERT, UPDATE ON core.comments, core.attachments TO app_core;
GRANT SELECT, INSERT ON core.task_activity TO app_core;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.comment_mentions, core.notifications, core.notification_preferences TO app_core;

-- migrate:down
DROP TABLE core.notification_preferences, core.notifications, core.task_activity, core.attachments,
  core.comment_mentions, core.comments;
