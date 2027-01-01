-- migrate:up

-- In an organization with a million tasks, one word can occur in 100,000 of them. Ranking all of those took up to a
-- second of processor time, and a few such searches at once kept everybody else waiting for the database.
-- Now a word that is common among the newest tasks is ranked among its newest 1,000 matches. Everything else is searched
-- with the text index as before, and completely.
SET LOCAL ROLE saas_definer;
CREATE OR REPLACE FUNCTION app.search_task_ids(p_query text, p_project_ids uuid[], p_limit int DEFAULT 50)
RETURNS TABLE (task_id uuid, score real)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
-- A plan for "some words" would be wrong for these words.
SET plan_cache_mode = force_custom_plan AS $$
DECLARE
  v_org uuid := app.current_org_id();
  v_query tsquery := websearch_to_tsquery('english', p_query);
  v_common boolean;
BEGIN
  SELECT count(*) >= 60 INTO v_common FROM (
    SELECT t.search, t.project_id FROM core.tasks t
    WHERE t.org_id = v_org AND t.deleted_at IS NULL ORDER BY t.id DESC LIMIT 3000
  ) newest WHERE newest.search @@ v_query AND newest.project_id = ANY (p_project_ids);

  IF v_common THEN
    RETURN QUERY SELECT m.id, ts_rank(m.search, v_query) FROM (
      -- OFFSET 0 keeps the order of reading: from the newest task backwards, until there are enough.
      SELECT t.id, t.search FROM (
        SELECT * FROM core.tasks WHERE org_id = v_org AND deleted_at IS NULL ORDER BY id DESC OFFSET 0
      ) t WHERE t.search @@ v_query AND t.project_id = ANY (p_project_ids) LIMIT 1000
    ) m ORDER BY 2 DESC, 1 DESC LIMIT least(p_limit, 200);
  ELSE
    RETURN QUERY SELECT t.id, ts_rank(t.search, v_query) FROM core.tasks t
      WHERE t.org_id = v_org AND t.search @@ v_query AND t.project_id = ANY (p_project_ids) AND t.deleted_at IS NULL
      ORDER BY 2 DESC, 1 DESC LIMIT least(p_limit, 200);
  END IF;
END $$;
RESET ROLE;

-- migrate:down

SET LOCAL ROLE saas_definer;
CREATE OR REPLACE FUNCTION app.search_task_ids(p_query text, p_project_ids uuid[], p_limit int DEFAULT 50)
RETURNS TABLE (task_id uuid, score real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT t.id, ts_rank(t.search, q) AS score
  FROM core.tasks t, websearch_to_tsquery('english', p_query) q
  WHERE t.org_id = (SELECT app.current_org_id())
    AND t.search @@ q
    AND t.project_id = ANY (p_project_ids)
    AND t.deleted_at IS NULL
  ORDER BY score DESC, t.id DESC
  LIMIT least(p_limit, 200)
$$;
RESET ROLE;
