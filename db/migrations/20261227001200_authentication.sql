-- migrate:up

ALTER TABLE identity.sessions ADD COLUMN authenticated_at timestamptz;
COMMENT ON COLUMN identity.sessions.authenticated_at IS
  'When the person last proved who they are in this session, with their strongest method. Sensitive actions need this to be recent. Null when a trusted device skipped the second factor.';

-- Failed attempts are now counted in Redis by email address, whether or not an account exists. Counting only
-- real accounts would have shown an attacker which addresses are registered.
ALTER TABLE identity.password_credentials DROP COLUMN failed_attempts, DROP COLUMN retry_after;
COMMENT ON TABLE identity.password_credentials IS 'Argon2id hash. Absent for users who sign in only through OAuth.';

-- migrate:down
ALTER TABLE identity.password_credentials
  ADD COLUMN failed_attempts int NOT NULL DEFAULT 0, ADD COLUMN retry_after timestamptz;
COMMENT ON TABLE identity.password_credentials IS 'Argon2id hash and failed-attempt delay. Absent for users who sign in only through OAuth.';
ALTER TABLE identity.sessions DROP COLUMN authenticated_at;
