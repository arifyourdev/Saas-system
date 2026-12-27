-- migrate:up

CREATE TABLE core.outbox_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id uuid REFERENCES core.organizations,
  type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version int,
  payload jsonb NOT NULL,
  trace_context jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX outbox_unpublished_idx ON core.outbox_events (created_at) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx ON core.outbox_events (published_at) WHERE published_at IS NOT NULL;
CREATE INDEX outbox_org_idx ON core.outbox_events (org_id);
COMMENT ON TABLE core.outbox_events IS 'Events saved in the same transaction as the change they describe. org_id is null for events about a user, such as registration.';

CREATE TABLE core.processed_events (
  consumer text NOT NULL,
  event_id uuid NOT NULL,
  org_id uuid REFERENCES core.organizations,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);
CREATE INDEX processed_events_prune_idx ON core.processed_events (processed_at);
CREATE INDEX processed_events_org_idx ON core.processed_events (org_id);
COMMENT ON TABLE core.processed_events IS 'Which consumer has applied which event. Makes redelivery harmless.';

CREATE TABLE core.idempotency_keys (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users,
  org_id uuid REFERENCES core.organizations,
  key text NOT NULL CHECK (length(key) BETWEEN 8 AND 200),
  request_hash bytea NOT NULL,
  response_status int,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  UNIQUE NULLS NOT DISTINCT (user_id, org_id, key)
);
CREATE INDEX idempotency_keys_expiry_idx ON core.idempotency_keys (expires_at);
CREATE INDEX idempotency_keys_org_idx ON core.idempotency_keys (org_id);
COMMENT ON TABLE core.idempotency_keys IS 'Saved responses for retried POST requests. No response yet means the first attempt is still running.';

CREATE TABLE core.audit_logs (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'support', 'ai', 'system')),
  actor_user_id uuid REFERENCES identity.users,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}',
  ip inet,
  request_id text,
  PRIMARY KEY (org_id, id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE TABLE core.audit_logs_default PARTITION OF core.audit_logs DEFAULT;
CREATE INDEX audit_logs_time_idx ON core.audit_logs (org_id, occurred_at DESC);
CREATE INDEX audit_logs_actor_idx ON core.audit_logs (org_id, actor_user_id, occurred_at DESC);
CREATE INDEX audit_logs_action_idx ON core.audit_logs (org_id, action, occurred_at DESC);
COMMENT ON TABLE core.audit_logs IS 'Security-relevant actions, for administrators. The application can add rows but not change or remove them. Partitioned by month.';

CREATE TABLE core.security_alerts (
  org_id uuid NOT NULL REFERENCES core.organizations,
  id uuid NOT NULL DEFAULT uuidv7(),
  rule text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  user_id uuid REFERENCES identity.users,
  details jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_by uuid REFERENCES identity.users,
  resolved_at timestamptz,
  PRIMARY KEY (org_id, id)
);
CREATE INDEX security_alerts_open_idx ON core.security_alerts (org_id, created_at DESC) WHERE status = 'open';
COMMENT ON TABLE core.security_alerts IS 'Raised by rules such as mass export or a burst of role changes.';

SELECT app.protect_tenant_table(t, 'app_core')
FROM unnest(ARRAY['core.audit_logs', 'core.security_alerts']::regclass[]) t;

-- These hold rows with and without an organization. IS NOT DISTINCT FROM lets a request without a tenant
-- work with rows without one, and nothing else.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['core.outbox_events', 'core.processed_events', 'core.idempotency_keys'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY maintenance ON %s TO saas_maintenance USING (true) WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY system_all ON %s TO app_system USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO saas_maintenance', t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON core.outbox_events TO app_core, app_identity
  USING (org_id IS NOT DISTINCT FROM (SELECT app.current_org_id()))
  WITH CHECK (org_id IS NOT DISTINCT FROM (SELECT app.current_org_id()));
CREATE POLICY tenant_isolation ON core.processed_events TO app_core
  USING (org_id IS NOT DISTINCT FROM (SELECT app.current_org_id()))
  WITH CHECK (org_id IS NOT DISTINCT FROM (SELECT app.current_org_id()));
CREATE POLICY tenant_isolation ON core.idempotency_keys TO app_core
  USING (org_id IS NOT DISTINCT FROM (SELECT app.current_org_id()) AND user_id = (SELECT app.current_user_id()))
  WITH CHECK (org_id IS NOT DISTINCT FROM (SELECT app.current_org_id()) AND user_id = (SELECT app.current_user_id()));

GRANT INSERT ON core.outbox_events TO app_core, app_identity;
GRANT SELECT, UPDATE, DELETE ON core.outbox_events TO app_system;
GRANT SELECT, INSERT ON core.processed_events TO app_core;
GRANT SELECT, DELETE ON core.processed_events TO app_system;
GRANT SELECT, INSERT, UPDATE ON core.idempotency_keys TO app_core;
GRANT SELECT (expires_at), DELETE ON core.idempotency_keys TO app_system;
GRANT SELECT, INSERT ON core.audit_logs TO app_core;
GRANT SELECT, INSERT, UPDATE ON core.security_alerts TO app_core;

-- migrate:down
DROP TABLE core.security_alerts, core.audit_logs, core.idempotency_keys, core.processed_events, core.outbox_events;
