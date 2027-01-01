-- Search in the 100,000-task tenant that 200_plans.sql loaded. One word is in every task and another in very few.
SET search_path = core, extensions;
CREATE TEMP TABLE big AS SELECT id AS org FROM core.organizations WHERE slug = 'volume-1';
CREATE TEMP TABLE places AS SELECT array_agg(p.id ORDER BY p.id) AS everywhere, (array_agg(p.id ORDER BY p.id))[1:1] AS one
  FROM core.projects p JOIN big ON p.org_id = org;
UPDATE core.tasks t SET title = 'Zeppelin ' || title FROM big WHERE t.org_id = org AND t.number = 7;
CREATE TEMP TABLE facts AS SELECT
  (SELECT count(*) FROM core.tasks t JOIN big ON t.org_id = org WHERE t.number = 7 AND t.deleted_at IS NULL) AS rare;
GRANT SELECT ON big, places, facts TO app_core;

BEGIN; SET LOCAL ROLE app_core;
SELECT set_config('app.org_id', org::text, true) FROM big \g /dev/null
SELECT test.ok(count(*) = 50, 'a word that every task has finds as many as asked for') FROM places, app.search_task_ids('piece', everywhere, 50);
SELECT test.ok(count(*) = 50 AND bool_and(t.project_id = ANY (one)), 'a common word stays inside the projects passed in')
  FROM places, app.search_task_ids('piece', one, 50) s JOIN core.tasks t ON t.id = s.task_id;
SELECT test.ok(count(*) = 0, 'a common word finds nothing without projects') FROM app.search_task_ids('piece', '{}', 50);
SELECT test.ok(count(*) = max(rare), 'a rare word finds every task that has it') FROM facts, places, app.search_task_ids('zeppelin', everywhere, 200);
SELECT test.ok(count(*) = 0, 'a word in no task finds nothing') FROM places, app.search_task_ids('xylophonist', everywhere, 50);
SELECT test.ok(count(*) = 0, 'other organizations find nothing in these projects')
  FROM places, set_config('app.org_id', gen_random_uuid()::text, true), app.search_task_ids('piece', everywhere, 50);
ROLLBACK;
