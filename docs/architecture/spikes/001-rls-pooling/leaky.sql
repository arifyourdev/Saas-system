\set n random(2,200)
BEGIN;
SELECT set_config('app.org_id',(SELECT id FROM org WHERE n=:n)::text,false);
SELECT 1/(CASE WHEN count(*)=500 AND bool_and(org_id=(SELECT id FROM org WHERE n=:n)) THEN 1 ELSE 0 END) FROM task;
COMMIT;
