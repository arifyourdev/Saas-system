-- migrate:up

CREATE TABLE core.database_clusters (
  key text PRIMARY KEY,
  description text NOT NULL
);
INSERT INTO core.database_clusters VALUES ('primary', 'Shared cluster');
COMMENT ON TABLE core.database_clusters IS 'Where tenants can live. One entry today; a dedicated database for one customer would add another.';

CREATE TABLE core.organizations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  cluster_key text NOT NULL DEFAULT 'primary' REFERENCES core.database_clusters,
  ai_enabled boolean NOT NULL DEFAULT true,
  individual_analytics_enabled boolean NOT NULL DEFAULT false,
  require_mfa boolean NOT NULL DEFAULT false,
  settings jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1
);
CREATE INDEX organizations_cluster_idx ON core.organizations (cluster_key);
CREATE INDEX organizations_purge_idx ON core.organizations (deleted_at) WHERE deleted_at IS NOT NULL;
COMMENT ON TABLE core.organizations IS 'A tenant. Settings that change behaviour are columns; preferences are in the settings document.';

CREATE TABLE core.permissions (
  key text PRIMARY KEY CHECK (key ~ '^[a-z_]+\.[a-z_]+$'),
  scope text NOT NULL CHECK (scope IN ('org', 'project')),
  description text NOT NULL
);
COMMENT ON TABLE core.permissions IS 'Catalogue of permissions, mirrored from constants in code. Changed only by migration.';

CREATE TABLE core.role_templates (
  key text PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('org', 'project')),
  name text NOT NULL,
  description text NOT NULL
);
CREATE TABLE core.role_template_permissions (
  role_key text NOT NULL REFERENCES core.role_templates,
  permission_key text NOT NULL REFERENCES core.permissions,
  PRIMARY KEY (role_key, permission_key)
);
CREATE INDEX role_template_permissions_perm_idx ON core.role_template_permissions (permission_key);
COMMENT ON TABLE core.role_templates IS 'Built-in roles, copied into each new organization.';
COMMENT ON TABLE core.role_template_permissions IS 'Permissions of the built-in roles.';

CREATE TABLE core.roles (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  system_key text REFERENCES core.role_templates,
  scope text NOT NULL CHECK (scope IN ('org', 'project')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, id, scope),
  UNIQUE (org_id, system_key)
);
CREATE UNIQUE INDEX roles_name_key ON core.roles (org_id, scope, lower(name));
COMMENT ON TABLE core.roles IS 'Roles of one organization. Built-in roles have a system_key and cannot be changed by the application.';

CREATE TABLE core.role_permissions (
  org_id uuid NOT NULL,
  role_id uuid NOT NULL,
  permission_key text NOT NULL REFERENCES core.permissions,
  PRIMARY KEY (org_id, role_id, permission_key),
  FOREIGN KEY (org_id, role_id) REFERENCES core.roles ON DELETE CASCADE
);
CREATE INDEX role_permissions_perm_idx ON core.role_permissions (permission_key);
COMMENT ON TABLE core.role_permissions IS 'Permissions granted by a role.';

CREATE TABLE core.organization_members (
  org_id uuid NOT NULL REFERENCES core.organizations,
  user_id uuid NOT NULL REFERENCES identity.users,
  role_id uuid NOT NULL,
  role_scope text NOT NULL GENERATED ALWAYS AS ('org') STORED,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, user_id),
  -- Including the scope means a project role cannot be assigned at organization level.
  FOREIGN KEY (org_id, role_id, role_scope) REFERENCES core.roles (org_id, id, scope),
  CONSTRAINT members_removed_at CHECK ((status = 'removed') = (removed_at IS NOT NULL))
);
CREATE INDEX members_user_idx ON core.organization_members (user_id) WHERE status = 'active';
CREATE INDEX members_role_idx ON core.organization_members (org_id, role_id);
COMMENT ON TABLE core.organization_members IS 'Membership. Kept with status removed, because tasks and history refer to it.';

CREATE TABLE core.teams (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id)
);
CREATE UNIQUE INDEX teams_name_key ON core.teams (org_id, lower(name));
COMMENT ON TABLE core.teams IS 'A named group of members.';

CREATE TABLE core.team_members (
  org_id uuid NOT NULL,
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  is_lead boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, team_id, user_id),
  FOREIGN KEY (org_id, team_id) REFERENCES core.teams ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members
);
CREATE INDEX team_members_user_idx ON core.team_members (org_id, user_id);
COMMENT ON TABLE core.team_members IS 'Members of a team.';

