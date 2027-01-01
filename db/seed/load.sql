-- For load tests. Run volume.sql first, in the same way, then this. It adds what a product in use has besides tasks:
-- plans, people in projects, comments, and 2,000 people who are signed in. Their password is the one whose hash is given.
-- psql -v medium_orgs=2000 -v password_hash='$argon2id$...' -f load.sql
\set ON_ERROR_STOP on
SET synchronous_commit = off;
SET search_path = core, extensions;
SET session_replication_role = replica;
BEGIN;
CREATE TEMP TABLE o AS SELECT id AS org_id, split_part(slug, '-', 2)::int AS n FROM organizations WHERE slug LIKE 'volume-%';
INSERT INTO subscriptions (org_id, plan_key, status, seats)
  SELECT org_id, CASE WHEN n = 1 THEN 'enterprise' WHEN n <= 1 + :medium_orgs THEN 'pro' ELSE 'free' END, 'active',
    CASE WHEN n = 1 THEN 500 WHEN n <= 1 + :medium_orgs THEN 30 ELSE 5 END FROM o;
CREATE TEMP TABLE m AS SELECT o.org_id, o.n, m.user_id,
    substring(split_part(u.email, '@', 1) FROM 2)::int AS i
  FROM o JOIN organization_members m USING (org_id) JOIN identity.users u ON u.id = m.user_id;
CREATE TEMP TABLE p AS SELECT o.org_id, o.n, p.id AS project_id, substring(p.key FROM 2)::int - 1 AS i
  FROM o JOIN projects p USING (org_id);
-- In the large organization everyone works in 4 of 100 projects, elsewhere in all of them.
INSERT INTO project_members (org_id, project_id, user_id, role_id)
  SELECT p.org_id, p.project_id, m.user_id, r.id FROM p JOIN m USING (org_id)
    JOIN roles r ON r.org_id = p.org_id AND r.system_key = 'developer'
  WHERE p.n > 1 OR p.i % 25 = m.i % 25;
INSERT INTO comments (org_id, task_id, author_user_id, body, created_at)
  SELECT t.org_id, t.id, t.created_by, 'Comment ' || c || ': ' || repeat('what we agreed about this. ', 3), now() - make_interval(hours => c)
  FROM tasks t CROSS JOIN generate_series(1, 3) c WHERE t.number % 6 = 0;

-- Who works at the same time: 300 people of the large organization, 5 in each of 200 medium ones, 2 in each of 350 small ones.
CREATE TEMP TABLE active AS SELECT * FROM m
  WHERE (n = 1 AND i < 300) OR (n BETWEEN 2 AND 201 AND i < 5) OR (n BETWEEN 2 + :medium_orgs AND 351 + :medium_orgs AND i < 2);
INSERT INTO identity.password_credentials (user_id, password_hash) SELECT user_id, :'password_hash' FROM active;
INSERT INTO identity.sessions (user_id, authenticated_at, expires_at) SELECT user_id, now(), now() + interval '30 days' FROM active;
COMMIT;
SET session_replication_role = origin;
VACUUM ANALYZE project_members, comments, subscriptions, identity.sessions, identity.password_credentials;
SELECT (SELECT count(*) FROM identity.users) AS users, (SELECT count(*) FROM organizations) AS organizations,
  (SELECT count(*) FROM tasks) AS tasks, (SELECT count(*) FROM comments) AS comments,
  pg_size_pretty(pg_database_size(current_database())) AS size;
