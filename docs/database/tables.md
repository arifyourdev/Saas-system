# Table reference

Generated from the database by [describe.sql](../../db/tools/describe.sql). Do not edit by hand.

Every table with an `org_id` has forced row-level security. Diagrams show key columns only. References to
`organizations`, `organization_members` and `users` are left out of the diagrams where they would add a line
to almost every table; the table details list them all.

## 1. Identity

```mermaid
erDiagram
  devices |o--o{ sessions : user_id_device_id
  refresh_tokens |o--o{ refresh_tokens : replaced_by
  sessions ||--o{ refresh_tokens : session_id
  users |o--o{ login_events : user_id
  users |o--o{ platform_admins : granted_by
  users ||--o{ devices : user_id
  users ||--o{ external_identities : user_id
  users ||--o{ mfa_factors : user_id
  users ||--o{ one_time_tokens : user_id
  users ||--o{ recovery_codes : user_id
  users ||--o{ sessions : user_id
  users ||--o| password_credentials : user_id
  users ||--o| platform_admins : user_id
  users {
    uuid id PK
    text email
    text status
  }
  password_credentials {
    uuid user_id PK, FK
  }
  external_identities {
    uuid id PK
    uuid user_id FK
    text provider
    text email
  }
  mfa_factors {
    uuid id PK
    uuid user_id FK
  }
  recovery_codes {
    uuid id PK
    uuid user_id FK
  }
  devices {
    uuid id PK
    uuid user_id FK
    text name
  }
  sessions {
    uuid id PK
    uuid user_id FK
    uuid device_id FK
  }
  refresh_tokens {
    uuid id PK
    uuid session_id FK
    uuid replaced_by FK
  }
  one_time_tokens {
    uuid id PK
    uuid user_id FK
  }
  login_events {
    uuid id PK
    timestamptz occurred_at PK
    uuid user_id FK
  }
  platform_admins {
    uuid user_id PK, FK
    uuid granted_by FK
  }
```

### identity.users

One person, across all organizations. Never hard-deleted: erasure clears personal data and keeps the row.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| email | text |  |  |  |
| email_verified_at | timestamptz |  |  |  |
| display_name | text |  | yes |  |
| avatar_key | text |  |  |  |
| locale | text |  | yes | `'en'::text` |
| time_zone | text |  | yes | `'UTC'::text` |
| status | text |  | yes | `'active'::text` |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (lower(email))`

Checks:

- `CHECK (((length(display_name) >= 1) AND (length(display_name) <= 100)))`
- `CHECK ((((length(email) >= 3) AND (length(email) <= 320)) AND (POSITION(('@'::text) IN (email)) > 1)))`
- `CHECK (((status = 'erased'::text) = (email IS NULL)))`
- `CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'erased'::text])))`

Removal: never removed; erasure clears personal data and sets `status` to `erased`.

### identity.password_credentials

Argon2id hash. Absent for users who sign in only through OAuth.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| user_id | uuid | PK, FK | yes |  |
| password_hash | text |  | yes |  |
| changed_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (user_id)`

Checks:

- `CHECK ((password_hash ~~ '$argon2id$%'::text))`

Removal: hard delete.

### identity.external_identities

OAuth sign-in links. SAML would be added as further providers.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| provider | text |  | yes |  |
| subject | text |  | yes |  |
| email | text |  |  |  |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (provider, subject)`
- `btree (user_id)`

Checks:

- `CHECK ((provider = ANY (ARRAY['google'::text, 'github'::text])))`

Removal: hard delete.

### identity.mfa_factors

Second factors. The secret is encrypted by the application; last_used_step stops a code being used twice.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| kind | text |  | yes | `'totp'::text` |
| secret_ciphertext | bytea |  | yes |  |
| encryption_key_id | text |  | yes |  |
| last_used_step | bigint |  |  |  |
| confirmed_at | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (user_id, kind)`

Checks:

- `CHECK ((kind = 'totp'::text))`

Removal: hard delete.

### identity.recovery_codes

Single-use MFA recovery codes, stored hashed.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| code_hash | bytea |  | yes |  |
| used_at | timestamptz |  |  |  |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (user_id, code_hash)`

Removal: hard delete.

### identity.devices

Browsers a user has signed in from, recognised by a random cookie stored hashed.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| token_hash | bytea |  | yes |  |
| name | text |  | yes |  |
| mfa_trusted_until | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| last_seen_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (token_hash)`
- unique `btree (user_id, id)`

Removal: hard delete.

### identity.sessions

A signed-in session. Access tokens carry its ID, so revoking the row ends access.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| device_id | uuid | FK |  |  |
| ip | inet |  |  |  |
| user_agent | text |  |  |  |
| mfa_verified_at | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| last_seen_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes |  |
| revoked_at | timestamptz |  |  |  |
| revoke_reason | text |  |  |  |
| authenticated_at | timestamptz |  |  |  |

Notes: `authenticated_at`: When the person last proved who they are in this session, with their strongest method. Sensitive actions need this to be recent. Null when a trusted device skipped the second factor.

Foreign keys:

- `(user_id, device_id) REFERENCES identity.devices(user_id, id) ON DELETE SET NULL (device_id)`
- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- `btree (user_id, last_seen_at DESC) WHERE (revoked_at IS NULL)`
- `btree (user_id, device_id)`
- `btree (expires_at)`

Checks:

- `CHECK ((revoke_reason = ANY (ARRAY['sign_out'::text, 'user'::text, 'admin'::text, 'password_change'::text, 'token_reuse'::text, 'erased'::text])))`
- `CHECK (((revoked_at IS NULL) = (revoke_reason IS NULL)))`

Removal: hard delete.

### identity.refresh_tokens

Rotation chain for a session. Presenting a used token is treated as theft.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| session_id | uuid | FK | yes |  |
| token_hash | bytea |  | yes |  |
| replaced_by | uuid | FK |  |  |
| created_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes |  |
| used_at | timestamptz |  |  |  |

Foreign keys:

- `(replaced_by) REFERENCES identity.refresh_tokens(id) ON DELETE SET NULL`
- `(session_id) REFERENCES identity.sessions(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (session_id) WHERE (used_at IS NULL)`
- unique `btree (token_hash)`
- `btree (replaced_by) WHERE (replaced_by IS NOT NULL)`
- `btree (session_id)`

Removal: hard delete.

### identity.one_time_tokens