CREATE TABLE core.invitations (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  email text NOT NULL CHECK (length(email) <= 320),
  role_id uuid NOT NULL,
  role_scope text NOT NULL GENERATED ALWAYS AS ('org') STORED,
  token_hash bytea NOT NULL UNIQUE,
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, role_id, role_scope) REFERENCES core.roles (org_id, id, scope),
  FOREIGN KEY (org_id, invited_by) REFERENCES core.organization_members,
  CONSTRAINT invitations_one_outcome CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX invitations_one_pending ON core.invitations (org_id, lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_role_idx ON core.invitations (org_id, role_id);
COMMENT ON TABLE core.invitations IS 'Emailed invitations. Only a hash of the token is stored.';

CREATE TABLE core.support_access_grants (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  operator_user_id uuid NOT NULL REFERENCES identity.users,
  reason text NOT NULL CHECK (length(reason) >= 10),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (org_id, id),
  CONSTRAINT support_access_max_8_hours CHECK (expires_at <= created_at + interval '8 hours')
);
CREATE INDEX support_access_operator_idx ON core.support_access_grants (operator_user_id);
COMMENT ON TABLE core.support_access_grants IS 'Time-limited access for a Super Admin to one organization, visible to the customer.';

CREATE TRIGGER touch BEFORE UPDATE ON core.organizations FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON core.roles FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON core.organization_members FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON core.teams FOR EACH ROW EXECUTE FUNCTION app.touch();

-- Built-in roles are fixed. Only provisioning, which runs as saas_maintenance, may write them.
CREATE FUNCTION app.protect_system_roles() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE is_system boolean;
BEGIN
  IF current_user = 'saas_maintenance' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_TABLE_NAME = 'roles' THEN
    is_system := (TG_OP <> 'INSERT' AND OLD.system_key IS NOT NULL) OR (TG_OP <> 'DELETE' AND NEW.system_key IS NOT NULL);
  ELSE
    SELECT r.system_key IS NOT NULL INTO is_system FROM core.roles r
    WHERE r.org_id = COALESCE(NEW.org_id, OLD.org_id) AND r.id = COALESCE(NEW.role_id, OLD.role_id);
  END IF;
  IF is_system THEN
    RAISE EXCEPTION 'built-in roles cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER protect_system BEFORE INSERT OR UPDATE OR DELETE ON core.roles
  FOR EACH ROW EXECUTE FUNCTION app.protect_system_roles();
CREATE TRIGGER protect_system BEFORE INSERT OR UPDATE OR DELETE ON core.role_permissions
  FOR EACH ROW EXECUTE FUNCTION app.protect_system_roles();

-- An organization must keep an active owner. Checked at commit, so ownership can be handed over in one
-- transaction. The row lock makes two owners leaving at the same moment take turns.
-- Runs as saas_maintenance because it fires at commit, when the caller may be any role.
CREATE FUNCTION app.require_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE org_deleted boolean;
BEGIN
  SELECT o.deleted_at IS NOT NULL INTO org_deleted FROM core.organizations o WHERE o.id = OLD.org_id FOR NO KEY UPDATE;
  IF org_deleted OR NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM core.organization_members m JOIN core.roles r ON r.org_id = m.org_id AND r.id = m.role_id
    WHERE m.org_id = OLD.org_id AND m.status = 'active' AND r.system_key = 'owner'
  ) THEN
    RAISE EXCEPTION 'an organization must have an active owner'
      USING ERRCODE = '23514', CONSTRAINT = 'organization_requires_owner';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER require_owner AFTER UPDATE OF role_id, status OR DELETE ON core.organization_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status = 'active') EXECUTE FUNCTION app.require_owner();
ALTER FUNCTION app.require_owner() OWNER TO saas_maintenance;

SELECT app.protect_tenant_table(t, 'app_core') FROM unnest(ARRAY[
  'core.roles', 'core.role_permissions', 'core.organization_members', 'core.teams', 'core.team_members',
  'core.invitations', 'core.support_access_grants']::regclass[]) t;

ALTER TABLE core.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON core.organizations TO app_core
  USING (id = (SELECT app.current_org_id())) WITH CHECK (id = (SELECT app.current_org_id()));
CREATE POLICY maintenance ON core.organizations TO saas_maintenance USING (true) WITH CHECK (true);
CREATE POLICY system_list ON core.organizations FOR SELECT TO app_system USING (true);

-- The organization switcher runs before a tenant is chosen: with a user and no organization set, people see
-- their own memberships and nothing else.
CREATE POLICY own_memberships ON core.organization_members FOR SELECT TO app_core
  USING ((SELECT app.current_org_id()) IS NULL AND user_id = (SELECT app.current_user_id()) AND status = 'active');
CREATE POLICY own_organizations ON core.organizations FOR SELECT TO app_core
  USING ((SELECT app.current_org_id()) IS NULL AND EXISTS (
    SELECT 1 FROM core.organization_members m
    WHERE m.org_id = organizations.id AND m.user_id = (SELECT app.current_user_id())));
CREATE POLICY colleagues ON identity.users FOR SELECT TO app_core
  USING (EXISTS (SELECT 1 FROM core.organization_members m WHERE m.user_id = users.id));

GRANT SELECT, INSERT, UPDATE ON core.organizations, core.organization_members TO app_core;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.roles, core.role_permissions, core.teams, core.team_members,
  core.invitations TO app_core;
GRANT SELECT, INSERT, UPDATE ON core.support_access_grants TO app_core;
GRANT SELECT ON core.permissions, core.role_templates, core.role_template_permissions TO app_core, saas_maintenance;
GRANT SELECT (id, status, cluster_key, ai_enabled, deleted_at) ON core.organizations TO app_system;
GRANT SELECT, UPDATE, DELETE ON core.organizations TO saas_maintenance;

-- migrate:down
DROP POLICY colleagues ON identity.users;
DROP TABLE core.support_access_grants, core.invitations, core.team_members, core.teams, core.organization_members,
  core.role_permissions, core.roles, core.role_template_permissions, core.role_templates, core.permissions,
  core.organizations, core.database_clusters CASCADE;
DROP FUNCTION app.require_owner, app.protect_system_roles;
