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
| T1 | 1, 6 | Reading another tenant by changing an ID | Five isolation layers ([2.5](02-system-architecture.md#25-multi-tenancy)) | Generated test: every endpoint, called with another tenant's IDs, must return 404 |
| T2 | 1 | Raising one's own role | Nobody can grant a permission they lack; the last owner cannot be removed; server-side checks only | Permission matrix test for each role |
| T3 | 1 | Stolen refresh token | HttpOnly cookie, rotation on use; reuse revokes the whole session family and alerts the user | Replay test |
| T4 | 1 | Password guessing with leaked lists | Argon2id, breached-password check, limits by account and by IP, MFA | Test with parallel guesses |
| T5 | 1 | Lockout used to block a real user | Increasing delays instead of a hard lock; known devices are treated separately | Test |
| T6 | 1 | Script injection through comments or names | Output encoding, sanitized Markdown, strict content security policy, no tokens in local storage | `task.spec.ts` and `start.spec.ts` in a real browser |
| T7 | 1 | Cross-site request forgery | APIs use bearer tokens; the refresh cookie is SameSite, checked against Origin, and limited to one path | Test |
| T8 | 2 | Forged or replayed payment webhook | Signature check on the raw body, no older than 5 minutes, unique event ID, state fetched from the provider | `billing.test.ts` |
| T9 | 3 | Malicious file | Presigned upload to quarantine, size and type checks, malware scan, served as a download from a separate domain | Test files, including EICAR |
| T10 | 1 | Server-side request forgery through integrations or avatar URLs | No arbitrary URL fetching in version 1; outbound traffic restricted; instance metadata blocked | Configuration check |
| T11 | 4, 5 | Prompt injection makes the agent act or leak | [AI guardrails](03-ai-architecture.md#36-guardrails): user's permissions, no external tools, approvals | Injection test set |
| T12 | 6 | SQL injection | Parameterized queries, raw SQL needs review, RLS as backstop | Static analysis |
| T13 | 1 | One tenant exhausts the service | Limits by IP, user and organization; caps on query cost and page size; job fairness | Load test with an abusive tenant |
| T14 | all | Vulnerable dependency or build step | Lockfiles, install scripts disabled by default, dependency and image scans, pinned actions, signed images | CI gates |
| T15 | all | Staff misuse of support access | Separate operator identity, MFA, reason required, time limit, visible to the customer in their audit log | Test |
| T16 | 6 | Tampering with the audit log | The app role can only insert; daily export to write-once S3 storage | Database grant test |
| T17 | 1 | Listening in over a WebSocket after losing access, or from another website | Permissions checked on joining and after every change to access; origin check; messages hold IDs only; limits on connections and messages | Tests for each way of losing access |

## 4.3 OWASP Top 10 (2025 edition) coverage

| Category | Covered by |
|---|---|
| Broken access control, including server-side request forgery | T1, T2, T10, T11, T17 |
| Security misconfiguration | Terraform, policy scan in CI, no public data subnets |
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
- `.env` files are for local development only. `.env.example` lists names without values, and secret
  scanning runs before commit and in CI.

## 4.5 Security testing

| When | What |
|---|---|
| Every pull request | Tenant isolation suite, permission matrix, static analysis, secret and dependency scans |
| Every build | Container scan, infrastructure policy scan |
| Nightly on staging | Dynamic scan with ZAP, injection test set |
| Before launch and yearly | External penetration test, including tenant isolation |

## 4.6 Accepted for now

- Tenants share a database. A PostgreSQL flaw could cross tenants. The exit is a dedicated database.
- If a sign-out is recorded in PostgreSQL but Redis fails at that moment, the cached session can last up to 60
  seconds more.
- No customer-managed encryption keys in version 1.
