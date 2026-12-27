CREATE EXTENSION vector; CREATE EXTENSION btree_gin;
CREATE ROLE app LOGIN PASSWORD 'app' NOBYPASSRLS;
CREATE TABLE org(id uuid PRIMARY KEY, n int UNIQUE);
INSERT INTO org SELECT uuidv7(), g FROM generate_series(1,200) g;
CREATE TABLE task(id uuid NOT NULL DEFAULT uuidv7(), org_id uuid NOT NULL REFERENCES org, status int, title text,
 tsv tsvector GENERATED ALWAYS AS (to_tsvector('english',title)) STORED, PRIMARY KEY(org_id,id));
-- org 1 is a whale: 100k rows; the other 199 have 500 each
INSERT INTO task(org_id,status,title) SELECT (SELECT id FROM org WHERE n=1), g%5, 'task '||md5(g::text)||CASE WHEN g%1000=0 THEN ' kraken' ELSE '' END FROM generate_series(1,100000) g;
INSERT INTO task(org_id,status,title) SELECT o.id, g%5, 'task '||md5(g::text)||CASE WHEN g%50=0 THEN ' kraken' ELSE '' END FROM org o, generate_series(1,500) g WHERE o.n>1;
CREATE INDEX task_status ON task(org_id,status,id);
CREATE INDEX task_tsv ON task USING gin(tsv);
CREATE INDEX task_org_tsv ON task USING gin(org_id,tsv);
ALTER TABLE task ENABLE ROW LEVEL SECURITY; ALTER TABLE task FORCE ROW LEVEL SECURITY;
CREATE POLICY t ON task USING (org_id=(SELECT NULLIF(current_setting('app.org_id',true),'')::uuid)) WITH CHECK (org_id=(SELECT NULLIF(current_setting('app.org_id',true),'')::uuid));
GRANT SELECT ON org TO app; GRANT SELECT,INSERT,UPDATE,DELETE ON task TO app;
-- narrow search function: owner bypasses RLS, so the org predicate comes from the same setting inside the function
CREATE ROLE search_owner NOLOGIN BYPASSRLS; GRANT SELECT ON task TO search_owner;
CREATE FUNCTION search_task_ids(q text, lim int) RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS
$$ SELECT t.id FROM public.task t WHERE t.org_id=(SELECT NULLIF(current_setting('app.org_id',true),'')::uuid) AND t.tsv @@ websearch_to_tsquery('english',q) LIMIT lim $$;
ALTER FUNCTION search_task_ids OWNER TO search_owner; REVOKE ALL ON FUNCTION search_task_ids FROM PUBLIC; GRANT EXECUTE ON FUNCTION search_task_ids TO app;
VACUUM ANALYZE;
