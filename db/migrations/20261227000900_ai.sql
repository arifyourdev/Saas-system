-- migrate:up
-- The ai schema belongs to the AI service. It has no foreign keys to core, so it can move to its own
-- database. IDs from core are checked by the core API when a run is created and when a tool is called.

CREATE TABLE ai.conversations (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  user_id uuid NOT NULL,
  project_id uuid,
  title text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id)
);
CREATE INDEX conversations_user_idx ON ai.conversations (org_id, user_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX conversations_purge_idx ON ai.conversations (deleted_at) WHERE deleted_at IS NOT NULL;
COMMENT ON TABLE ai.conversations IS 'A person''s conversation with the assistant. Every run belongs to one.';

CREATE TABLE ai.runs (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  conversation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  feature text NOT NULL CHECK (feature IN ('chat', 'task_generation', 'planning', 'prioritization', 'delay_analysis', 'progress_report', 'summary', 'search')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
  model text NOT NULL,
  prompt_version text NOT NULL,
  request_key text NOT NULL,
  max_steps int NOT NULL DEFAULT 20 CHECK (max_steps BETWEEN 1 AND 100),
  max_cost_micros bigint NOT NULL CHECK (max_cost_micros > 0),
  cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  attempts int NOT NULL DEFAULT 0,
  lease_owner text,
  lease_expires_at timestamptz,
  approval_expires_at timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, conversation_id, id),
  UNIQUE (org_id, request_key),
  FOREIGN KEY (org_id, conversation_id) REFERENCES ai.conversations ON DELETE CASCADE,
  CONSTRAINT runs_lease CHECK ((status = 'running') = (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CONSTRAINT runs_finished CHECK ((status IN ('succeeded', 'failed', 'cancelled')) = (finished_at IS NOT NULL))
);
CREATE INDEX runs_queue_idx ON ai.runs (created_at) WHERE status = 'queued';
CREATE INDEX runs_lease_idx ON ai.runs (lease_expires_at) WHERE status = 'running';
CREATE INDEX runs_approval_idx ON ai.runs (approval_expires_at) WHERE status = 'awaiting_approval';
CREATE INDEX runs_user_idx ON ai.runs (org_id, user_id, created_at DESC);
COMMENT ON TABLE ai.runs IS 'One execution of an AI feature, and the queue workers claim from. Costs are in millionths of a dollar.';

CREATE TABLE ai.messages (
  org_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  seq int NOT NULL CHECK (seq > 0),
  run_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, conversation_id, seq),
  FOREIGN KEY (org_id, conversation_id, run_id) REFERENCES ai.runs (org_id, conversation_id, id) ON DELETE CASCADE
);
CREATE INDEX messages_run_idx ON ai.messages (org_id, conversation_id, run_id);
COMMENT ON TABLE ai.messages IS 'The exact transcript exchanged with the model. Append-only, because edited history is rejected on resume.';

CREATE TABLE ai.run_steps (
  org_id uuid NOT NULL,
  run_id uuid NOT NULL,
  seq int NOT NULL CHECK (seq > 0),
  kind text NOT NULL CHECK (kind IN ('model', 'tool')),
  model text,
  stop_reason text,
  input_tokens int,
  output_tokens int,
  cache_read_tokens int,
  cache_write_tokens int,
  cost_micros bigint NOT NULL DEFAULT 0,
  tool_name text,
  tool_use_id text,
  tool_outcome text CHECK (tool_outcome IN ('ok', 'denied', 'invalid', 'error')),
  duration_ms int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id, seq),
  FOREIGN KEY (org_id, run_id) REFERENCES ai.runs ON DELETE CASCADE,
  CONSTRAINT run_steps_shape CHECK (
    (kind = 'model' AND model IS NOT NULL AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL)
    OR (kind = 'tool' AND tool_name IS NOT NULL AND tool_use_id IS NOT NULL AND tool_outcome IS NOT NULL))
);
COMMENT ON TABLE ai.run_steps IS 'Execution history: one row per model call or tool call, with tokens, cost and duration.';

CREATE TABLE ai.model_prices (
  model text NOT NULL,
  effective_from date NOT NULL,
  input_micros_per_mtok bigint NOT NULL,
  output_micros_per_mtok bigint NOT NULL,
  cache_read_micros_per_mtok bigint NOT NULL,
  cache_write_micros_per_mtok bigint NOT NULL,
  PRIMARY KEY (model, effective_from)
);
COMMENT ON TABLE ai.model_prices IS 'Price list used to cost each step. New prices are added, so past costs stay correct.';

CREATE TABLE ai.preferences (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
COMMENT ON TABLE ai.preferences IS 'The assistant''s only long-term memory: short notes that administrators can see and edit.';

CREATE TABLE ai.chunks (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('task', 'comment', 'attachment', 'project')),
  source_id uuid NOT NULL,
  source_version int NOT NULL,
  seq int NOT NULL,
  content text NOT NULL,
  embedding_model text NOT NULL,
  embedding extensions.halfvec(1024) NOT NULL,
  search tsvector NOT NULL GENERATED ALWAYS AS (to_tsvector('english'::regconfig, content)) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, source_type, source_id, embedding_model, seq)
);
CREATE INDEX chunks_project_idx ON ai.chunks (org_id, project_id, embedding_model);
CREATE INDEX chunks_search_idx ON ai.chunks USING gin (org_id, search);
COMMENT ON TABLE ai.chunks IS 'Searchable pieces of text with embeddings. No approximate vector index yet: it is added in Milestone 10, once recall is measured.';

