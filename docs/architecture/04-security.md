# 4. Security and threat model

## 4.1 Trust boundaries

```mermaid
flowchart LR
  subgraph untrusted[Untrusted]
    browser[Browser]
    files[Uploaded files]
    text[User text and transcripts]
    hooks[Incoming webhooks]
  end
  subgraph semi[Limited trust]
    ai[AI service and model output]
  end
  subgraph trusted[Trusted]
    core[Core API and workers]
    db[(PostgreSQL with RLS)]
  end
  browser -->|1| core
  hooks -->|2| core
  files -->|3| core
  text -->|4| ai
  ai -->|5| core
  core -->|6| db
```

What we protect, in order: tenant content, credentials and sessions, billing state, audit integrity,
availability.

## 4.2 Main threats

| # | Boundary | Threat | Controls | Proof |
|---|---|---|---|---|
| T1 | 1, 6 | Reading another tenant by changing an ID | Five isolation layers ([2.5](02-system-architecture.md#25-multi-tenancy)) | [access.test.ts][access]: every route answers an outsider as if the organization did not exist, and every ID of another one gets 404. [database.test.ts][database]: 400 transactions of two tenants on five connections. [020_isolation.sql][isolation]: every table |
| T2 | 1 | Raising one's own role | Nobody can grant a permission they lack; the last owner cannot be removed; server-side checks only | [access.test.ts][access]: every route with every role, a role with more than its maker holds, two owners who demote each other |
| T3 | 1 | Stolen refresh token | HttpOnly cookie, rotation on use; reuse revokes the whole session family and alerts the user | [auth.test.ts][auth]: a copied token ends the session for both and warns the owner |
| T4 | 1 | Password guessing with leaked lists | Argon2id, breached-password check, limits by account and by IP, MFA | [auth.test.ts][auth]: parallel guesses count in full, one password on many accounts, codes from many browsers |
| T5 | 1 | Lockout used to block a real user | Increasing delays instead of a hard lock; known devices are treated separately | [auth.test.ts][auth]: strangers cannot lock out the owner |
| T6 | 1 | Script injection through comments or names | Output encoding, sanitized Markdown, strict content security policy, no tokens in local storage | [task.spec.ts][task] and [start.spec.ts][start] in a real browser. ESLint refuses raw HTML |
| T7 | 1 | Cross-site request forgery | APIs use bearer tokens; the refresh cookie is SameSite, checked against Origin, and limited to one path | [auth.test.ts][auth]: 403 without our own origin |
| T8 | 2 | Forged or replayed payment webhook | Signature check on the raw body, no older than 5 minutes, unique event ID, state fetched from the provider | [billing.test.ts][billing]: refused unless signed a moment ago, counts once, may come in the wrong order |
| T9 | 3 | Malicious file | Presigned upload to quarantine, size and type checks, malware scan, served as a download from a separate domain | [files.test.ts][files]: the EICAR test file, larger than announced, replaced while it is scanned |
| T10 | 1 | Server-side request forgery through integrations or avatar URLs | No arbitrary URL fetching in version 1; outbound traffic restricted; instance metadata blocked | Review: all three calls to other servers use addresses from our settings. [Rehearsal][rehearsal]: pages, live updates, files and databases have no way out. The address for data about the server stays open to the rest on [a server of our own](../delivery/README.md#known-limits), and is blocked on AWS with Milestone 14 |
| T11 | 4, 5 | Prompt injection makes the agent act or leak | [AI guardrails](03-ai-architecture.md#36-guardrails): user's permissions, no external tools, approvals | [assistant.test.ts][assistant]: a run opens nothing but its own tools, and changes nothing until a person accepts. Cases marked `security` in the [evaluation](../ai/README.md) must all pass |
| T12 | 6 | SQL injection | Parameterized queries, raw SQL needs review, RLS as backstop | ESLint and Ruff refuse SQL made from text; three reviewed exceptions. [Fuzz test](../testing/README.md#requests-that-nobody-thought-of) |
| T13 | 1 | One tenant exhausts the service | Limits by IP, user and organization; caps on query cost and page size; job fairness; at most 60% of a server for one organization, and one heavy query at a time | [tenancy.test.ts][tenancy], [api.test.ts][api], and a [load test with a greedy organization](../performance/README.md#one-organization-that-asks-too-much) |
| T14 | all | Vulnerable dependency or build step | Lockfiles, install scripts disabled by default, dependency and image scans, pinned actions, signed images | CI: gitleaks for secrets, Semgrep for our own code, Trivy for all three images, zizmor for the workflows. Dependabot, which waits a week with new releases. [Rehearsal][rehearsal]: a server refuses releases without our signature, with another one, and old ones under a new name |
| T15 | all | Staff misuse of support access | Separate operator identity, MFA, reason required, time limit, visible to the customer in their audit log | Nothing to test yet: there is no support access |
| T16 | 6 | Tampering with the audit log | The app role can only insert; daily export to write-once S3 storage | [030_privileges.sql][privileges]: entries can be neither changed nor deleted. The export comes with Milestone 14 |
| T17 | 1 | Listening in over a WebSocket after losing access, or from another website | Permissions checked on joining and after every change to access; origin check; messages hold IDs only; limits on connections and messages | [realtime.test.ts][realtime]: each way of losing access, also in the moment of joining |

[access]: ../../apps/core/test/integration/access.test.ts
[api]: ../../apps/core/test/integration/api.test.ts
[assistant]: ../../apps/core/test/integration/assistant.test.ts
[auth]: ../../apps/core/test/integration/auth.test.ts
[billing]: ../../apps/core/test/integration/billing.test.ts
[database]: ../../apps/core/test/integration/database.test.ts
[files]: ../../apps/core/test/integration/files.test.ts
[isolation]: ../../db/tests/020_isolation.sql
[privileges]: ../../db/tests/030_privileges.sql
[realtime]: ../../apps/core/test/integration/realtime.test.ts
[rehearsal]: ../../infra/server/test/rehearsal.ts
[start]: ../../apps/web/e2e/start.spec.ts
[task]: ../../apps/web/e2e/task.spec.ts
[tenancy]: ../../apps/core/test/integration/tenancy.test.ts

## 4.3 OWASP Top 10 (2025 edition) coverage

| Category | Covered by |
|---|---|
| Broken access control, including server-side request forgery | T1, T2, T10, T11, T17 |
| Security misconfiguration | On a server of our own: no password has a default, and only the ports 22, 80 and 443 answer ([rehearsal][rehearsal]). On AWS: Terraform, policy scan in CI, no public data subnets |
| Software supply chain failures | T14 |
| Cryptographic failures | TLS 1.2 or later everywhere, KMS encryption at rest; MFA secrets encrypted at field level; tokens stored only as hashes |
| Injection | T6, T12 |
| Insecure design | This threat model, revisited at each milestone |
| Authentication failures | T3, T4, T5 |
| Software or data integrity failures | T8, T14 |
| Security logging and alerting failures | T16, alerts, secrets removed from logs |
| Mishandling of exceptional conditions | One error handler that hides internals, access denied when a check fails, [failure table](02-system-architecture.md#29-when-things-fail) |

## 4.4 Secrets

- Production secrets live in AWS Secrets Manager and reach containers at start through the task role.
- GitHub Actions signs in to AWS with short-lived OIDC tokens. No AWS keys are stored in GitHub.
- Token signing keys are asymmetric and carry a key ID, so they rotate without logging everyone out.
- On a server of our own, `setup.sh` makes up every secret there. Only root can read them, and GitHub knows none. Its SSH key can
  ask for a signed version and nothing else ([ADR 0024](../adr/0024-releases.md#9-security-implications)).
- `.env` files are for local development only. `.env.example` lists names without values. CI looks for secrets in every commit of a
  pull request, and `pnpm scan` does the same before you push.

## 4.5 Security testing

| When | What |
|---|---|
| Every pull request | Tenant isolation suite, permission matrix, static analysis, fuzz test, secret and image scans |
| Every night | The fuzz test with other requests and more of them; the browser tests in Firefox and WebKit |
| Nightly on staging, from Milestone 14 | Dynamic scan with ZAP, injection test set |
| Before launch and yearly | External penetration test, including tenant isolation |

## 4.6 Accepted for now

- Tenants share a database. A PostgreSQL flaw could cross tenants. The exit is a dedicated database.
- If a sign-out is recorded in PostgreSQL but Redis fails at that moment, the cached session can last up to 60
  seconds more.
- No customer-managed encryption keys in version 1.
