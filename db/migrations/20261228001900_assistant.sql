-- migrate:up

-- What the core knows about each run: who asked, for which project, and which credits it holds. The conversation
-- itself is out of its reach, in the ai schema.
CREATE TABLE core.ai_requests (
  org_id uuid NOT NULL REFERENCES core.organizations ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT uuidv7(),
  user_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  project_id uuid,
  feature text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
  month date NOT NULL DEFAULT date_trunc('month', now() AT TIME ZONE 'UTC')::date,
  reserved_credits int NOT NULL CHECK (reserved_credits > 0),
  used_credits int CHECK (used_credits >= 0),
  cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, user_id) REFERENCES core.organization_members ON DELETE CASCADE,
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE SET NULL (project_id),
  -- Credits are settled exactly when the run is over, so none stay reserved for something that ended.
  CONSTRAINT ai_requests_settled CHECK (
    (status IN ('succeeded', 'failed', 'cancelled')) = (finished_at IS NOT NULL AND used_credits IS NOT NULL))
);
CREATE INDEX ai_requests_month_idx ON core.ai_requests (org_id, month, user_id);
CREATE INDEX ai_requests_project_idx ON core.ai_requests (org_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX ai_requests_open_idx ON core.ai_requests (updated_at) WHERE finished_at IS NULL;
COMMENT ON TABLE core.ai_requests IS 'Runs of the assistant as the core sees them: who asked, for which project, and the credits reserved and used. One credit is one cent of model cost.';
CREATE TRIGGER touch BEFORE UPDATE ON core.ai_requests FOR EACH ROW EXECUTE FUNCTION app.touch();
SELECT app.protect_tenant_table('core.ai_requests', 'app_core');
GRANT SELECT, INSERT, UPDATE ON core.ai_requests TO app_core;

-- Which organizations have been read completely into the search index of the assistant.
CREATE TABLE core.ai_indexing (
  org_id uuid PRIMARY KEY REFERENCES core.organizations ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
COMMENT ON TABLE core.ai_indexing IS 'Progress of reading an organization into the search index. No row means that it still has to begin.';
SELECT app.protect_tenant_table('core.ai_indexing', 'app_core');
GRANT SELECT, INSERT, UPDATE, DELETE ON core.ai_indexing TO app_core;

ALTER TABLE core.organizations
  ADD COLUMN ai_member_credits_per_month int CHECK (ai_member_credits_per_month > 0);
COMMENT ON COLUMN core.organizations.ai_member_credits_per_month IS 'The most one person may use of the credits of all. No limit when empty.';

ALTER TABLE core.ai_proposals
  ADD COLUMN request_key text NOT NULL,
  ADD COLUMN summary text NOT NULL DEFAULT '',
  ADD COLUMN outcome jsonb,
  ADD CONSTRAINT ai_proposals_request_key UNIQUE (org_id, run_id, request_key),
  ADD FOREIGN KEY (org_id, run_id) REFERENCES core.ai_requests ON DELETE CASCADE;
DROP INDEX core.ai_proposals_run_idx;
COMMENT ON COLUMN core.ai_proposals.request_key IS 'The tool call that made it, so that a repeated call finds it instead of making another.';
COMMENT ON COLUMN core.ai_proposals.outcome IS 'What was changed, once someone accepted it.';

ALTER TABLE ai.runs
  DROP CONSTRAINT runs_feature_check,
  ADD CONSTRAINT runs_feature_check CHECK (feature IN ('chat', 'task_generation', 'planning', 'prioritization',
    'delay_analysis', 'progress_report', 'summary', 'search', 'next_actions')),
  -- The core chooses the ID, and creating the same run twice has no effect.
  DROP COLUMN request_key,
  ADD COLUMN project_id uuid,
  ADD COLUMN input jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN output jsonb,
  ADD COLUMN draft text NOT NULL DEFAULT '',
  ADD COLUMN waiting_for jsonb,
  ADD COLUMN not_before timestamptz,
  ADD COLUMN cancel_requested_at timestamptz;
COMMENT ON COLUMN ai.runs.input IS 'What was asked: text, project and period.';
COMMENT ON COLUMN ai.runs.output IS 'The checked answer that people see, with its sources.';
COMMENT ON COLUMN ai.runs.draft IS 'The part of the answer written so far, shown while it is being written.';
COMMENT ON COLUMN ai.runs.waiting_for IS 'Proposals that a person still has to decide, and the results of the other tools of that turn.';
CREATE INDEX runs_conversation_idx ON ai.runs (org_id, conversation_id, created_at);

-- A deleted task takes its comments and files along.
ALTER TABLE ai.chunks ADD COLUMN parent_id uuid;
CREATE INDEX chunks_parent_idx ON ai.chunks (org_id, parent_id) WHERE parent_id IS NOT NULL;
COMMENT ON TABLE ai.chunks IS 'Searchable pieces of text with embeddings. Search compares all pieces of the organization, about 0.2 s for 50,000. An approximate index was measured and left out: it lost 13 to 29% of the nearest pieces.';

-- A model that takes over after a refusal has its own price. Embeddings are priced for our own reports.
INSERT INTO ai.model_prices (model, effective_from, input_micros_per_mtok, output_micros_per_mtok,
    cache_read_micros_per_mtok, cache_write_micros_per_mtok) VALUES
  ('claude-opus-5-5', '2026-12-01', 4000000, 20000000, 200000, 5000000),
  ('claude-opus-5', '2026-12-01', 5000000, 25000000, 500000, 6250000),
  ('claude-opus-4-8', '2026-12-01', 5000000, 25000000, 500000, 6250000),
  ('voyage-4', '2026-12-01', 60000, 0, 0, 0);

SET LOCAL ROLE saas_definer;
-- As before, and leaves runs alone that wait after an error of the model provider.
CREATE OR REPLACE FUNCTION app.claim_ai_runs(p_worker text, p_limit int, p_lease interval, p_max_per_org int)
RETURNS TABLE (org_id uuid, run_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH busy AS (
    SELECT r.org_id, count(*) AS n FROM ai.runs r
    WHERE r.status = 'running' AND r.lease_expires_at >= now() GROUP BY r.org_id
  ), ranked AS (
    SELECT r.org_id, r.id, r.created_at,
      row_number() OVER (PARTITION BY r.org_id ORDER BY r.created_at, r.id) + COALESCE(b.n, 0) AS slot
    FROM ai.runs r LEFT JOIN busy b ON b.org_id = r.org_id
    WHERE (r.status = 'queued' AND COALESCE(r.not_before, now()) <= now())
      OR (r.status = 'running' AND r.lease_expires_at < now())
  ), picked AS (
    SELECT r.org_id, r.id FROM ai.runs r JOIN ranked k ON k.org_id = r.org_id AND k.id = r.id
    WHERE k.slot <= p_max_per_org
      AND (r.status = 'queued' OR (r.status = 'running' AND r.lease_expires_at < now()))
    ORDER BY k.created_at, r.id
    LIMIT p_limit
    FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE ai.runs r SET status = 'running', lease_owner = p_worker, lease_expires_at = now() + p_lease,
    attempts = r.attempts + 1, not_before = NULL, started_at = COALESCE(r.started_at, now())
  FROM picked p WHERE r.org_id = p.org_id AND r.id = p.id
  RETURNING r.org_id, r.id
$$;

SET LOCAL ROLE saas_maintenance;
-- Asks the worker to read organizations into the search index that are not in it: new ones, and all of them when the
-- assistant is turned on for this installation. Returns how many it asked for.
CREATE FUNCTION app.request_ai_indexing(p_limit int DEFAULT 100) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH due AS (
    INSERT INTO core.ai_indexing (org_id)
      SELECT o.id FROM core.organizations o
      WHERE o.ai_enabled AND o.status = 'active' AND o.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM core.ai_indexing i WHERE i.org_id = o.id)
      ORDER BY o.id LIMIT p_limit
      ON CONFLICT DO NOTHING
      RETURNING org_id
  ), asked AS (
    INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload)
      SELECT org_id, 'ai.indexing_due', org_id, '{}' FROM due RETURNING 1
  )
  SELECT count(*)::int FROM asked
$$;

-- Asks the worker to compare open runs with the AI service, in case a message between the two was lost. A run that
-- waits for a person is not among them, because it can wait for days.
CREATE FUNCTION app.request_ai_checks() RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH asked AS (
    INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload)
      SELECT r.org_id, 'ai.check_due', r.id, '{}' FROM core.ai_requests r
      WHERE r.finished_at IS NULL AND r.status <> 'awaiting_approval' AND r.updated_at < now() - interval '10 minutes'
      RETURNING 1
  )
  SELECT count(*)::int FROM asked
$$;

-- Nobody answered for a week. By then the project looks different, so the suggestion is dropped.
CREATE FUNCTION app.expire_ai_proposals() RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH expired AS (
    UPDATE core.ai_proposals p SET status = 'expired'
    WHERE p.status = 'pending' AND p.expires_at <= now()
    RETURNING p.org_id, p.id, p.run_id, p.requested_by
  ), told AS (
    INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload)
      SELECT org_id, 'ai.proposal_decided', id,
        jsonb_build_object('runId', run_id, 'status', 'expired', 'recipientUserId', requested_by) FROM expired
      RETURNING 1
  )
  SELECT count(*)::int FROM told
