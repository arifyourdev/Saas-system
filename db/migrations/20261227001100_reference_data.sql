-- migrate:up

INSERT INTO core.permissions (key, scope, description) VALUES
  ('org.read', 'org', 'See the organization and its members'),
  ('org.update', 'org', 'Change organization settings'),
  ('org.delete', 'org', 'Close the organization'),
  ('member.invite', 'org', 'Invite people'),
  ('member.update', 'org', 'Change a member''s role or suspend them'),
  ('member.remove', 'org', 'Remove members'),
  ('role.manage', 'org', 'Create and edit custom roles'),
  ('team.manage', 'org', 'Create and edit teams'),
  ('billing.read', 'org', 'See plan, invoices and payments'),
  ('billing.manage', 'org', 'Change plan and payment method'),
  ('audit.read', 'org', 'Read the audit log and security alerts'),
  ('security.manage', 'org', 'Resolve alerts and set security policy'),
  ('analytics.read', 'org', 'See organization reports'),
  ('analytics.read_individual', 'org', 'See figures for individual people, if enabled'),
  ('ai.use', 'org', 'Use AI features'),
  ('ai.manage', 'org', 'Manage AI settings and preferences'),
  ('label.manage', 'org', 'Create and edit labels'),
  ('project.create', 'org', 'Create projects'),
  ('project.read_open', 'org', 'See projects that are open to the organization'),
  ('project.manage_all', 'org', 'Full access to every project, including private ones'),
  ('project.read', 'project', 'See the project'),
  ('project.update', 'project', 'Change project details'),
  ('project.delete', 'project', 'Delete the project'),
  ('project.manage_members', 'project', 'Add and remove project members'),
  ('workflow.manage', 'project', 'Change board columns'),
  ('milestone.manage', 'project', 'Create and edit milestones'),
  ('task.create', 'project', 'Create tasks'),
  ('task.update', 'project', 'Edit and move tasks'),
  ('task.assign', 'project', 'Assign tasks to other people'),
  ('task.delete', 'project', 'Delete tasks'),
  ('comment.create', 'project', 'Comment on tasks'),
  ('comment.moderate', 'project', 'Delete other people''s comments'),
  ('attachment.create', 'project', 'Upload files'),
  ('report.read', 'project', 'See project reports');

INSERT INTO core.role_templates (key, scope, name, description) VALUES
  ('owner', 'org', 'Owner', 'Everything, including billing and closing the organization'),
  ('admin', 'org', 'Admin', 'Everything except billing changes and closing the organization'),
  ('member', 'org', 'Member', 'Works in projects they belong to and sees open projects'),
  ('viewer', 'org', 'Viewer', 'Reads open projects and reports'),
  ('project_manager', 'project', 'Project Manager', 'Full control of one project'),
  ('team_lead', 'project', 'Team Lead', 'Plans and assigns work in one project'),
  ('developer', 'project', 'Developer', 'Works on tasks in one project'),
  ('project_viewer', 'project', 'Viewer', 'Reads one project');

INSERT INTO core.role_template_permissions (role_key, permission_key)
SELECT 'owner', key FROM core.permissions WHERE scope = 'org'
UNION ALL SELECT 'admin', key FROM core.permissions WHERE scope = 'org' AND key NOT IN ('org.delete', 'billing.manage')
UNION ALL SELECT 'member', unnest(ARRAY['org.read', 'project.create', 'project.read_open', 'ai.use'])
UNION ALL SELECT 'viewer', unnest(ARRAY['org.read', 'project.read_open', 'analytics.read'])
UNION ALL SELECT 'project_manager', key FROM core.permissions WHERE scope = 'project'
UNION ALL SELECT 'team_lead', key FROM core.permissions WHERE scope = 'project'
  AND key NOT IN ('project.update', 'project.delete', 'project.manage_members')
UNION ALL SELECT 'developer', unnest(ARRAY['project.read', 'task.create', 'task.update', 'task.assign',
  'comment.create', 'attachment.create', 'report.read'])
UNION ALL SELECT 'project_viewer', unnest(ARRAY['project.read', 'report.read']);

INSERT INTO core.plans (key, name, position) VALUES ('free', 'Free', 1), ('pro', 'Pro', 2), ('enterprise', 'Enterprise', 3);

-- Starting values. AI credits are provisional until Milestone 10 measures real cost.
INSERT INTO core.plan_limits (plan_key, metric, max_value) VALUES
  ('free', 'seats', 5), ('free', 'projects', 3), ('free', 'storage_bytes', 1073741824),
  ('free', 'api_requests_per_minute', 120), ('free', 'ai_credits_per_month', 50),
  ('pro', 'seats', 200), ('pro', 'projects', NULL), ('pro', 'storage_bytes', 107374182400),
  ('pro', 'api_requests_per_minute', 600), ('pro', 'ai_credits_per_month', 2000),
  ('enterprise', 'seats', NULL), ('enterprise', 'projects', NULL), ('enterprise', 'storage_bytes', NULL),
  ('enterprise', 'api_requests_per_minute', 3000), ('enterprise', 'ai_credits_per_month', 20000);

INSERT INTO ai.model_prices VALUES ('claude-opus-5-6', '2026-12-01', 4000000, 20000000, 200000, 5000000);

-- migrate:down
DELETE FROM ai.model_prices;
DELETE FROM core.plan_limits;
DELETE FROM core.plans;
DELETE FROM core.role_template_permissions;
DELETE FROM core.role_templates;
DELETE FROM core.permissions;