Emailed links for verification, password reset and email change.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| purpose | text |  | yes |  |
| token_hash | bytea |  | yes |  |
| new_email | text |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes |  |
| used_at | timestamptz |  |  |  |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (token_hash)`
- `btree (user_id, purpose)`

Checks:

- `CHECK (((purpose = 'change_email'::text) = (new_email IS NOT NULL)))`
- `CHECK ((purpose = ANY (ARRAY['verify_email'::text, 'reset_password'::text, 'change_email'::text])))`

Removal: hard delete.

### identity.login_events

Login history, partitioned by month. Unknown emails are stored only as a hash.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| occurred_at | timestamptz | PK | yes | `now()` |
| user_id | uuid | FK |  |  |
| email_hash | bytea |  |  |  |
| outcome | text |  | yes |  |
| method | text |  | yes |  |
| ip | inet |  |  |  |
| user_agent | text |  |  |  |

Foreign keys:

- `(user_id) REFERENCES identity.users(id) ON DELETE SET NULL`

Unique constraints and indexes:

- primary key `btree (id, occurred_at)`
- `btree (ip, occurred_at DESC)`
- `btree (user_id, occurred_at DESC)`

Checks:

- `CHECK ((method = ANY (ARRAY['password'::text, 'google'::text, 'github'::text, 'refresh'::text])))`
- `CHECK ((outcome = ANY (ARRAY['success'::text, 'bad_password'::text, 'unknown_user'::text, 'mfa_failed'::text, 'throttled'::text, 'suspended'::text, 'token_reuse'::text])))`

Removal: append-only; whole months are dropped after the retention period.

### identity.platform_admins

Super Admins. Gives no access to tenant data without a core.support_access_grants row.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| user_id | uuid | PK, FK | yes |  |
| granted_by | uuid | FK |  |  |
| granted_at | timestamptz |  | yes | `now()` |
| revoked_at | timestamptz |  |  |  |

Foreign keys:

- `(granted_by) REFERENCES identity.users(id)`
- `(user_id) REFERENCES identity.users(id)`

Unique constraints and indexes:

- primary key `btree (user_id)`

Removal: hard delete.

## 2. Organizations and access

```mermaid
erDiagram
  database_clusters ||--o{ organizations : cluster_key
  organization_members ||--o{ invitations : invited_by
  organization_members ||--o{ team_members : user_id
  organizations ||--o{ invitations : org_id
  organizations ||--o{ organization_members : org_id
  organizations ||--o{ roles : org_id
  organizations ||--o{ support_access_grants : org_id
  organizations ||--o{ teams : org_id
  permissions ||--o{ role_permissions : permission_key
  permissions ||--o{ role_template_permissions : permission_key
  role_templates |o--o{ roles : system_key
  role_templates ||--o{ role_template_permissions : role_key
  roles ||--o{ invitations : role_id
  roles ||--o{ organization_members : role_id
  roles ||--o{ role_permissions : role_id
  teams ||--o{ team_members : team_id
  organizations {
    uuid id PK
    text name
    text status
    text cluster_key FK
  }
  organization_members {
    uuid org_id PK, FK
    uuid user_id PK, FK
    uuid role_id FK
    text status
  }
  roles {
    uuid org_id PK, FK
    uuid id PK
    text system_key FK
    text name
  }
  role_permissions {
    uuid org_id PK, FK
    uuid role_id PK, FK
    text permission_key PK, FK
  }
  permissions {
    text key PK
  }
  role_templates {
    text key PK
    text name
  }
  role_template_permissions {
    text role_key PK, FK
    text permission_key PK, FK
  }
  teams {
    uuid org_id PK, FK
    uuid id PK
    text name
  }
  team_members {
    uuid org_id PK, FK
    uuid team_id PK, FK
    uuid user_id PK, FK
  }
  invitations {
    uuid org_id PK, FK
    uuid id PK
    text email
    uuid role_id FK
    uuid invited_by FK
  }
  support_access_grants {
    uuid org_id PK, FK
    uuid id PK
    uuid operator_user_id FK
  }
  database_clusters {
    text key PK
  }
```

### core.organizations

A tenant. Settings that change behaviour are columns; preferences are in the settings document.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| slug | text |  | yes |  |
| name | text |  | yes |  |
| status | text |  | yes | `'active'::text` |
| cluster_key | text | FK | yes | `'primary'::text` |
| ai_enabled | boolean |  | yes | `true` |
| individual_analytics_enabled | boolean |  | yes | `false` |
| require_mfa | boolean |  | yes | `false` |
| settings | jsonb |  | yes | `'{}'::jsonb` |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |
| ai_member_credits_per_month | integer |  |  |  |

Notes: `ai_member_credits_per_month`: The most one person may use of the credits of all. No limit when empty.

Foreign keys:

- `(cluster_key) REFERENCES core.database_clusters(key)`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (slug)`
- `btree (cluster_key)`
- `btree (deleted_at) WHERE (deleted_at IS NOT NULL)`

Checks:

- `CHECK ((ai_member_credits_per_month > 0))`
- `CHECK (((length(name) >= 1) AND (length(name) <= 100)))`
- `CHECK ((jsonb_typeof(settings) = 'object'::text))`
- `CHECK ((slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$'::text))`
- `CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text])))`

Removal: soft delete with `deleted_at`, then purged after 30 days.

### core.organization_members

Membership. Kept with status removed, because tasks and history refer to it.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |
| role_id | uuid | FK | yes |  |
| role_scope | text | FK | yes | generated |
| status | text |  | yes | `'active'::text` |
| joined_at | timestamptz |  | yes | `now()` |
| removed_at | timestamptz |  |  |  |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(org_id, role_id, role_scope) REFERENCES core.roles(org_id, id, scope)`
- `(user_id) REFERENCES identity.users(id)`

Unique constraints and indexes:

- primary key `btree (org_id, user_id)`
- `btree (org_id, role_id)`
- `btree (user_id) WHERE (status = 'active'::text)`

Checks:

- `CHECK (((status = 'removed'::text) = (removed_at IS NOT NULL)))`
- `CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'removed'::text])))`

Removal: never removed on its own; `status` becomes `removed`.

### core.roles

Roles of one organization. Built-in roles have a system_key and cannot be changed by the application.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| system_key | text | FK |  |  |
| scope | text |  | yes |  |
| name | text |  | yes |  |
| description | text |  | yes | `''::text` |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(system_key) REFERENCES core.role_templates(key)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, scope, lower(name))`
- unique `btree (org_id, id, scope)`
- unique `btree (org_id, system_key)`

Checks:

- `CHECK (((length(name) >= 1) AND (length(name) <= 60)))`
- `CHECK ((scope = ANY (ARRAY['org'::text, 'project'::text])))`

Removal: hard delete.

### core.role_permissions

Permissions granted by a role.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| role_id | uuid | PK, FK | yes |  |
| permission_key | text | PK, FK | yes |  |

Foreign keys:

- `(org_id, role_id) REFERENCES core.roles(org_id, id) ON DELETE CASCADE`
- `(permission_key) REFERENCES core.permissions(key)`

Unique constraints and indexes:

- primary key `btree (org_id, role_id, permission_key)`
- `btree (permission_key)`

Removal: hard delete.

### core.permissions

Catalogue of permissions, mirrored from constants in code. Changed only by migration.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| key | text | PK | yes |  |
| scope | text |  | yes |  |
| description | text |  | yes |  |

Unique constraints and indexes:

- primary key `btree (key)`

Checks:

- `CHECK ((key ~ '^[a-z_]+\.[a-z_]+$'::text))`
- `CHECK ((scope = ANY (ARRAY['org'::text, 'project'::text])))`

Removal: hard delete.

### core.role_templates

Built-in roles, copied into each new organization.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| key | text | PK | yes |  |
| scope | text |  | yes |  |
| name | text |  | yes |  |
| description | text |  | yes |  |

Unique constraints and indexes:

- primary key `btree (key)`

Checks:

- `CHECK ((scope = ANY (ARRAY['org'::text, 'project'::text])))`

Removal: hard delete.

### core.role_template_permissions

Permissions of the built-in roles.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| role_key | text | PK, FK | yes |  |
| permission_key | text | PK, FK | yes |  |

Foreign keys:

- `(permission_key) REFERENCES core.permissions(key)`
- `(role_key) REFERENCES core.role_templates(key)`

Unique constraints and indexes:

- primary key `btree (role_key, permission_key)`
- `btree (permission_key)`

Removal: hard delete.

### core.teams

A named group of members.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| name | text |  | yes |  |
| description | text |  | yes | `''::text` |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, lower(name))`

Checks:

- `CHECK (((length(name) >= 1) AND (length(name) <= 80)))`

Removal: hard delete.

### core.team_members

Members of a team.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| team_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |
| is_lead | boolean |  | yes | `false` |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id, team_id) REFERENCES core.teams(org_id, id) ON DELETE CASCADE`
- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, team_id, user_id)`
- `btree (org_id, user_id)`

Removal: hard delete.

### core.invitations

Emailed invitations. Only a hash of the token is stored.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| email | text |  | yes |  |
| role_id | uuid | FK | yes |  |
| role_scope | text | FK | yes | generated |
| token_hash | bytea |  | yes |  |
| invited_by | uuid | FK | yes |  |
| created_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes |  |
| accepted_at | timestamptz |  |  |  |
| revoked_at | timestamptz |  |  |  |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(org_id, invited_by) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, role_id, role_scope) REFERENCES core.roles(org_id, id, scope)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, lower(email)) WHERE ((accepted_at IS NULL) AND (revoked_at IS NULL))`
- unique `btree (token_hash)`
- `btree (lower(email)) WHERE ((accepted_at IS NULL) AND (revoked_at IS NULL))`
- `btree (org_id, role_id)`

Checks:

- `CHECK ((length(email) <= 320))`
- `CHECK (((accepted_at IS NULL) OR (revoked_at IS NULL)))`

Removal: hard delete.

### core.support_access_grants

Time-limited access for a Super Admin to one organization, visible to the customer.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| operator_user_id | uuid | FK | yes |  |
| reason | text |  | yes |  |
| created_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes |  |
| revoked_at | timestamptz |  |  |  |

Foreign keys:

- `(operator_user_id) REFERENCES identity.users(id)`
- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- `btree (operator_user_id)`

Checks:

- `CHECK ((length(reason) >= 10))`
- `CHECK ((expires_at <= (created_at + '08:00:00'::interval)))`

Removal: hard delete.

### core.database_clusters

Where tenants can live. One entry today; a dedicated database for one customer would add another.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| key | text | PK | yes |  |
| description | text |  | yes |  |

Unique constraints and indexes:

- primary key `btree (key)`

Removal: hard delete.

## 3. Projects and tasks

```mermaid
erDiagram
  labels ||--o{ task_labels : label_id
  milestones |o--o{ tasks : milestone_id
  projects ||--o{ milestones : project_id
  projects ||--o{ project_members : project_id
  projects ||--o{ project_teams : project_id
  projects ||--o{ tasks : project_id
  projects ||--o{ workflow_statuses : project_id
  projects ||--o| project_counters : project_id
  roles ||--o{ project_members : role_id
  roles ||--o{ project_teams : role_id
  tasks |o--o{ tasks : parent_id
  tasks ||--o{ task_dependencies : blocked_task_id
  tasks ||--o{ task_dependencies : blocker_task_id
  tasks ||--o{ task_labels : task_id
  tasks ||--o{ task_watchers : task_id
  teams ||--o{ project_teams : team_id
  workflow_statuses ||--o{ tasks : status_id
  projects {
    uuid org_id PK, FK
    uuid id PK
    text key
    text name
    text status
    uuid lead_user_id FK
    uuid created_by FK
  }
  project_counters {
    uuid org_id PK, FK
    uuid project_id PK, FK
  }
  project_members {
    uuid org_id PK, FK
    uuid project_id PK, FK
    uuid user_id PK, FK
    uuid role_id FK
  }
  project_teams {
    uuid org_id PK, FK
    uuid project_id PK, FK
    uuid team_id PK, FK
    uuid role_id FK
  }
  milestones {
    uuid org_id PK, FK
    uuid id PK
    uuid project_id FK
    text name
  }
  workflow_statuses {
    uuid org_id PK, FK
    uuid id PK
    uuid project_id FK
    text name
  }
  tasks {
    uuid org_id PK, FK
    uuid id PK
    uuid project_id FK
    uuid parent_id FK
    text title
    uuid status_id FK
    uuid milestone_id FK
    uuid assignee_user_id FK
    uuid created_by FK
  }
  task_dependencies {
    uuid org_id PK, FK
    uuid blocker_task_id PK, FK
    uuid blocked_task_id PK, FK
    uuid created_by FK
  }
  labels {
    uuid org_id PK, FK
    uuid id PK
    text name
  }
  task_labels {
    uuid org_id PK, FK
    uuid task_id PK, FK
    uuid label_id PK, FK
  }
  task_watchers {
    uuid org_id PK, FK
    uuid task_id PK, FK
    uuid user_id PK, FK
  }
```

### core.projects

A project. The key prefixes task numbers, such as ENG-42, and stays reserved until the project is purged.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| key | text |  | yes |  |
| name | text |  | yes |  |
| description | text |  | yes | `''::text` |
| status | text |  | yes | `'active'::text` |
| visibility | text |  | yes | `'org'::text` |
| lead_user_id | uuid | FK |  |  |
| start_date | date |  |  |  |
| due_date | date |  |  |  |
| archived_at | timestamptz |  |  |  |
| created_by | uuid | FK | yes |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id, created_by) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id) REFERENCES core.organizations(id)`
- `(org_id, lead_user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, key)`
- `btree (deleted_at) WHERE (deleted_at IS NOT NULL)`

Checks:

- `CHECK ((due_date >= start_date))`
- `CHECK ((length(description) <= 20000))`
- `CHECK ((key ~ '^[A-Z][A-Z0-9]{1,9}$'::text))`
- `CHECK (((length(name) >= 1) AND (length(name) <= 120)))`
- `CHECK ((status = ANY (ARRAY['planned'::text, 'active'::text, 'paused'::text, 'completed'::text, 'cancelled'::text])))`
- `CHECK ((visibility = ANY (ARRAY['org'::text, 'private'::text])))`

Removal: soft delete with `deleted_at`, then purged after 30 days.

### core.project_counters

Last task number issued in a project.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| project_id | uuid | PK, FK | yes |  |
| last_task_number | integer |  | yes | `0` |

Foreign keys:

- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, project_id)`

Removal: hard delete.

### core.project_members

A person's role in one project.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| project_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |
| role_id | uuid | FK | yes |  |
| role_scope | text | FK | yes | generated |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`
- `(org_id, role_id, role_scope) REFERENCES core.roles(org_id, id, scope)`
- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, project_id, user_id)`
- `btree (org_id, role_id)`
- `btree (org_id, user_id)`

Removal: hard delete.

### core.project_teams

A role given to every member of a team in one project.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| project_id | uuid | PK, FK | yes |  |
| team_id | uuid | PK, FK | yes |  |
| role_id | uuid | FK | yes |  |
| role_scope | text | FK | yes | generated |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`
- `(org_id, role_id, role_scope) REFERENCES core.roles(org_id, id, scope)`
- `(org_id, team_id) REFERENCES core.teams(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, project_id, team_id)`
- `btree (org_id, role_id)`
- `btree (org_id, team_id)`

Removal: hard delete.

### core.milestones

A dated goal within a project.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| project_id | uuid | FK | yes |  |
| name | text |  | yes |  |
| description | text |  | yes | `''::text` |
| due_date | date |  |  |  |
| completed_at | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, project_id, id)`

Checks:

- `CHECK (((length(name) >= 1) AND (length(name) <= 120)))`

Removal: hard delete.

### core.workflow_statuses

Kanban columns of a project. Reports use the category, so teams can name columns freely.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| project_id | uuid | FK | yes |  |
| name | text |  | yes |  |
| category | text |  | yes |  |
| position | integer |  | yes |  |
| wip_limit | integer |  |  |  |

Foreign keys:

- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, project_id, lower(name))`
- unique `btree (org_id, project_id, id)`

Checks:

- `CHECK ((category = ANY (ARRAY['backlog'::text, 'todo'::text, 'in_progress'::text, 'done'::text, 'cancelled'::text])))`
- `CHECK (((length(name) >= 1) AND (length(name) <= 40)))`
- `CHECK ((wip_limit > 0))`

Removal: hard delete.

### core.tasks

Tasks and subtasks. A subtask is a task with a parent_id.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| project_id | uuid | FK | yes |  |
| number | integer |  | yes |  |
| parent_id | uuid | FK |  |  |
| is_subtask | boolean |  | yes | generated |
| parent_is_subtask | boolean | FK |  | generated |
| title | text |  | yes |  |
| description | text |  | yes | `''::text` |
| status_id | uuid | FK | yes |  |
| priority | smallint |  | yes | `0` |
| milestone_id | uuid | FK |  |  |
| assignee_user_id | uuid | FK |  |  |
| rank | text |  | yes |  |
| estimate | numeric(6,2) |  |  |  |
| start_date | date |  |  |  |
| due_date | date |  |  |  |
| completed_at | timestamptz |  |  |  |
| source | text |  | yes | `'user'::text` |
| created_by | uuid | FK | yes |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |
| search | tsvector |  | yes | generated |

Notes: `priority`: 0 none, 1 low, 2 medium, 3 high, 4 urgent. `rank`: Fractional position within a column. Moving a card updates one row. Sorted bytewise.

Foreign keys:

- `(org_id, assignee_user_id) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, created_by) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, project_id) REFERENCES core.projects(org_id, id)`
- `(org_id, project_id, milestone_id) REFERENCES core.milestones(org_id, project_id, id) ON DELETE SET NULL (milestone_id), deferrable`
- `(org_id, project_id, status_id) REFERENCES core.workflow_statuses(org_id, project_id, id), deferrable`
- `(org_id, project_id, parent_id, parent_is_subtask) REFERENCES core.tasks(org_id, project_id, id, is_subtask), deferrable`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, project_id, id, is_subtask)`
- unique `btree (org_id, project_id, number)`
- `btree (org_id, assignee_user_id, id) WHERE (deleted_at IS NULL)`
- `btree (org_id, assignee_user_id, due_date, id) WHERE ((deleted_at IS NULL) AND (completed_at IS NULL))`
- `btree (org_id, project_id, status_id, rank, id)`
- `btree (org_id, due_date, id) WHERE ((deleted_at IS NULL) AND (completed_at IS NULL) AND (due_date IS NOT NULL))`
- `btree (org_id, project_id, milestone_id) WHERE (milestone_id IS NOT NULL)`
- `btree (org_id, project_id, parent_id) WHERE (parent_id IS NOT NULL)`
- `btree (deleted_at) WHERE (deleted_at IS NOT NULL)`
- `btree (org_id, project_id, updated_at DESC, id DESC) WHERE (deleted_at IS NULL)`
- `gin (org_id, search)`

Checks:

- `CHECK ((due_date >= start_date))`
- `CHECK ((length(description) <= 50000))`
- `CHECK ((estimate >= (0)::numeric))`
- `CHECK ((number > 0))`
- `CHECK (((priority >= 0) AND (priority <= 4)))`
- `CHECK ((source = ANY (ARRAY['user'::text, 'ai'::text, 'import'::text])))`
- `CHECK (((length(title) >= 1) AND (length(title) <= 300)))`

Removal: soft delete with `deleted_at`, then purged after 30 days.

### core.task_dependencies

Blocker and blocked pairs. May cross projects within an organization. Never forms a cycle.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| blocker_task_id | uuid | PK, FK | yes |  |
| blocked_task_id | uuid | PK, FK | yes |  |
| created_by | uuid | FK | yes |  |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id, blocked_task_id) REFERENCES core.tasks(org_id, id) ON DELETE CASCADE`
- `(org_id, blocker_task_id) REFERENCES core.tasks(org_id, id) ON DELETE CASCADE`
- `(org_id, created_by) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, blocker_task_id, blocked_task_id)`
- `btree (org_id, blocked_task_id)`

Checks:

- `CHECK ((blocker_task_id <> blocked_task_id))`

Removal: hard delete.

### core.labels

Labels shared by all projects of an organization.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| name | text |  | yes |  |
| color | text |  | yes |  |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, lower(name))`

Checks:

- `CHECK ((color ~ '^#[0-9a-f]{6}$'::text))`
- `CHECK (((length(name) >= 1) AND (length(name) <= 50)))`

Removal: hard delete.

### core.task_labels

Labels on a task.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| task_id | uuid | PK, FK | yes |  |
| label_id | uuid | PK, FK | yes |  |

Foreign keys:

- `(org_id, label_id) REFERENCES core.labels(org_id, id) ON DELETE CASCADE`
- `(org_id, task_id) REFERENCES core.tasks(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, task_id, label_id)`
- `btree (org_id, label_id)`

Removal: hard delete.

### core.task_watchers

People notified about changes to a task.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| task_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |

Foreign keys:

- `(org_id, task_id) REFERENCES core.tasks(org_id, id) ON DELETE CASCADE`
- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, task_id, user_id)`

Removal: hard delete.

## 4. Collaboration

```mermaid
erDiagram
  comments |o--o{ attachments : task_id_comment_id
  comments ||--o{ comment_mentions : comment_id
  projects |o--o{ notifications : project_id
  tasks |o--o{ notifications : task_id
  tasks ||--o{ attachments : task_id
  tasks ||--o{ comments : task_id
  comments {
    uuid org_id PK, FK
    uuid id PK
    uuid task_id FK
    uuid author_user_id FK
  }
  comment_mentions {
    uuid org_id PK, FK
    uuid comment_id PK, FK
    uuid user_id PK, FK
  }
  attachments {
    uuid org_id PK, FK
    uuid id PK
    uuid task_id FK
    uuid comment_id FK
    uuid uploaded_by FK
  }
  task_activity {
    uuid org_id PK, FK
    uuid id PK
    timestamptz occurred_at PK
    uuid actor_user_id FK
  }
  notifications {
    uuid org_id PK, FK
    uuid id PK
    uuid recipient_user_id FK
    text type
    uuid project_id FK
    uuid task_id FK
    uuid actor_user_id FK
    boolean email
  }
  notification_preferences {
    uuid org_id PK, FK
    uuid user_id PK, FK
    text type PK
    boolean email
  }
```

### core.comments

Comments on a task, in Markdown. IDs are time-ordered, so sorting by id is sorting by creation.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| task_id | uuid | FK | yes |  |
| author_user_id | uuid | FK | yes |  |
| body | text |  | yes |  |
| edited_at | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id, author_user_id) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, task_id) REFERENCES core.tasks(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, task_id, id)`
- `btree (deleted_at) WHERE (deleted_at IS NOT NULL)`

Checks:

- `CHECK (((length(body) >= 1) AND (length(body) <= 20000)))`

Removal: soft delete with `deleted_at`, then purged after 30 days.

### core.comment_mentions

People mentioned in a comment.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| comment_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |

Foreign keys:

- `(org_id, comment_id) REFERENCES core.comments(org_id, id) ON DELETE CASCADE`
- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, comment_id, user_id)`

Removal: hard delete.

### core.attachments

Files stored in S3. Downloadable only once scan_status is clean.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| task_id | uuid | FK | yes |  |
| comment_id | uuid | FK |  |  |
| uploaded_by | uuid | FK | yes |  |
| file_name | text |  | yes |  |
| content_type | text |  | yes |  |
| size_bytes | bigint |  | yes |  |
| storage_key | text |  | yes |  |
| sha256 | bytea |  |  |  |
| scan_status | text |  | yes | `'pending'::text` |
| created_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| object_purged_at | timestamptz |  |  |  |

Notes: `object_purged_at`: When the file itself was deleted from storage. The row can only be deleted after this.

Foreign keys:

- `(org_id, task_id, comment_id) REFERENCES core.comments(org_id, task_id, id) ON DELETE SET NULL (comment_id)`
- `(org_id, task_id) REFERENCES core.tasks(org_id, id)`
- `(org_id, uploaded_by) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (storage_key)`
- `btree (deleted_at) WHERE (deleted_at IS NOT NULL)`
- `btree (org_id) INCLUDE (size_bytes) WHERE (object_purged_at IS NULL)`
- `btree (org_id, task_id, comment_id)`
- `btree (created_at) WHERE ((object_purged_at IS NULL) AND (scan_status <> 'clean'::text))`

Checks:

- `CHECK (((length(file_name) >= 1) AND (length(file_name) <= 255)))`
- `CHECK ((storage_key ~~ (('org/'::text || org_id) || '/%'::text)))`
- `CHECK ((scan_status = ANY (ARRAY['pending'::text, 'clean'::text, 'infected'::text, 'failed'::text])))`
- `CHECK ((length(sha256) = 32))`
- `CHECK (((size_bytes >= 1) AND (size_bytes <= 104857600)))`

Removal: soft delete with `deleted_at`, then purged after 30 days.

### core.task_activity

What changed on a task, for people to read. Partitioned by month and append-only. An AI entry names the person who approved it.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| occurred_at | timestamptz | PK | yes | `now()` |
| project_id | uuid |  | yes |  |
| task_id | uuid |  | yes |  |
| actor_user_id | uuid | FK |  |  |
| actor_type | text |  | yes | `'user'::text` |
| action | text |  | yes |  |
| changes | jsonb |  | yes | `'{}'::jsonb` |

Foreign keys:

- `(org_id, actor_user_id) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id, occurred_at)`
- `btree (org_id, project_id, occurred_at DESC)`
- `btree (org_id, task_id, occurred_at DESC)`

Checks:

- `CHECK (((actor_type = 'system'::text) OR (actor_user_id IS NOT NULL)))`
- `CHECK ((actor_type = ANY (ARRAY['user'::text, 'ai'::text, 'system'::text])))`

Removal: append-only; whole months are dropped after the retention period.

### core.notifications

In-app notifications. Removed after 90 days.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| recipient_user_id | uuid | FK | yes |  |
| type | text |  | yes |  |
| dedupe_key | text |  | yes |  |
| data | jsonb |  | yes | `'{}'::jsonb` |
| created_at | timestamptz |  | yes | `now()` |
| read_at | timestamptz |  |  |  |
| project_id | uuid | FK |  |  |
| task_id | uuid | FK |  |  |
| actor_user_id | uuid | FK |  |  |
| in_app | boolean |  | yes | `true` |
| email | boolean |  | yes | `false` |
| email_event_id | uuid |  |  |  |

Notes: `data`: The rest: IDs, and a status by its name at that moment. No text that people wrote. `in_app`: False for someone who only wants the email. `email_event_id`: The event whose email includes this one. Set before sending, so two jobs never send the same notification.

Foreign keys:

- `(actor_user_id) REFERENCES identity.users(id)`
- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`
- `(org_id, recipient_user_id) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, task_id) REFERENCES core.tasks(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, recipient_user_id, dedupe_key)`
- `brin (created_at)`
- `btree (org_id, recipient_user_id, id DESC)`
- `btree (org_id, project_id) WHERE (project_id IS NOT NULL)`
- `btree (org_id, task_id) WHERE (task_id IS NOT NULL)`
- `btree (org_id, recipient_user_id) WHERE (read_at IS NULL)`

Removal: hard delete.

### core.notification_preferences

Choices that differ from the default. No row means the default applies.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |
| type | text | PK | yes |  |
| in_app | boolean |  | yes | `true` |
| email | boolean |  | yes | `true` |

Foreign keys:

- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, user_id, type)`

Removal: hard delete.

## 5. Events, audit and security

```mermaid
erDiagram
  outbox_events {
    uuid id PK
    uuid org_id FK
    text type
  }
  processed_events {
    text consumer PK
    uuid event_id PK
    uuid org_id FK
  }
  idempotency_keys {
    uuid id PK
    uuid user_id FK
    uuid org_id FK
    text key
  }
  audit_logs {
    uuid org_id PK, FK
    uuid id PK
    timestamptz occurred_at PK
    uuid actor_user_id FK
  }
  security_alerts {
    uuid org_id PK, FK
    uuid id PK
    uuid user_id FK
    text status
    uuid resolved_by FK
  }
```

### core.outbox_events

Events saved in the same transaction as the change they describe. org_id is null for events about a user, such as registration.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| org_id | uuid | FK |  |  |
| type | text |  | yes |  |
| aggregate_id | uuid |  | yes |  |
| aggregate_version | integer |  |  |  |
| payload | jsonb |  | yes |  |
| trace_context | jsonb |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| published_at | timestamptz |  |  |  |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (id)`
- `btree (org_id)`
- `btree (published_at) WHERE (published_at IS NOT NULL)`
- `btree (created_at) WHERE (published_at IS NULL)`

Removal: hard delete.

### core.processed_events

Which consumer has applied which event. Makes redelivery harmless.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| consumer | text | PK | yes |  |
| event_id | uuid | PK | yes |  |
| org_id | uuid | FK |  |  |
| processed_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (consumer, event_id)`
- `btree (org_id)`
- `btree (processed_at)`

Removal: hard delete.

### core.idempotency_keys

Saved responses for retried POST requests. No response yet means the first attempt is still running.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| org_id | uuid | FK |  |  |
| key | text |  | yes |  |
| request_hash | bytea |  | yes |  |
| response_status | integer |  |  |  |
| response_body | jsonb |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes | `(now() + '24:00:00'::interval)` |
| applied_at | timestamptz |  |  |  |

Notes: `applied_at`: When the change was committed. Set without a response, it means the change went through but its answer was lost.

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(user_id) REFERENCES identity.users(id)`

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (user_id, org_id, key) NULLS NOT DISTINCT`
- `btree (expires_at)`
- `btree (org_id)`

Checks:

- `CHECK (((length(key) >= 8) AND (length(key) <= 200)))`

Removal: hard delete.

### core.audit_logs

Security-relevant actions, for administrators. The application can add rows but not change or remove them. Partitioned by month.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| occurred_at | timestamptz | PK | yes | `now()` |
| actor_type | text |  | yes |  |
| actor_user_id | uuid | FK |  |  |
| action | text |  | yes |  |
| target_type | text |  | yes |  |
| target_id | uuid |  |  |  |
| metadata | jsonb |  | yes | `'{}'::jsonb` |
| ip | inet |  |  |  |
| request_id | text |  |  |  |

Foreign keys:

- `(actor_user_id) REFERENCES identity.users(id)`
- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id, occurred_at)`
- `btree (org_id, action, occurred_at DESC)`
- `btree (org_id, actor_user_id, occurred_at DESC)`
- `btree (org_id, target_id, occurred_at DESC)`
- `btree (org_id, occurred_at DESC)`

Checks:

- `CHECK ((actor_type = ANY (ARRAY['user'::text, 'support'::text, 'ai'::text, 'system'::text])))`

Removal: append-only; whole months are dropped after the retention period.

### core.security_alerts

Raised by rules such as mass export or a burst of role changes.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| rule | text |  | yes |  |
| severity | text |  | yes |  |
| user_id | uuid | FK |  |  |
| details | jsonb |  | yes | `'{}'::jsonb` |
| status | text |  | yes | `'open'::text` |
| created_at | timestamptz |  | yes | `now()` |
| resolved_by | uuid | FK |  |  |
| resolved_at | timestamptz |  |  |  |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(resolved_by) REFERENCES identity.users(id)`
- `(user_id) REFERENCES identity.users(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- `btree (org_id, created_at DESC) WHERE (status = 'open'::text)`

Checks:

- `CHECK ((severity = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])))`
- `CHECK ((status = ANY (ARRAY['open'::text, 'dismissed'::text, 'resolved'::text])))`

Removal: hard delete.

## 6. Billing

```mermaid
erDiagram
  invoices |o--o{ payments : invoice_id
  plans ||--o{ plan_limits : plan_key
  plans ||--o{ subscriptions : plan_key
  subscriptions |o--o{ invoices : subscription_id
  plans {
    text key PK
    text name
  }
  plan_limits {
    text plan_key PK, FK
    text metric PK
  }
  limit_overrides {
    uuid org_id PK, FK
    text metric PK
  }
  billing_customers {
    uuid org_id PK, FK
    text provider
  }
  subscriptions {
    uuid org_id PK, FK
    uuid id PK
    text plan_key FK
    text status
  }
  invoices {
    uuid org_id PK, FK
    uuid id PK
    uuid subscription_id FK
    text status
  }
  payments {
    uuid org_id PK, FK
    uuid id PK
    uuid invoice_id FK
    text status
  }
  usage_counters {
    uuid org_id PK, FK
    text metric PK
    date period_start PK
  }
  usage_warnings {
    uuid org_id PK, FK
    text metric PK
    date month PK
  }
  webhook_events {
    uuid id PK
    text provider
    text type
  }
```

### core.plans

Plans on offer. Prices live with the payment provider, so the two cannot disagree.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| key | text | PK | yes |  |
| name | text |  | yes |  |
| position | integer |  | yes |  |
| provider_product_id | text |  |  |  |
| is_public | boolean |  | yes | `true` |

Unique constraints and indexes:

- primary key `btree (key)`
- unique `btree (provider_product_id)`

Removal: hard delete.

### core.plan_limits

Limit for each plan. A null max_value means unlimited.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| plan_key | text | PK, FK | yes |  |
| metric | text | PK | yes |  |
| max_value | bigint |  |  |  |

Foreign keys:

- `(plan_key) REFERENCES core.plans(key)`

Unique constraints and indexes:

- primary key `btree (plan_key, metric)`

Checks:

- `CHECK ((max_value >= 0))`
- `CHECK ((metric = ANY (ARRAY['seats'::text, 'projects'::text, 'storage_bytes'::text, 'api_requests_per_minute'::text, 'ai_credits_per_month'::text, 'audit_retention_days'::text])))`

Removal: hard delete.

### core.limit_overrides

Limits negotiated with one organization.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| metric | text | PK | yes |  |
| max_value | bigint |  |  |  |
| reason | text |  | yes |  |
| expires_at | timestamptz |  |  |  |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, metric)`

Checks:

- `CHECK ((max_value >= 0))`
- `CHECK ((metric = ANY (ARRAY['seats'::text, 'projects'::text, 'storage_bytes'::text, 'api_requests_per_minute'::text, 'ai_credits_per_month'::text, 'audit_retention_days'::text])))`

Removal: hard delete.

### core.billing_customers

Links an organization to its customer record at the payment provider.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| provider | text |  | yes | `'stripe'::text` |
| provider_customer_id | text |  | yes |  |
| billing_email | text |  | yes |  |
| created_at | timestamptz |  | yes | `now()` |
| checkout_started_at | timestamptz |  |  |  |
| synced_at | timestamptz |  |  |  |

Notes: `checkout_started_at`: For a few days after this, the check for lost webhooks looks for a purchase whose webhook never arrived. `synced_at`: When we last asked the provider for the present state. The answer to an earlier question is ignored.

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id)`
- unique `btree (provider, provider_customer_id)`

Checks:

- `CHECK ((provider = 'stripe'::text))`

Removal: hard delete.

### core.subscriptions

Subscription history, with at most one live row. Without one the Free plan applies. A row without a provider ID was granted by hand.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| plan_key | text | FK | yes |  |
| status | text |  | yes |  |
| provider_subscription_id | text |  |  |  |
| seats | integer |  | yes | `1` |
| current_period_start | timestamptz |  |  |  |
| current_period_end | timestamptz |  |  |  |
| trial_ends_at | timestamptz |  |  |  |
| cancel_at_period_end | boolean |  | yes | `false` |
| cancelled_at | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |
| self_service | boolean |  | yes | `false` |
| billing_interval | text |  |  |  |
| currency | text |  |  |  |
| unit_amount_minor | bigint |  |  |  |
| trial_reminded_at | timestamptz |  |  |  |
| plan_changed_at | timestamptz |  | yes | `now()` |

Notes: `self_service`: Bought in the product: seats follow the members, and the owner may change it. False if arranged by hand. `unit_amount_minor`: Price of one seat for one interval, as this customer pays it. `plan_changed_at`: Last change of plan or status. Unlike updated_at, it does not move with every new member.

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(plan_key) REFERENCES core.plans(key)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id) WHERE (status <> 'cancelled'::text)`
- unique `btree (provider_subscription_id)`
- `btree (plan_key)`

Checks:

- `CHECK ((billing_interval = ANY (ARRAY['month'::text, 'year'::text])))`
- `CHECK (((status = 'cancelled'::text) = (cancelled_at IS NOT NULL)))`
- `CHECK ((currency ~ '^[a-z]{3}$'::text))`
- `CHECK ((current_period_end > current_period_start))`
- `CHECK ((seats > 0))`
- `CHECK ((status = ANY (ARRAY['trialing'::text, 'active'::text, 'past_due'::text, 'unpaid'::text, 'incomplete'::text, 'cancelled'::text])))`
- `CHECK ((unit_amount_minor >= 0))`

Removal: hard delete.

### core.invoices

Copy of the provider's invoices, for display. The provider is authoritative.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| subscription_id | uuid | FK |  |  |
| provider_invoice_id | text |  | yes |  |
| number | text |  |  |  |
| status | text |  | yes |  |
| currency | text |  | yes |  |
| subtotal_minor | bigint |  | yes |  |
| tax_minor | bigint |  | yes | `0` |
| total_minor | bigint |  | yes |  |
| amount_paid_minor | bigint |  | yes | `0` |
| issued_at | timestamptz |  | yes |  |
| due_at | timestamptz |  |  |  |
| paid_at | timestamptz |  |  |  |
| synced_at | timestamptz |  | yes | `now()` |

Notes: `synced_at`: When we asked the provider. An older answer never replaces a newer one.

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(org_id, subscription_id) REFERENCES core.subscriptions(org_id, id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (provider_invoice_id)`
- `btree (org_id, issued_at DESC)`
- `btree (org_id, subscription_id)`

Checks:

- `CHECK ((currency ~ '^[a-z]{3}$'::text))`
- `CHECK ((status = ANY (ARRAY['draft'::text, 'open'::text, 'paid'::text, 'void'::text, 'uncollectible'::text])))`

Removal: hard delete.

### core.payments

Payment history. Card brand and last four digits only; card numbers never reach us.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| invoice_id | uuid | FK |  |  |
| provider_payment_id | text |  | yes |  |
| status | text |  | yes |  |
| currency | text |  | yes |  |
| amount_minor | bigint |  | yes |  |
| refunded_minor | bigint |  | yes | `0` |
| failure_code | text |  |  |  |
| card_brand | text |  |  |  |
| card_last4 | text |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| synced_at | timestamptz |  | yes | `now()` |

Notes: `synced_at`: When we asked the provider. An older answer never replaces a newer one.

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`
- `(org_id, invoice_id) REFERENCES core.invoices(org_id, id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (provider_payment_id)`
- `btree (org_id, invoice_id)`
- `btree (org_id, created_at DESC)`

Checks:

- `CHECK ((amount_minor >= 0))`
- `CHECK ((card_last4 ~ '^[0-9]{4}$'::text))`
- `CHECK (((refunded_minor >= 0) AND (refunded_minor <= amount_minor)))`
- `CHECK ((currency ~ '^[a-z]{3}$'::text))`
- `CHECK ((status = ANY (ARRAY['pending'::text, 'succeeded'::text, 'failed'::text, 'refunded'::text, 'partially_refunded'::text, 'disputed'::text])))`

Removal: hard delete.

### core.usage_counters

Usage against limits that cannot be counted from other rows. AI credits are reserved, then settled.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| metric | text | PK | yes |  |
| period_start | date | PK | yes | `'-infinity'::date` |
| used | bigint |  | yes | `0` |
| reserved | bigint |  | yes | `0` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, metric, period_start)`

Checks:

- `CHECK ((reserved >= 0))`
- `CHECK ((used >= 0))`

Removal: hard delete.

### core.usage_warnings

Warnings that 80% of a limit is used. At most one a month for each limit.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| metric | text | PK | yes |  |
| month | date | PK | yes | `(date_trunc('month'::text, (now() AT TIME ZONE 'UTC'::text)))::date` |
| warned_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, metric, month)`

Checks:

- `CHECK ((metric = ANY (ARRAY['storage_bytes'::text, 'ai_credits_per_month'::text])))`

Removal: hard delete.

### core.webhook_events

Verified webhooks of the last 30 days, so that one delivered twice counts once.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| id | uuid | PK | yes | `uuidv7()` |
| provider | text |  | yes |  |
| provider_event_id | text |  | yes |  |
| type | text |  | yes |  |
| received_at | timestamptz |  | yes | `now()` |

Unique constraints and indexes:

- primary key `btree (id)`
- unique `btree (provider, provider_event_id)`

Removal: hard delete.

## 7. Analytics

```mermaid
erDiagram
  projects ||--o{ daily_project_stats : project_id
  daily_project_stats {
    uuid org_id PK, FK
    uuid project_id PK, FK
    date day PK
  }
  daily_member_stats {
    uuid org_id PK, FK
    uuid user_id PK, FK
    date day PK
  }
  saved_reports {
    uuid org_id PK, FK
    uuid id PK
    text name
    uuid created_by FK
  }
```

### core.daily_project_stats

Daily totals per project, recalculated from tasks. Dashboards read this and never scan tasks.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| project_id | uuid | PK, FK | yes |  |
| day | date | PK | yes |  |
| tasks_created | integer |  | yes | `0` |
| tasks_completed | integer |  | yes | `0` |
| tasks_open | integer |  | yes | `0` |
| tasks_overdue | integer |  | yes | `0` |
| cycle_seconds_total | bigint |  | yes | `0` |

Foreign keys:

- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, project_id, day)`
- `btree (org_id, day)`

Removal: hard delete.

### core.daily_member_stats

Daily totals per person. Individual rows are shown only if the organization enables it.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| user_id | uuid | PK, FK | yes |  |
| day | date | PK | yes |  |
| tasks_completed | integer |  | yes | `0` |
| comments_added | integer |  | yes | `0` |

Foreign keys:

- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id)`

Unique constraints and indexes:

- primary key `btree (org_id, user_id, day)`
- `btree (org_id, day)`

Removal: hard delete.

### core.saved_reports

Custom reports: chosen metrics, filters and grouping. Never contains SQL.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| name | text |  | yes |  |
| definition | jsonb |  | yes |  |
| is_shared | boolean |  | yes | `false` |
| created_by | uuid | FK | yes |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id, created_by) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id) REFERENCES core.organizations(id)`

Unique constraints and indexes:

- primary key `btree (org_id, id)`

Checks:

- `CHECK ((jsonb_typeof(definition) = 'object'::text))`
- `CHECK (((length(name) >= 1) AND (length(name) <= 120)))`

Removal: hard delete.

## 8. AI

```mermaid
erDiagram
  ai_requests ||--o{ ai_proposals : run_id
  conversations ||--o{ runs : conversation_id
  projects |o--o{ ai_requests : project_id
  projects ||--o{ ai_proposals : project_id
  runs ||--o{ messages : conversation_id_run_id
  runs ||--o{ run_steps : run_id
  conversations {
    uuid org_id PK
    uuid id PK
    text title
  }
  runs {
    uuid org_id PK, FK
    uuid id PK
    uuid conversation_id FK
    text status
  }
  messages {
    uuid org_id PK, FK
    uuid conversation_id PK, FK
    integer seq PK
    uuid run_id FK
  }
  run_steps {
    uuid org_id PK, FK
    uuid run_id PK, FK
    integer seq PK
  }
  preferences {
    uuid org_id PK
    uuid id PK
  }
  chunks {
    uuid org_id PK
    uuid id PK
  }
  model_prices {
    text model PK
    date effective_from PK
  }
  ai_requests {
    uuid org_id PK, FK
    uuid id PK
    uuid user_id FK
    uuid project_id FK
    text status
  }
  ai_proposals {
    uuid org_id PK, FK
    uuid id PK
    uuid run_id FK
    uuid project_id FK
    uuid requested_by FK
    text status
    uuid decided_by FK
  }
  ai_indexing {
    uuid org_id PK, FK
  }
```

### ai.conversations

A person's conversation with the assistant. Every run belongs to one.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid |  | yes |  |
| project_id | uuid |  |  |  |
| title | text |  | yes | `''::text` |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| deleted_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- `btree (deleted_at) WHERE (deleted_at IS NOT NULL)`
- `btree (updated_at)`
- `btree (org_id, user_id, updated_at DESC) WHERE (deleted_at IS NULL)`

Removal: soft delete with `deleted_at`, then purged after 30 days.

### ai.runs

One execution of an AI feature, and the queue workers claim from. Costs are in millionths of a dollar.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| conversation_id | uuid | FK | yes |  |
| user_id | uuid |  | yes |  |
| feature | text |  | yes |  |
| status | text |  | yes | `'queued'::text` |
| model | text |  | yes |  |
| prompt_version | text |  | yes |  |
| max_steps | integer |  | yes | `20` |
| max_cost_micros | bigint |  | yes |  |
| cost_micros | bigint |  | yes | `0` |
| attempts | integer |  | yes | `0` |
| lease_owner | text |  |  |  |
| lease_expires_at | timestamptz |  |  |  |
| approval_expires_at | timestamptz |  |  |  |
| error_code | text |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| started_at | timestamptz |  |  |  |
| finished_at | timestamptz |  |  |  |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |
| project_id | uuid |  |  |  |
| input | jsonb |  | yes | `'{}'::jsonb` |
| output | jsonb |  |  |  |
| draft | text |  | yes | `''::text` |
| waiting_for | jsonb |  |  |  |
| not_before | timestamptz |  |  |  |
| cancel_requested_at | timestamptz |  |  |  |

Notes: `input`: What was asked: text, project and period. `output`: The checked answer that people see, with its sources. `draft`: The part of the answer written so far, shown while it is being written. `waiting_for`: Proposals that a person still has to decide, and the results of the other tools of that turn.

Foreign keys:

- `(org_id, conversation_id) REFERENCES ai.conversations(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, conversation_id, id)`
- `btree (approval_expires_at) WHERE (status = 'awaiting_approval'::text)`
- `btree (org_id, conversation_id, created_at)`
- `btree (lease_expires_at) WHERE (status = 'running'::text)`
- `btree (created_at) WHERE (status = 'queued'::text)`
- `btree (org_id, user_id, created_at DESC)`

Checks:

- `CHECK ((cost_micros >= 0))`
- `CHECK ((feature = ANY (ARRAY['chat'::text, 'task_generation'::text, 'planning'::text, 'prioritization'::text, 'delay_analysis'::text, 'progress_report'::text, 'summary'::text, 'search'::text, 'next_actions'::text])))`
- `CHECK (((status = ANY (ARRAY['succeeded'::text, 'failed'::text, 'cancelled'::text])) = (finished_at IS NOT NULL)))`
- `CHECK (((status = 'running'::text) = ((lease_owner IS NOT NULL) AND (lease_expires_at IS NOT NULL))))`
- `CHECK ((max_cost_micros > 0))`
- `CHECK (((max_steps >= 1) AND (max_steps <= 100)))`
- `CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'awaiting_approval'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text])))`

Removal: hard delete.

### ai.messages

The exact transcript exchanged with the model. Append-only, because edited history is rejected on resume.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| conversation_id | uuid | PK, FK | yes |  |
| seq | integer | PK | yes |  |
| run_id | uuid | FK | yes |  |
| role | text |  | yes |  |
| content | jsonb |  | yes |  |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id, conversation_id, run_id) REFERENCES ai.runs(org_id, conversation_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, conversation_id, seq)`
- `btree (org_id, conversation_id, run_id)`

Checks:

- `CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text, 'system'::text])))`
- `CHECK ((seq > 0))`

Removal: hard delete.

### ai.run_steps

Execution history: one row per model call or tool call, with tokens, cost and duration.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| run_id | uuid | PK, FK | yes |  |
| seq | integer | PK | yes |  |
| kind | text |  | yes |  |
| model | text |  |  |  |
| stop_reason | text |  |  |  |
| input_tokens | integer |  |  |  |
| output_tokens | integer |  |  |  |
| cache_read_tokens | integer |  |  |  |
| cache_write_tokens | integer |  |  |  |
| cost_micros | bigint |  | yes | `0` |
| tool_name | text |  |  |  |
| tool_use_id | text |  |  |  |
| tool_outcome | text |  |  |  |
| duration_ms | integer |  | yes |  |
| created_at | timestamptz |  | yes | `now()` |

Foreign keys:

- `(org_id, run_id) REFERENCES ai.runs(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, run_id, seq)`

Checks:

- `CHECK ((kind = ANY (ARRAY['model'::text, 'tool'::text])))`
- `CHECK ((seq > 0))`
- `CHECK ((((kind = 'model'::text) AND (model IS NOT NULL) AND (input_tokens IS NOT NULL) AND (output_tokens IS NOT NULL)) OR ((kind = 'tool'::text) AND (tool_name IS NOT NULL) AND (tool_use_id IS NOT NULL) AND (tool_outcome IS NOT NULL))))`
- `CHECK ((tool_outcome = ANY (ARRAY['ok'::text, 'denied'::text, 'invalid'::text, 'error'::text])))`

Removal: hard delete.

### ai.preferences

The assistant's only long-term memory: short notes that administrators can see and edit.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| content | text |  | yes |  |
| created_by | uuid |  | yes |  |
| created_at | timestamptz |  | yes | `now()` |

Unique constraints and indexes:

- primary key `btree (org_id, id)`

Checks:

- `CHECK (((length(content) >= 1) AND (length(content) <= 500)))`

Removal: hard delete.

### ai.chunks

Searchable pieces of text with embeddings. Search compares all pieces of the organization, about 0.2 s for 50,000. An approximate index was measured and left out: it lost 13 to 29% of the nearest pieces.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| project_id | uuid |  | yes |  |
| source_type | text |  | yes |  |
| source_id | uuid |  | yes |  |
| source_version | integer |  | yes |  |
| seq | integer |  | yes |  |
| content | text |  | yes |  |
| embedding_model | text |  | yes |  |
| embedding | halfvec(1024) |  | yes |  |
| search | tsvector |  | yes | generated |
| created_at | timestamptz |  | yes | `now()` |
| parent_id | uuid |  |  |  |

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, source_type, source_id, embedding_model, seq)`
- `btree (org_id, parent_id) WHERE (parent_id IS NOT NULL)`
- `btree (org_id, project_id, embedding_model)`
- `gin (org_id, search)`