$$;

-- Conversations that nobody opened for a year. Run repeatedly until it returns 0.
CREATE FUNCTION app.delete_old_conversations(p_batch int DEFAULT 1000) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH gone AS (
    DELETE FROM ai.conversations c WHERE (c.org_id, c.id) IN (
      SELECT x.org_id, x.id FROM ai.conversations x
      WHERE x.updated_at < now() - interval '12 months' LIMIT p_batch)
    RETURNING 1
  )
  SELECT count(*)::int FROM gone
$$;
REVOKE ALL ON FUNCTION app.request_ai_indexing(int), app.request_ai_checks(), app.expire_ai_proposals(),
  app.delete_old_conversations(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_ai_indexing(int), app.request_ai_checks(), app.expire_ai_proposals(),
  app.delete_old_conversations(int) TO app_system;
RESET ROLE;
CREATE INDEX conversations_unused_idx ON ai.conversations (updated_at);

-- migrate:down
DROP INDEX ai.conversations_unused_idx;
SET LOCAL ROLE saas_maintenance;
DROP FUNCTION app.delete_old_conversations, app.expire_ai_proposals, app.request_ai_checks, app.request_ai_indexing;
SET LOCAL ROLE saas_definer;
CREATE OR REPLACE FUNCTION app.claim_ai_runs(p_worker text, p_limit int, p_lease interval, p_max_per_org int)
RETURNS TABLE (org_id uuid, run_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  WITH busy AS (
    SELECT r.org_id, count(*) AS n FROM ai.runs r
    WHERE r.status = 'running' AND r.lease_expires_at >= now() GROUP BY r.org_id
  ), ranked AS (
    SELECT r.org_id, r.id, r.created_at,
      row_number() OVER (PARTITION BY r.org_id ORDER BY r.created_at, r.id) + COALESCE(b.n, 0) AS slot
    FROM ai.runs r LEFT JOIN busy b ON b.org_id = r.org_id
    WHERE r.status = 'queued' OR (r.status = 'running' AND r.lease_expires_at < now())
  ), picked AS (
    SELECT r.org_id, r.id FROM ai.runs r JOIN ranked k ON k.org_id = r.org_id AND k.id = r.id
    WHERE k.slot <= p_max_per_org
      AND (r.status = 'queued' OR (r.status = 'running' AND r.lease_expires_at < now()))
    ORDER BY k.created_at, r.id
    LIMIT p_limit
    FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE ai.runs r SET status = 'running', lease_owner = p_worker, lease_expires_at = now() + p_lease,
    attempts = r.attempts + 1, started_at = COALESCE(r.started_at, now())
  FROM picked p WHERE r.org_id = p.org_id AND r.id = p.id
  RETURNING r.org_id, r.id
$$;
RESET ROLE;
DELETE FROM ai.model_prices WHERE model IN ('claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'voyage-4');
DROP INDEX ai.chunks_parent_idx;
ALTER TABLE ai.chunks DROP COLUMN parent_id;
DROP INDEX ai.runs_conversation_idx;
DELETE FROM ai.runs WHERE feature = 'next_actions';
ALTER TABLE ai.runs
  DROP CONSTRAINT runs_feature_check,
  ADD CONSTRAINT runs_feature_check CHECK (feature IN ('chat', 'task_generation', 'planning', 'prioritization',
    'delay_analysis', 'progress_report', 'summary', 'search')),
  DROP COLUMN project_id, DROP COLUMN input, DROP COLUMN output, DROP COLUMN draft, DROP COLUMN waiting_for,
  DROP COLUMN not_before, DROP COLUMN cancel_requested_at,
  ADD COLUMN request_key text;
UPDATE ai.runs SET request_key = id::text;
ALTER TABLE ai.runs ALTER COLUMN request_key SET NOT NULL, ADD UNIQUE (org_id, request_key);
ALTER TABLE core.ai_proposals
  DROP CONSTRAINT ai_proposals_org_id_run_id_fkey,
  DROP COLUMN request_key, DROP COLUMN summary, DROP COLUMN outcome;
CREATE INDEX ai_proposals_run_idx ON core.ai_proposals (org_id, run_id);
ALTER TABLE core.organizations DROP COLUMN ai_member_credits_per_month;
DROP TABLE core.ai_indexing, core.ai_requests;
