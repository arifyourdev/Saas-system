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
-- The board keeps its plan (see prepared.ts), so the plan must be right before the project is known.
SET LOCAL plan_cache_mode = force_generic_plan;
PREPARE board (uuid, uuid, int) AS SELECT top.id FROM core.workflow_statuses s CROSS JOIN LATERAL (
  SELECT id FROM core.tasks WHERE org_id = $1 AND project_id = $2 AND status_id = s.id AND deleted_at IS NULL ORDER BY rank, id LIMIT $3
) top WHERE s.org_id = $1 AND s.project_id = $2;
SELECT test.ok(plan ~ 'tasks_board_idx' AND plan !~ 'Sort', 'a kept plan reads the board in index order')
  FROM hot, test.plan(format('EXECUTE board (%L, %L, 51)', org, prj)) plan;
ROLLBACK;
