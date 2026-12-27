-- migrate:up

CREATE TABLE identity.users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email text CHECK (length(email) BETWEEN 3 AND 320 AND position('@' IN email) > 1),
  email_verified_at timestamptz,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  avatar_key text,
  locale text NOT NULL DEFAULT 'en',
  time_zone text NOT NULL DEFAULT 'UTC',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'erased')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1,
  -- An erased account keeps its row, so history still points somewhere, but holds no personal data.
  CONSTRAINT users_email_unless_erased CHECK ((status = 'erased') = (email IS NULL))
);
CREATE UNIQUE INDEX users_email_key ON identity.users (lower(email));
COMMENT ON TABLE identity.users IS 'One person, across all organizations. Never hard-deleted: erasure clears personal data and keeps the row.';

CREATE TABLE identity.password_credentials (
  user_id uuid PRIMARY KEY REFERENCES identity.users ON DELETE CASCADE,
  password_hash text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  failed_attempts int NOT NULL DEFAULT 0,
  retry_after timestamptz,
  changed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE identity.password_credentials IS 'Argon2id hash and failed-attempt delay. Absent for users who sign in only through OAuth.';

CREATE TABLE identity.external_identities (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google', 'github')),
  subject text NOT NULL,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX external_identities_user_idx ON identity.external_identities (user_id);
COMMENT ON TABLE identity.external_identities IS 'OAuth sign-in links. SAML would be added as further providers.';

CREATE TABLE identity.mfa_factors (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'totp' CHECK (kind IN ('totp')),
  secret_ciphertext bytea NOT NULL,
  encryption_key_id text NOT NULL,
  last_used_step bigint,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind)
);
COMMENT ON TABLE identity.mfa_factors IS 'Second factors. The secret is encrypted by the application; last_used_step stops a code being used twice.';

CREATE TABLE identity.recovery_codes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users ON DELETE CASCADE,
  code_hash bytea NOT NULL,
  used_at timestamptz,
  UNIQUE (user_id, code_hash)
);
COMMENT ON TABLE identity.recovery_codes IS 'Single-use MFA recovery codes, stored hashed.';

CREATE TABLE identity.devices (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  name text NOT NULL,
  mfa_trusted_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, id)
);
COMMENT ON TABLE identity.devices IS 'Browsers a user has signed in from, recognised by a random cookie stored hashed.';

CREATE TABLE identity.sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users ON DELETE CASCADE,
  device_id uuid,
  ip inet,
  user_agent text,
  mfa_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IN ('sign_out', 'user', 'admin', 'password_change', 'token_reuse', 'erased')),
  CONSTRAINT sessions_revoked_with_reason CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  FOREIGN KEY (user_id, device_id) REFERENCES identity.devices (user_id, id) ON DELETE SET NULL (device_id)
);
CREATE INDEX sessions_active_idx ON identity.sessions (user_id, last_seen_at DESC) WHERE revoked_at IS NULL;
CREATE INDEX sessions_device_idx ON identity.sessions (user_id, device_id);
CREATE INDEX sessions_expiry_idx ON identity.sessions (expires_at);
COMMENT ON TABLE identity.sessions IS 'A signed-in session. Access tokens carry its ID, so revoking the row ends access.';

CREATE TABLE identity.refresh_tokens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  session_id uuid NOT NULL REFERENCES identity.sessions ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  replaced_by uuid REFERENCES identity.refresh_tokens ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX refresh_tokens_session_idx ON identity.refresh_tokens (session_id);
CREATE INDEX refresh_tokens_replaced_by_idx ON identity.refresh_tokens (replaced_by) WHERE replaced_by IS NOT NULL;
-- One live token per session: two requests rotating at once cannot both succeed.
CREATE UNIQUE INDEX refresh_tokens_one_live ON identity.refresh_tokens (session_id) WHERE used_at IS NULL;
COMMENT ON TABLE identity.refresh_tokens IS 'Rotation chain for a session. Presenting a used token is treated as theft.';

CREATE TABLE identity.one_time_tokens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES identity.users ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password', 'change_email')),
  token_hash bytea NOT NULL UNIQUE,
  new_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT one_time_tokens_new_email CHECK ((purpose = 'change_email') = (new_email IS NOT NULL))
);
CREATE INDEX one_time_tokens_user_idx ON identity.one_time_tokens (user_id, purpose);
COMMENT ON TABLE identity.one_time_tokens IS 'Emailed links for verification, password reset and email change.';

CREATE TABLE identity.login_events (
  id uuid NOT NULL DEFAULT uuidv7(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES identity.users ON DELETE SET NULL,
  email_hash bytea,
  outcome text NOT NULL CHECK (outcome IN ('success', 'bad_password', 'unknown_user', 'mfa_failed', 'throttled', 'suspended', 'token_reuse')),
  method text NOT NULL CHECK (method IN ('password', 'google', 'github', 'refresh')),
  ip inet,
  user_agent text,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE TABLE identity.login_events_default PARTITION OF identity.login_events DEFAULT;
CREATE INDEX login_events_user_idx ON identity.login_events (user_id, occurred_at DESC);
CREATE INDEX login_events_ip_idx ON identity.login_events (ip, occurred_at DESC);
COMMENT ON TABLE identity.login_events IS 'Login history, partitioned by month. Unknown emails are stored only as a hash.';

CREATE TABLE identity.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES identity.users,
  granted_by uuid REFERENCES identity.users,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
COMMENT ON TABLE identity.platform_admins IS 'Super Admins. Gives no access to tenant data without a core.support_access_grants row.';

CREATE TRIGGER touch BEFORE UPDATE ON identity.users FOR EACH ROW EXECUTE FUNCTION app.touch();

GRANT SELECT, INSERT, UPDATE, DELETE ON
  identity.password_credentials, identity.external_identities, identity.mfa_factors, identity.recovery_codes,
  identity.devices, identity.sessions, identity.refresh_tokens, identity.one_time_tokens TO app_identity;
GRANT SELECT, INSERT, UPDATE ON identity.users TO app_identity;
GRANT SELECT, INSERT ON identity.login_events TO app_identity;
GRANT SELECT ON identity.platform_admins TO app_identity;

-- The tenant role sees names of colleagues only, and never a credential table. Policy added with members.
GRANT SELECT (id, email, display_name, avatar_key, time_zone, status) ON identity.users TO app_core;
ALTER TABLE identity.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.users FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_all ON identity.users TO app_identity USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON identity.users TO saas_maintenance USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON identity.users TO saas_maintenance;

-- migrate:down
DROP TABLE identity.platform_admins, identity.login_events, identity.one_time_tokens, identity.refresh_tokens,
  identity.sessions, identity.devices, identity.recovery_codes, identity.mfa_factors,
  identity.external_identities, identity.password_credentials, identity.users;