CREATE TRIGGER touch BEFORE UPDATE ON ai.conversations FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE TRIGGER touch BEFORE UPDATE ON ai.runs FOR EACH ROW EXECUTE FUNCTION app.touch();

SELECT app.protect_tenant_table(t, 'app_ai') FROM unnest(ARRAY[
  'ai.conversations', 'ai.runs', 'ai.messages', 'ai.run_steps', 'ai.preferences', 'ai.chunks']::regclass[]) t;
GRANT SELECT, INSERT, UPDATE ON ai.conversations, ai.runs TO app_ai;
GRANT SELECT, INSERT ON ai.messages, ai.run_steps TO app_ai;
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.preferences, ai.chunks TO app_ai;
GRANT SELECT ON ai.model_prices TO app_ai;

-- Proposals live in core, because the core API applies them with the approver's permissions.
CREATE TABLE core.ai_proposals (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  run_id uuid NOT NULL,
  project_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'array'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'expired')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES core.projects ON DELETE CASCADE,
  FOREIGN KEY (org_id, requested_by) REFERENCES core.organization_members,
  FOREIGN KEY (org_id, decided_by) REFERENCES core.organization_members,
  -- Nothing the assistant suggests can be marked applied without naming the person who decided.
  CONSTRAINT ai_proposals_decision CHECK (
    (status IN ('applied', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX ai_proposals_project_idx ON core.ai_proposals (org_id, project_id, status);
CREATE INDEX ai_proposals_run_idx ON core.ai_proposals (org_id, run_id);
CREATE INDEX ai_proposals_expiry_idx ON core.ai_proposals (org_id, expires_at) WHERE status = 'pending';
COMMENT ON TABLE core.ai_proposals IS 'Changes suggested by the assistant, waiting for a person to accept, edit or reject them.';
CREATE TRIGGER touch BEFORE UPDATE ON core.ai_proposals FOR EACH ROW EXECUTE FUNCTION app.touch();
SELECT app.protect_tenant_table('core.ai_proposals', 'app_core');
GRANT SELECT, INSERT, UPDATE ON core.ai_proposals TO app_core;

-- migrate:down
DROP TABLE core.ai_proposals, ai.chunks, ai.preferences, ai.model_prices, ai.run_steps, ai.messages, ai.runs, ai.conversations;