Checks:

- `CHECK ((source_type = ANY (ARRAY['task'::text, 'comment'::text, 'attachment'::text, 'project'::text])))`

Removal: hard delete.

### ai.model_prices

Price list used to cost each step. New prices are added, so past costs stay correct.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| model | text | PK | yes |  |
| effective_from | date | PK | yes |  |
| input_micros_per_mtok | bigint |  | yes |  |
| output_micros_per_mtok | bigint |  | yes |  |
| cache_read_micros_per_mtok | bigint |  | yes |  |
| cache_write_micros_per_mtok | bigint |  | yes |  |

Unique constraints and indexes:

- primary key `btree (model, effective_from)`

Removal: hard delete.

### core.ai_requests

Runs of the assistant as the core sees them: who asked, for which project, and the credits reserved and used. One credit is one cent of model cost.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| user_id | uuid | FK | yes |  |
| conversation_id | uuid |  | yes |  |
| project_id | uuid | FK |  |  |
| feature | text |  | yes |  |
| status | text |  | yes | `'queued'::text` |
| month | date |  | yes | `(date_trunc('month'::text, (now() AT TIME ZONE 'UTC'::text)))::date` |
| reserved_credits | integer |  | yes |  |
| used_credits | integer |  |  |  |
| cost_micros | bigint |  | yes | `0` |
| error_code | text |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| updated_at | timestamptz |  | yes | `now()` |
| finished_at | timestamptz |  |  |  |
| version | integer |  | yes | `1` |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id) ON DELETE CASCADE`
- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE SET NULL (project_id)`
- `(org_id, user_id) REFERENCES core.organization_members(org_id, user_id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- `btree (org_id, month, user_id)`
- `btree (updated_at) WHERE (finished_at IS NULL)`
- `btree (org_id, project_id) WHERE (project_id IS NOT NULL)`

Checks:

- `CHECK ((cost_micros >= 0))`
- `CHECK ((reserved_credits > 0))`
- `CHECK (((status = ANY (ARRAY['succeeded'::text, 'failed'::text, 'cancelled'::text])) = ((finished_at IS NOT NULL) AND (used_credits IS NOT NULL))))`
- `CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'awaiting_approval'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text])))`
- `CHECK ((used_credits >= 0))`

Removal: hard delete.

### core.ai_proposals

Changes suggested by the assistant, waiting for a person to accept, edit or reject them.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| id | uuid | PK | yes | `uuidv7()` |
| run_id | uuid | FK | yes |  |
| project_id | uuid | FK | yes |  |
| requested_by | uuid | FK | yes |  |
| changes | jsonb |  | yes |  |
| status | text |  | yes | `'pending'::text` |
| decided_by | uuid | FK |  |  |
| decided_at | timestamptz |  |  |  |
| created_at | timestamptz |  | yes | `now()` |
| expires_at | timestamptz |  | yes | `(now() + '7 days'::interval)` |
| updated_at | timestamptz |  | yes | `now()` |
| version | integer |  | yes | `1` |
| request_key | text |  | yes |  |
| summary | text |  | yes | `''::text` |
| outcome | jsonb |  |  |  |

Notes: `request_key`: The tool call that made it, so that a repeated call finds it instead of making another. `outcome`: What was changed, once someone accepted it.

Foreign keys:

- `(org_id, decided_by) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, project_id) REFERENCES core.projects(org_id, id) ON DELETE CASCADE`
- `(org_id, requested_by) REFERENCES core.organization_members(org_id, user_id)`
- `(org_id, run_id) REFERENCES core.ai_requests(org_id, id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id, id)`
- unique `btree (org_id, run_id, request_key)`
- `btree (org_id, expires_at) WHERE (status = 'pending'::text)`
- `btree (org_id, project_id, status)`

Checks:

- `CHECK ((jsonb_typeof(changes) = 'array'::text))`
- `CHECK (((status = ANY (ARRAY['applied'::text, 'rejected'::text])) = ((decided_by IS NOT NULL) AND (decided_at IS NOT NULL))))`
- `CHECK ((status = ANY (ARRAY['pending'::text, 'applied'::text, 'rejected'::text, 'expired'::text])))`

Removal: hard delete.

### core.ai_indexing

Progress of reading an organization into the search index. No row means that it still has to begin.

| Column | Type | Key | Required | Default |
|---|---|---|---|---|
| org_id | uuid | PK, FK | yes |  |
| started_at | timestamptz |  | yes | `now()` |
| finished_at | timestamptz |  |  |  |

Foreign keys:

- `(org_id) REFERENCES core.organizations(id) ON DELETE CASCADE`

Unique constraints and indexes:

- primary key `btree (org_id)`

Removal: hard delete.

