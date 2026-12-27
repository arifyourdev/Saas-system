-- migrate:up

COMMENT ON COLUMN core.attachments.object_purged_at IS
  'When the file itself was deleted from storage. The row can only be deleted after this.';
COMMENT ON TABLE core.usage_counters IS
  'Usage against limits that cannot be counted from other rows. AI credits are reserved, then settled.';

-- Storage in use is counted from the files themselves, so it cannot drift. This answers it without reading the table.
CREATE INDEX attachments_stored_idx ON core.attachments (org_id) INCLUDE (size_bytes) WHERE object_purged_at IS NULL;
-- Everything someone was given, finished work included. tasks_assignee_idx holds only open work, by due date.
CREATE INDEX tasks_assigned_idx ON core.tasks (org_id, assignee_user_id, id) WHERE deleted_at IS NULL;
-- What the hourly job below looks for.
CREATE INDEX attachments_unfinished_idx ON core.attachments (created_at)
  WHERE object_purged_at IS NULL AND scan_status <> 'clean';

SET LOCAL ROLE saas_maintenance;

-- Tasks whose 30 days are over: their own, or those of their project. Deleting a project then changes one row,
-- not one for each of its tasks.
CREATE FUNCTION app.expired_tasks() RETURNS TABLE (org_id uuid, project_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT t.org_id, t.project_id, t.id FROM core.tasks t WHERE t.deleted_at < now() - interval '30 days'
  UNION
  SELECT t.org_id, t.project_id, t.id FROM core.projects p
  JOIN core.tasks t ON t.org_id = p.org_id AND t.project_id = p.id
  WHERE p.deleted_at < now() - interval '30 days'
$$;

CREATE OR REPLACE FUNCTION app.purge_soft_deleted(p_batch int DEFAULT 1000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE cutoff timestamptz := now() - interval '30 days'; n int; total int := 0;
BEGIN
  DELETE FROM core.attachments a WHERE (a.org_id, a.id) IN (
    SELECT x.org_id, x.id FROM core.attachments x
    WHERE x.deleted_at < cutoff AND x.object_purged_at IS NOT NULL LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.attachments a WHERE (a.org_id, a.id) IN (
    SELECT x.org_id, x.id FROM app.expired_tasks() t
    JOIN core.attachments x ON x.org_id = t.org_id AND x.task_id = t.id
    WHERE x.object_purged_at IS NOT NULL LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.comments c WHERE (c.org_id, c.id) IN (
    SELECT x.org_id, x.id FROM core.comments x WHERE x.deleted_at < cutoff LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  WITH gone AS (
    DELETE FROM core.tasks t WHERE (t.org_id, t.id) IN (
      SELECT x.org_id, x.id FROM app.expired_tasks() x
      WHERE NOT EXISTS (SELECT 1 FROM core.attachments a WHERE a.org_id = x.org_id AND a.task_id = x.id)
        AND NOT EXISTS (SELECT 1 FROM core.tasks s
                        WHERE s.org_id = x.org_id AND s.project_id = x.project_id AND s.parent_id = x.id)
      LIMIT p_batch)
    RETURNING t.org_id, t.id
  ), history AS (
    -- It quotes old titles, so it goes with the task.
    DELETE FROM core.task_activity h USING gone g WHERE h.org_id = g.org_id AND h.task_id = g.id
  )
  SELECT count(*) INTO n FROM gone;
  total := total + n;
  DELETE FROM core.projects p WHERE (p.org_id, p.id) IN (
    SELECT x.org_id, x.id FROM core.projects x WHERE x.deleted_at < cutoff
      AND NOT EXISTS (SELECT 1 FROM core.tasks t WHERE t.org_id = x.org_id AND t.project_id = x.id)
    LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM ai.conversations c WHERE (c.org_id, c.id) IN (
    SELECT x.org_id, x.id FROM ai.conversations x WHERE x.deleted_at < cutoff LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  RETURN total;
END $$;

-- Asks the worker to delete files from storage that nothing needs any more. Returns how many. A file stays due
-- until the worker has confirmed its deletion, so one that failed is asked for again in the next hour.
CREATE FUNCTION app.request_file_deletions(p_limit int DEFAULT 5000) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH candidates AS (
    -- Removed by a person. This happens at once, and is repeated here if that failed.
    SELECT a.org_id, a.id, false AS unfinished FROM core.attachments a
    WHERE a.object_purged_at IS NULL AND a.deleted_at < now() - interval '1 hour'
    UNION
    -- Never finished uploading, or could not be scanned.
    SELECT a.org_id, a.id, a.scan_status = 'pending' FROM core.attachments a
    WHERE a.object_purged_at IS NULL AND a.scan_status <> 'clean' AND a.created_at < now() - interval '1 day'
    UNION
    SELECT a.org_id, a.id, false FROM app.expired_tasks() t
    JOIN core.attachments a ON a.org_id = t.org_id AND a.task_id = t.id WHERE a.object_purged_at IS NULL
    UNION
    SELECT a.org_id, a.id, false FROM core.organizations o JOIN core.attachments a ON a.org_id = o.id
    WHERE o.deleted_at < now() - interval '30 days' AND a.object_purged_at IS NULL
  ), due AS (
    SELECT c.org_id, c.id, bool_and(c.unfinished) AS unfinished FROM candidates c GROUP BY 1, 2 LIMIT p_limit
  ), asked AS (
    INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload)
      SELECT d.org_id, 'file.deletion_due', d.id, jsonb_build_object('unfinished', d.unfinished) FROM due d RETURNING 1
  )
  SELECT count(*)::int FROM asked
$$;

REVOKE ALL ON FUNCTION app.expired_tasks(), app.request_file_deletions(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_file_deletions(int) TO app_system;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE saas_maintenance;
CREATE OR REPLACE FUNCTION app.purge_soft_deleted(p_batch int DEFAULT 1000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE cutoff timestamptz := now() - interval '30 days'; n int; total int := 0;
BEGIN
  DELETE FROM core.attachments a WHERE (a.org_id, a.id) IN (
    SELECT x.org_id, x.id FROM core.attachments x
    WHERE x.deleted_at < cutoff AND x.object_purged_at IS NOT NULL LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.comments c WHERE (c.org_id, c.id) IN (
    SELECT x.org_id, x.id FROM core.comments x WHERE x.deleted_at < cutoff LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.tasks t WHERE (t.org_id, t.id) IN (
    SELECT x.org_id, x.id FROM core.tasks x WHERE x.deleted_at < cutoff
      AND NOT EXISTS (SELECT 1 FROM core.attachments a WHERE a.org_id = x.org_id AND a.task_id = x.id)
      AND NOT EXISTS (SELECT 1 FROM core.tasks s
                      WHERE s.org_id = x.org_id AND s.project_id = x.project_id AND s.parent_id = x.id)
    LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM core.projects p WHERE (p.org_id, p.id) IN (
    SELECT x.org_id, x.id FROM core.projects x WHERE x.deleted_at < cutoff
      AND NOT EXISTS (SELECT 1 FROM core.tasks t WHERE t.org_id = x.org_id AND t.project_id = x.id)
    LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM ai.conversations c WHERE (c.org_id, c.id) IN (
    SELECT x.org_id, x.id FROM ai.conversations x WHERE x.deleted_at < cutoff LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  RETURN total;
END $$;
DROP FUNCTION app.request_file_deletions, app.expired_tasks;
RESET ROLE;
DROP INDEX core.attachments_unfinished_idx, core.attachments_stored_idx, core.tasks_assigned_idx;
COMMENT ON TABLE core.usage_counters IS
  'Usage against limits. Running totals such as storage use the period -infinity. AI credits are reserved, then settled.';
COMMENT ON COLUMN core.attachments.object_purged_at IS NULL;
