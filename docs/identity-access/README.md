# Authentication and access

Milestone 4. Who someone is (accounts, sign-in, sessions) and what they may do (roles and permissions).

Every later module relies on two things from here: a caller proven by a live session, and one way to ask "may
this person do this here?".

## Try it

Run from the repository root. Needs the same tools as the [backend guide](../backend/README.md#commands).

```bash
pnpm install
pnpm setup:env             # creates .env with new keys, or adds what an older .env lacks
pnpm dev:infra             # now also starts Mailpit, which catches all email
pnpm build
pnpm dev:api               # terminal 1
pnpm dev:worker            # terminal 2; sends the emails
```

```bash
curl -i http://localhost:3000/v1/auth/register -H 'origin: http://localhost:3100' \
  -H 'content-type: application/json' -d '{"email":"you@example.com"}'
```

Open <http://localhost:8025> to read the email. The token is the part after `#token=`; the page it points to
arrives with the web app in Milestone 11. Until then, finish by hand:

```bash
curl -i http://localhost:3000/v1/auth/register/complete -H 'origin: http://localhost:3100' \
  -H 'content-type: application/json' \
  -d '{"token":"PASTE_IT_HERE","displayName":"You","password":"a password of 12 or more characters"}'
```

The demo people from the [seed data](../database/README.md#commands) have no passwords. Give one a password with
`POST /v1/auth/password/forgot`.

## Folders

```text
apps/core/src/
├── modules/identity/
│   ├── domain/              Authenticator codes, device names. No I/O
│   ├── application/         Accounts, sign-in, sessions, second factor, OAuth, email links
│   ├── infrastructure/      Argon2id, access tokens, Google and GitHub
│   ├── http/                Controllers, cookies, origin check
│   └── worker/              Email consumer, nightly clean-up
├── modules/access/          Roles, organization permissions, project permissions
├── modules/audit/           recordAudit(), called inside the transaction it describes
└── platform/
    ├── http/access.ts       @Public, @SignedIn, @Requires and the guard behind them
    ├── crypto/keyring.ts    Encryption and signatures, with key rotation
    ├── cache/               Cache, and the limiter that slows down guessing
    ├── database/identity-db.ts   The only connection that can read credentials
    └── email/mailer.ts
packages/contracts/src/      auth.ts, roles.ts, permissions.ts: shared with the web app
db/migrations/20261227001200_authentication.sql
```

## Signing in

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant D as PostgreSQL
  B->>A: Email and password
  A->>A: Too many attempts? Wait
  A->>D: Check password, or a decoy if there is no account
  alt Two-step sign-in is on and the browser is not trusted
    A-->>B: mfa_required, sealed 5-minute cookie
    B->>A: Code from the app, or a recovery code
  end
  A->>D: Create session, store hash of refresh token
  A-->>B: Access token in the body, refresh token in a cookie
  Note over B,A: Every 10 minutes, or after a page reload
  B->>A: POST /v1/auth/refresh with the cookie
  A-->>B: New access token, new cookie
```

| | Access token | Refresh token |
|---|---|---|
| Lives | 10 minutes | 30 days, replaced at every use |
| Kept in | Memory of the page | HttpOnly, SameSite=Strict cookie, sent only to `/v1/auth` |
| Contains | User ID and session ID | Nothing; it is random |
| Stored by us | No | Only as a hash |

## Endpoints

The [API description](../api/openapi.json) has every field.

| Group | Endpoints |
|---|---|
| Sign-in, `/v1/auth` | `register`, `register/complete`, `login`, `login/mfa`, `refresh`, `logout`, `password/forgot`, `password/reset`, `oauth/{provider}` |
| Own account, `/v1/me` | Profile, password, sessions, login history, two-step sign-in, recovery codes, linked identities, `reauthenticate` |
| Organization, `/v1/orgs/{orgId}` | `me` (own permissions), `roles`, `members/{userId}/role` |
| Keys | `/.well-known/jwks.json`, so the AI service can verify tokens but not create them |

## Protecting a route

```ts
@Patch(':projectId')
@Requires('org.read')                          // a member of :orgId whose role holds this permission
update(@CurrentAccess() access: OrgAccess, ...) {
  return this.projects.update(access, ...);    // calls requireInProject(tx, access, projectId, 'project.update')
}
```

- `@Requires` answers 404 to someone who is not a member, exactly as for an organization that does not exist.
- For anything inside a project, call `requireInProject` in the same transaction as the change. Row-level
  security separates organizations, **not projects**, so this call is the only thing protecting private ones.
- A route with none of the three decorators stays closed.

## Decisions worth knowing

**An address must be confirmed before a password is chosen.** Registering asks only for an email address. Name
and password come after opening the link. Otherwise someone could register your address with their own password
and wait for you to confirm it.

**The API never says whether an account exists.** Registration, sign-in and password reset answer the same for
known and unknown addresses. The owner of a registered address is told by email. The one exception is signing in
with Google or GitHub using a registered address, where the person has just proven the address is theirs.

**Guessing gets slower; nobody is locked out.** After five wrong passwords each further attempt waits, from 5
seconds up to 15 minutes. A lock would let anyone block anyone. A browser you have used before is counted
separately, so strangers guessing your password do not slow you down. The counter is updated in one Redis step,
so 40 parallel guesses get 5 answers, not 40.

**Using an old refresh token ends the session.** Two holders of one token means it was copied, and we cannot tell
which is the owner. Both are signed out and the owner is told. Several tabs refreshing at once look similar, so
for 10 seconds a repeat gets the same answer.

**A matching email address does not link accounts.** If Google says you are `ann@example.com` and that account
exists, you must sign in to it first and add Google there. Trusting the match would mean trusting every provider
to never reassign an address.

**Sensitive changes need fresh proof.** Changing a password, two-step sign-in or linked identities requires having
signed in or re-entered proof within 10 minutes. With two-step sign-in on, a password alone is not enough.

**Email links are never stored.** The token is computed from a row ID with a key that only the application has.
Reading the database, the outbox or the queue gives no working link.

**Nobody can hand out, or take away, a permission they do not hold.** This is what stops an admin from creating an
owner or demoting one. Role changes read the actor's permissions fresh from the database, because the cached copy
can be a minute old.

**Audit entries are written directly, not through an event.** They are in the same transaction as the change, so
a change without its audit entry cannot happen. This replaces the event drawn in Milestone 1.

## When Redis is down

| Part | What happens |
|---|---|
| Sessions and permissions | Read from PostgreSQL for every request. Signing out still works at once |
| Password and code limits | Each process counts on its own and allows half as many free attempts |
| General rate limit | Off |

## Environment variables

New in this milestone. The [backend guide](../backend/README.md#environment-variables) lists the rest.

| Variable | Used by | Meaning |
|---|---|---|
| `DATABASE_URL_IDENTITY` | Both | `app_identity` through PgBouncer, the only role that can read credentials |
| `APP_SECRET_KEYS` | Both | `id:base64` pairs. Encrypts authenticator secrets; signs links and cookies |
| `AUTH_SIGNING_KEYS` | API | `id:base64` pairs of Ed25519 private keys. Signs access tokens |
| `API_URL` | API | Public address of the API: token issuer and OAuth callbacks |
| `WEB_URL` | Both | Address of the web app, used in emails and after OAuth |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | API | Optional. Without both, the button's route answers 404 |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | API | Optional, the same |
| `SMTP_URL`, `MAIL_FROM` | Worker | Outgoing email |

`CORS_ORIGINS` has a second job now: sign-in requests from any other origin are refused.

**To rotate a key**, put the new pair first and keep the old one after a comma. The first key makes new values,
the others still read old ones.

- `AUTH_SIGNING_KEYS`: remove the old key after 10 minutes.
- `APP_SECRET_KEYS`: do not remove the old key. Authenticator secrets and recovery codes made with it would stop
  working. A command to re-encrypt them comes with production operations in Milestone 14.

**To turn on Google or GitHub**, register `{API_URL}/v1/auth/oauth/google/callback` (or `github`) with the
provider and set the two variables.

## Tests

| File | Proves |
|---|---|
| [identity.test.ts](../../apps/core/test/unit/identity.test.ts) | Authenticator codes against the RFC 6238 examples, encryption, key rotation |
| [auth.test.ts](../../apps/core/test/integration/auth.test.ts) | Every flow above, with real emails, and the attacks on it: stolen and forged tokens, parallel guessing, reused codes, foreign OAuth callbacks, other origins |
| [access.test.ts](../../apps/core/test/integration/access.test.ts) | Every route against every built-in role, and attempts to raise one's own rights |

Two tests keep working as the API grows. The isolation test reads its routes from the API description and calls
each as a member of another organization. The permission matrix fails if a route is missing from it.

As a check on the tests, five protections were removed on purpose: permission checks when granting, single use of
codes, the origin check, the member status check and the token audience. All five were noticed.

## Common mistakes

| Mistake | Result |
|---|---|
| Checking a role name instead of a permission | Custom roles silently do not work |
| Skipping `requireInProject` because row-level security is on | Private projects are readable by the whole organization |
| Changing roles or members without calling `CachedOrgAccess.changed()` | Old permissions stay valid for up to a minute |
| Keeping the access token in `localStorage` | Any injected script can read it. Keep it in memory and refresh |
| Setting `TRUSTED_PROXY_HOPS` too low behind a proxy | All visitors share one address and slow each other down |
| Running the API without the worker | Registration answers 202 but no email arrives |
| Adding a permission only in code | The comparison test fails. It also needs a migration |

## Known limits

- Google and GitHub sign-in are tested against stand-ins for their servers. They have not run against the real
  ones, which needs credentials you create.
- Someone who knows your password can use up the attempts for your second step, which delays you too.
- The API trusts the breached-password service to be right but not to be available: if it does not answer within
  1.5 seconds, the password is accepted.
- Not here yet: creating organizations and inviting people (Milestone 6), limits by user and organization
  (Milestone 5), changing an email address, and Super Admin support access.

## Checklist

- [x] Registration, sign-in, sessions, password reset and two-step sign-in work from the built image
- [x] Google and GitHub sign-in work against stand-ins
- [ ] Google and GitHub sign-in checked with real credentials
- [x] Threats T1, T2, T3, T4, T5 and T7 from the [threat model](../architecture/04-security.md#42-main-threats) have tests
- [x] No password, token or email address in logs; no usable token in the database or queue
- [x] Permission list identical in code and database
- [x] Works with Redis down
- [x] Clean checkout builds on Linux; no fixable high or critical vulnerabilities in the image; no secrets found
- [x] Milestone 4 approved, 2026-12-27
