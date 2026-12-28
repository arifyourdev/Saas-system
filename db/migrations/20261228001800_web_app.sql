-- migrate:up

-- Someone who proved that an address is theirs may see what it was invited to, without the emailed link.
CREATE INDEX invitations_address_idx ON core.invitations (lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

SET LOCAL ROLE saas_maintenance;
-- Looks past row-level security, so it filters by the verified address of the current user itself. Returns no more
-- than the holder of the link sees.
CREATE FUNCTION app.my_invitations()
RETURNS TABLE (org_id uuid, invitation_id uuid, organization_name text, invited_by text, role_name text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT i.org_id, i.id, o.name, inviter.display_name, r.name, i.expires_at
  FROM identity.users me
  JOIN core.invitations i ON lower(i.email) = lower(me.email)
  JOIN core.organizations o ON o.id = i.org_id AND o.status = 'active' AND o.deleted_at IS NULL
  JOIN core.roles r ON r.org_id = i.org_id AND r.id = i.role_id
  JOIN identity.users inviter ON inviter.id = i.invited_by
  WHERE me.id = app.current_user_id() AND me.email_verified_at IS NOT NULL
    AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  ORDER BY i.created_at DESC
  LIMIT 50
$$;

-- One event for each open task that is due tomorrow, in the morning of the organization's own time zone. The ID is
-- made from the task, the date and the person, so running again within those hours adds nothing. That covers a worker
-- that was down at eight.
CREATE FUNCTION app.request_due_reminders(p_now timestamptz DEFAULT now()) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH local AS (
    -- A name that PostgreSQL does not know would stop the reminders of everyone, so it counts as UTC.
    SELECT o.id AS org_id, p_now AT TIME ZONE COALESCE(z.name, 'UTC') AS clock
    FROM core.organizations o LEFT JOIN pg_timezone_names z ON z.name = o.settings->>'timezone'
    WHERE o.status = 'active' AND o.deleted_at IS NULL
  ), added AS (
    INSERT INTO core.outbox_events (id, org_id, type, aggregate_id, payload)
      SELECT overlay(overlay(md5('task.due_soon:' || t.id || t.due_date || t.assignee_user_id) PLACING '8' FROM 13)
                     PLACING '8' FROM 17)::uuid, -- version 8, for IDs made in one's own way
        t.org_id, 'task.due_soon', t.id, jsonb_build_object('dueDate', t.due_date)
      FROM local l
      JOIN core.tasks t ON t.org_id = l.org_id AND t.due_date = l.clock::date + 1
      JOIN core.projects p ON p.org_id = t.org_id AND p.id = t.project_id
      WHERE extract(hour FROM l.clock) BETWEEN 8 AND 10
        AND t.completed_at IS NULL AND t.deleted_at IS NULL AND t.assignee_user_id IS NOT NULL
        AND p.archived_at IS NULL AND p.deleted_at IS NULL
      ON CONFLICT (id) DO NOTHING
      RETURNING 1
  )
  SELECT count(*)::int FROM added
$$;
REVOKE ALL ON FUNCTION app.my_invitations(), app.request_due_reminders(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_invitations() TO app_core;
GRANT EXECUTE ON FUNCTION app.request_due_reminders(timestamptz) TO app_system;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE saas_maintenance;
DROP FUNCTION app.request_due_reminders, app.my_invitations;
RESET ROLE;
DROP INDEX core.invitations_address_idx;
