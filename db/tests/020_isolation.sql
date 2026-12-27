-- For every tenant table: can organization B see or change organization A's rows?
DO $$ BEGIN PERFORM set_config('app.org_id', '', false); END $$;
CREATE FUNCTION test.isolation() RETURNS SETOF text LANGUAGE plpgsql AS $$
DECLARE t record; a uuid := test.id('a', 'org'); n bigint; mine bigint; problems text[];
BEGIN
  FOR t IN SELECT * FROM test.tenant_tables ORDER BY name LOOP
    problems := '{}';
    EXECUTE format('SELECT count(*) FROM %s WHERE org_id = $1', t.name) INTO n USING a;
    IF n = 0 THEN problems := problems || 'fixture has no row, so the test proves nothing'::text; END IF;

    EXECUTE format('SET LOCAL ROLE %I', t.app_role);
    IF has_table_privilege(t.oid, 'SELECT') THEN
      PERFORM set_config('app.org_id', test.id('b', 'org')::text, true), set_config('app.user_id', test.id('b', 'owner')::text, true);
      EXECUTE format('SELECT count(*) FILTER (WHERE org_id = $1), count(*) FILTER (WHERE org_id = $2) FROM %s', t.name)
        INTO n, mine USING a, test.id('b', 'org');
      IF n <> 0 THEN problems := problems || format('B reads %s rows of A', n); END IF;
      IF mine = 0 THEN problems := problems || 'B cannot read its own rows'::text; END IF;
      PERFORM set_config('app.org_id', '', true), set_config('app.user_id', '', true);
      EXECUTE format('SELECT count(*) FROM %s', t.name) INTO n;
      IF n <> 0 THEN problems := problems || format('%s rows visible with no organization set', n); END IF;
    END IF;
    PERFORM set_config('app.org_id', test.id('b', 'org')::text, true), set_config('app.user_id', test.id('b', 'owner')::text, true);
    IF has_table_privilege(t.oid, 'UPDATE') THEN
      EXECUTE format('UPDATE %s SET org_id = org_id WHERE org_id = $1', t.name) USING a;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n <> 0 THEN problems := problems || format('B updates %s rows of A', n); END IF;
      BEGIN
        EXECUTE format('UPDATE %s SET org_id = $1 WHERE org_id = $2', t.name) USING a, test.id('b', 'org');
        problems := problems || 'B moves its rows into A'::text;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END IF;
    IF has_table_privilege(t.oid, 'DELETE') THEN
      EXECUTE format('DELETE FROM %s WHERE org_id = $1', t.name) USING a;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n <> 0 THEN problems := problems || format('B deletes %s rows of A', n); END IF;
    END IF;
    RESET ROLE;
    RETURN NEXT test.ok(cardinality(problems) = 0, 'isolation of ' || t.name || ' ' || array_to_string(problems, '; '));
  END LOOP;
END $$;
BEGIN; SELECT * FROM test.isolation(); ROLLBACK;

BEGIN;
SET LOCAL ROLE app_core;
SELECT test.act_as('b') \g /dev/null
SELECT test.throws(format('INSERT INTO core.labels (org_id, name, color) VALUES (%L, ''x'', ''#000000'')', test.id('a', 'org')), '42501', 'B cannot insert a row for A');
SELECT test.throws(format('INSERT INTO core.audit_logs (org_id, actor_type, action, target_type) VALUES (%L, ''system'', ''x'', ''x'')', test.id('a', 'org')), '42501', 'B cannot forge an audit entry for A');
SELECT test.throws(format('INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload) VALUES (%L, ''x'', uuidv7(), ''{}'')', test.id('a', 'org')), '42501', 'B cannot publish an event for A');
-- Foreign-key checks ignore policies, so only the composite key stops these.
SELECT test.throws(format('INSERT INTO core.task_labels VALUES (%L, %L, %L)', test.id('b', 'org'), test.id('a', 'task1'), test.id('b', 'label')), '23503', 'B cannot reference a task of A');
SELECT test.throws(format('UPDATE core.tasks SET assignee_user_id = %L WHERE id = %L', test.id('a', 'dev'), test.id('b', 'task1')), '23503', 'B cannot assign a task to someone outside B');
SELECT test.ok(count(*) = 0, 'B cannot see the organization record of A') FROM core.organizations WHERE id = test.id('a', 'org');
SELECT test.ok(count(*) = 2, 'B sees only its own people') FROM (SELECT id FROM identity.users) u;
SELECT test.ok(count(*) = 3, 'search returns only B''s tasks') FROM app.search_task_ids('kraken', ARRAY[test.id('a', 'project'), test.id('b', 'project')]);
SELECT test.ok(count(*) = 0, 'search is empty for projects not passed in') FROM app.search_task_ids('kraken', ARRAY[test.id('a', 'project')]);
ROLLBACK;

BEGIN;
SET LOCAL ROLE app_core;
SELECT set_config('app.org_id', '', true), set_config('app.user_id', test.id('a', 'dev')::text, true) \g /dev/null
SELECT test.ok(array_agg(id) = ARRAY[test.id('a', 'org')], 'the organization switcher lists only the user''s own organizations') FROM core.organizations;
SELECT test.ok(count(*) = 1, 'and only their own membership') FROM core.organization_members;
SELECT test.ok(count(*) = 0, 'search returns nothing without an organization') FROM app.search_task_ids('kraken', ARRAY[test.id('a', 'project')]);
SELECT test.ok(count(*) = 1, 'an invitation is found by its token') FROM app.find_invitation(decode(md5('invitea'), 'hex'));
SELECT test.ok(count(*) = 0, 'a wrong token finds nothing') FROM app.find_invitation('\x00');
ROLLBACK;
