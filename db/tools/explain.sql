-- Runs the key queries as the application would and prints their plans. Load db/seed/volume.sql first.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
SET search_path = core, extensions;
\i queries.sql
BEGIN; SET LOCAL ROLE app_core;
SELECT set_config('app.org_id', org::text, true), set_config('app.user_id', usr::text, true) FROM hot \g /dev/null
-- Once to warm the cache, once to measure.
\o /dev/null
SELECT sql FROM key_queries ORDER BY n \gexec
\o
SELECT format('SELECT %L; EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY ON) %s', '## ' || name, sql) FROM key_queries ORDER BY n \gexec
-- A word that appears in one task only. A common word would let the slow form stop early and look fast.
SELECT split_part(title, ' ', 3) AS word FROM tasks WHERE id = (SELECT task FROM hot) \gset
SELECT * FROM app.search_task_ids(:'word', ARRAY(SELECT id FROM projects), 50) \g /dev/null
SELECT '## Search for a rare word, through the function';
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT * FROM app.search_task_ids(:'word', ARRAY(SELECT id FROM projects), 50);
SELECT '## The same search without the function';
SELECT id FROM tasks WHERE search @@ websearch_to_tsquery('english', :'word') AND deleted_at IS NULL LIMIT 50 \g /dev/null
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT id FROM tasks WHERE search @@ websearch_to_tsquery('english', :'word') AND deleted_at IS NULL LIMIT 50;
ROLLBACK;
