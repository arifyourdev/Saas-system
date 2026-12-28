-- With a 100,000-task tenant loaded, the main queries must use the index designed for them.
\o /dev/null
\set big_tasks 100000
\set small_orgs 100
\set small_tasks 200
\i /db/seed/volume.sql
\o
SET search_path = core, extensions;
\i /db/tools/queries.sql
CREATE FUNCTION test.plan(stmt text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE line text; out text := '';
BEGIN FOR line IN EXECUTE 'EXPLAIN (COSTS OFF) ' || stmt LOOP out := out || line || E'\n'; END LOOP; RETURN out; END $$;
BEGIN; SET LOCAL ROLE app_core;
SELECT set_config('app.org_id', org::text, true), set_config('app.user_id', usr::text, true) FROM hot \g /dev/null
SELECT test.ok(test.plan(sql) ~ index_name AND test.plan(sql) !~ 'Seq Scan on tasks', name || ' uses ' || index_name) FROM key_queries ORDER BY n;
-- Reading in index order is what keeps lists fast as they grow. A Sort means the index no longer matches.
SELECT test.ok(test.plan(sql) !~ 'Sort', name || ' needs no sort') FROM key_queries WHERE n <= 4 OR n >= 7 ORDER BY n;
ROLLBACK;
