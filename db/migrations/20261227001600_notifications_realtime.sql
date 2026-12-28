-- migrate:up

-- What a notification is about. Reading joins these, so a renamed task shows its new name and one that the
-- recipient can no longer open disappears.
ALTER TABLE core.notifications
  ADD COLUMN project_id uuid,
  ADD COLUMN task_id uuid,
  ADD COLUMN actor_user_id uuid REFERENCES identity.users,
  ADD COLUMN in_app boolean NOT NULL DEFAULT true,
  ADD COLUMN email boolean NOT NULL DEFAULT false,
  ADD COLUMN email_event_id uuid,
  ADD FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE,
  ADD FOREIGN KEY (org_id, task_id) REFERENCES core.tasks ON DELETE CASCADE;
COMMENT ON COLUMN core.notifications.data IS 'The rest: IDs, and a status by its name at that moment. No text that people wrote.';
COMMENT ON COLUMN core.notifications.in_app IS 'False for someone who only wants the email.';
COMMENT ON COLUMN core.notifications.email_event_id IS
  'The event whose email includes this one. Set before sending, so two jobs never send the same notification.';
CREATE INDEX notifications_project_idx ON core.notifications (org_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX notifications_task_idx ON core.notifications (org_id, task_id) WHERE task_id IS NOT NULL;
-- For the nightly clean-up only. Rows arrive in order of time, so this very small kind of index is enough.
CREATE INDEX notifications_age_idx ON core.notifications USING brin (created_at);

-- "What happened to this project?"
CREATE INDEX audit_logs_target_idx ON core.audit_logs (org_id, target_id, occurred_at DESC);

GRANT USAGE ON SCHEMA identity TO saas_definer;
GRANT SELECT (id, user_id, mfa_verified_at, expires_at, revoked_at) ON identity.sessions TO saas_definer;
GRANT SELECT (id, status) ON identity.users TO saas_definer;
CREATE POLICY definer_read ON identity.users FOR SELECT TO saas_definer USING (true);

SET LOCAL ROLE saas_definer;
-- Which of these sessions still exist, and whose they are. The realtime process keeps connections open for
-- hours and has no other access to sessions.
CREATE FUNCTION app.live_sessions(p_ids uuid[])
RETURNS TABLE (session_id uuid, user_id uuid, mfa boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT s.id, s.user_id, s.mfa_verified_at IS NOT NULL FROM identity.sessions s
  JOIN identity.users u ON u.id = s.user_id AND u.status = 'active'
  WHERE s.id = ANY (p_ids) AND s.revoked_at IS NULL AND s.expires_at > now()
$$;
REVOKE ALL ON FUNCTION app.live_sessions(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.live_sessions(uuid[]) TO app_core;

SET LOCAL ROLE saas_maintenance;
-- Run repeatedly until it returns 0.
CREATE FUNCTION app.delete_old_notifications(p_batch int DEFAULT 1000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE n int;
BEGIN
  DELETE FROM core.notifications d WHERE (d.org_id, d.id) IN (
    SELECT x.org_id, x.id FROM core.notifications x
    WHERE x.created_at < now() - interval '90 days' LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app.delete_old_notifications(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_old_notifications(int) TO app_system;
RESET ROLE;

-- migrate:down
DROP FUNCTION app.delete_old_notifications, app.live_sessions;
DROP POLICY definer_read ON identity.users;
REVOKE SELECT (id, status) ON identity.users FROM saas_definer;
REVOKE SELECT (id, user_id, mfa_verified_at, expires_at, revoked_at) ON identity.sessions FROM saas_definer;
REVOKE USAGE ON SCHEMA identity FROM saas_definer;
DROP INDEX core.audit_logs_target_idx;
ALTER TABLE core.notifications
  DROP COLUMN project_id, DROP COLUMN task_id, DROP COLUMN actor_user_id,
  DROP COLUMN in_app, DROP COLUMN email, DROP COLUMN email_event_id;
DROP INDEX core.notifications_age_idx;
COMMENT ON COLUMN core.notifications.data IS NULL;
