-- Variant for managed Postgres: no BYPASSRLS attribute, just a role-specific policy.
ALTER ROLE search_owner NOBYPASSRLS;
CREATE POLICY search_read ON task FOR SELECT TO search_owner USING (true);
DROP POLICY t ON task;
CREATE POLICY t ON task TO app
  USING (org_id=(SELECT NULLIF(current_setting('app.org_id',true),'')::uuid))
  WITH CHECK (org_id=(SELECT NULLIF(current_setting('app.org_id',true),'')::uuid));
