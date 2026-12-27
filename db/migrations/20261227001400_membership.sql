-- migrate:up

-- Someone accepting an invitation is not a colleague yet, but must be able to read their own address.
CREATE POLICY self ON identity.users FOR SELECT TO app_core USING (id = (SELECT app.current_user_id()));

-- A membership row outlives the membership, because history refers to it. What it gave access to must not, or
-- someone invited back months later would find their old private projects open again.
CREATE FUNCTION app.end_member_access() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  DELETE FROM core.team_members t WHERE t.org_id = NEW.org_id AND t.user_id = NEW.user_id;
  DELETE FROM core.project_members p WHERE p.org_id = NEW.org_id AND p.user_id = NEW.user_id;
  RETURN NULL;
END $$;
CREATE TRIGGER end_access AFTER UPDATE OF status ON core.organization_members
  FOR EACH ROW WHEN (NEW.status = 'removed' AND OLD.status <> 'removed') EXECUTE FUNCTION app.end_member_access();

-- Also finds accepted invitations now, so that accepting again after a lost answer can succeed. Callers check
-- which of the two they have.
SET LOCAL ROLE saas_definer;
CREATE OR REPLACE FUNCTION app.find_invitation(p_token_hash bytea)
RETURNS TABLE (org_id uuid, invitation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT i.org_id, i.id FROM core.invitations i
  WHERE i.token_hash = p_token_hash AND i.revoked_at IS NULL AND (i.accepted_at IS NOT NULL OR i.expires_at > now())
$$;
RESET ROLE;

SET LOCAL ROLE saas_maintenance;
-- How many open organizations the current user owns. A number only, so it reveals nothing about any of them.
CREATE FUNCTION app.count_owned_organizations() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT count(*)::int FROM core.organization_members m
  JOIN core.roles r ON r.org_id = m.org_id AND r.id = m.role_id AND r.system_key = 'owner'
  JOIN core.organizations o ON o.id = m.org_id AND o.deleted_at IS NULL
  WHERE m.user_id = app.current_user_id() AND m.status = 'active'
$$;

-- Closed for more than 30 days, and no file left in storage that only our rows still point to.
CREATE FUNCTION app.organizations_to_purge() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT o.id FROM core.organizations o
  WHERE o.deleted_at < now() - interval '30 days'
    AND NOT EXISTS (SELECT 1 FROM core.attachments a WHERE a.org_id = o.id AND a.object_purged_at IS NULL)
$$;

-- Invitations hold addresses of people who may never have joined. Run repeatedly until it returns 0.
CREATE FUNCTION app.delete_old_invitations(p_batch int DEFAULT 1000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE n int;
BEGIN
  DELETE FROM core.invitations i WHERE (i.org_id, i.id) IN (
    SELECT x.org_id, x.id FROM core.invitations x
    WHERE COALESCE(x.accepted_at, x.revoked_at, x.expires_at) < now() - interval '90 days' LIMIT p_batch);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION app.count_owned_organizations(), app.organizations_to_purge(),
  app.delete_old_invitations(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.count_owned_organizations() TO app_core;
GRANT EXECUTE ON FUNCTION app.organizations_to_purge(), app.delete_old_invitations(int) TO app_system;
RESET ROLE;

-- migrate:down
DROP FUNCTION app.delete_old_invitations, app.organizations_to_purge, app.count_owned_organizations;
SET LOCAL ROLE saas_definer;
CREATE OR REPLACE FUNCTION app.find_invitation(p_token_hash bytea)
RETURNS TABLE (org_id uuid, invitation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT i.org_id, i.id FROM core.invitations i
  WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;
RESET ROLE;
DROP TRIGGER end_access ON core.organization_members;
DROP FUNCTION app.end_member_access;
DROP POLICY self ON identity.users;
