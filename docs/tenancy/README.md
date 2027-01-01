# Multi-tenant architecture

Milestone 5. Isolation between organizations has existed since Milestones 2 to 4. This milestone adds what lets
them share one system fairly: settings, plan limits, request quotas, safe retries and data retention.

## Try it

```bash
pnpm install
pnpm setup:env
pnpm dev:infra             # applies the new migration
pnpm build && pnpm dev:api
pnpm test:integration      # in another terminal
```

[Create an organization](../membership/README.md#try-it) to try the endpoints below.

## Folders

```text
apps/core/src/
├── modules/organizations/       Settings: read, and change by permission
├── modules/entitlements/        Limits and usage; requireRoom() for seats and projects
└── platform/
    ├── http/quota.ts            Requests per minute, by person and by organization
    ├── http/idempotency.ts      Safe retries of POST requests
    ├── database/request-claim.ts  Ties a retry key to the transaction that makes the change
    └── maintenance/             New nightly task: apply-retention
packages/contracts/src/          organizations.ts, plans.ts
db/migrations/20261227001300_tenant_limits.sql
```

## How the parts of tenancy fit together

```mermaid
flowchart TB
  req([Request with orgId in the path]) --> ip[Limit by IP address]
  ip --> member[Access guard: member? permission?]
  member --> quota[Quota guard: person, then organization]
  quota --> idem[Idempotency: seen this key before?]
  idem --> uc[Use case]
  uc --> room[requireRoom: does the plan allow one more?]
  room --> tx[(Tenant transaction<br/>row-level security)]
```

The order matters. Quotas come after the access check, so an outsider cannot use up an organization's allowance.
Saved answers come after it too, so someone who has lost access cannot fetch an old one.

## Endpoints

| Endpoint | Permission | Does |
|---|---|---|
| `GET /v1/orgs/{orgId}` | `org.read` | Name, preferences, security and AI settings |
| `PATCH /v1/orgs/{orgId}` | `org.update` | Name, time zone, first day of the week |
| `PATCH /v1/orgs/{orgId}/security` | `security.manage` | Require two-step sign-in, individual analytics |
| `PATCH /v1/orgs/{orgId}/ai` | `ai.manage` | Turn the assistant on or off, and limit the credits of each person |
| `GET /v1/orgs/{orgId}/usage` | `billing.read` | Limits, and how much is used |

Changes need the version in `If-Match`, and each one is in the audit log with its old and new value.

## Limits

An organization's limits are those of its plan, with negotiated overrides on top. One database function,
`app.effective_limits`, decides this for the API and for nightly jobs alike.

| Subscription | Limits that apply |
|---|---|
| Trial, active, or payment late | Those of the plan |
| None, unpaid or cancelled | Free |

Where subscriptions come from is in the [billing guide](../billing/README.md). At 80% of the storage or the AI credits, those who can see
billing get a warning, at most once a month for each.

| Limit | At the maximum |
|---|---|
| Seats, projects, storage | Adding is refused with `limit_reached`. Open invitations count as seats, announced uploads as storage |
| Requests per minute | `429` with `Retry-After` |
| Audit history | Older entries are deleted at night |
| AI credits | Set aside before a request, settled after it. See the [assistant](../ai/README.md) |

After a downgrade nothing is deleted or hidden. The organization keeps what it has and cannot add more.

To enforce a limit, call it in the transaction that adds the row:

```ts
await db.tenant(access, async (tx) => {
  await entitlements.requireRoom(tx, access.orgId, 'projects');
  await tx.insertInto('projects')...
});
```

## Request quotas

| Limit | Default | Protects against |
|---|---|---|
| IP address | 3,000 a minute | Floods, before any work is done |
| Person | 300 a minute | One script using up the whole organization's share |
| Organization | From the plan: 600, 3,000 or 12,000 | One organization slowing down the others |

The limit by IP address was 300 until now. That was too low for an office where many people share one address, and
it is no longer the main protection. Sign-in has its own, stricter limits.

The limits of the plans were 120, 600 and 3,000 until Milestone 12. A person at work causes about 30 requests a minute, because an open
board is read again whenever a colleague changes something on it. Five of them reached the old limit of the Free plan.

These limits are for programs that ask far too often. When everybody behaves well and there are simply too many, a server
[refuses what is too much at once](../adr/0023-overload.md).

Every answer carries `X-RateLimit-Limit` and `X-RateLimit-Remaining` for whichever limit is closest.

## Retrying safely

If the connection drops after a POST, the client cannot know whether it worked. It sends the same request again
with the same `Idempotency-Key` header:

| The first attempt | The retry gets |
|---|---|
| Succeeded | The same answer, with `Idempotency-Replayed: true` |
| Failed | A new attempt |
| Is still running | `409 request_in_progress` |
| Made its change, then crashed before saving its answer | `409 already_applied` after 5 seconds: reload to see the result |
| Crashed before making its change | A new attempt, after 60 seconds |

Keys last 24 hours and belong to one person in one organization. The header is optional, and works on every POST
under `/v1/orgs/{orgId}` without extra code. [ADR 0015](../adr/0015-idempotent-requests.md) explains the design.

## Decisions worth knowing

**Counting happens at the moment of adding, behind a lock.** Two people adding the last allowed project at once
would otherwise both see one place left. The lock is for one limit in one organization, so others do not wait.

**Seats and projects are counted, not tallied.** A separate counter is faster but drifts when something goes
wrong. These counts are small and indexed.

**Quotas use a sliding window.** Simple counters that restart each minute allow double the limit around the turn of
the minute.

**A quota that fails lets requests through.** Without Redis the quotas are off. Blocking everybody would turn a
cache outage into a full outage. Plan limits and permissions do not depend on Redis.

**Nothing is deleted in the week after a plan changes.** An unpaid plan moves an organization to Free,
where audit history is kept for 30 days. Deleting eleven months of history that same night could not be undone. A new
member also changes the subscription, but does not start the week again.

**Requiring two-step sign-in needs it on your own session.** Otherwise the person who turns it on is the first one
locked out.

## Configuration

| Variable | Used by | Default | Meaning |
|---|---|---|---|
| `RATE_LIMIT_PER_MINUTE` | API | 3000 | For each IP address (was 300) |
| `USER_RATE_LIMIT_PER_MINUTE` | API | 300 | For each signed-in person |

Limits by plan are in the `plan_limits` table and change by migration. Limits for one customer go in
`limit_overrides`, which the application itself can read but not change.

## Tests

| File | Proves |
|---|---|
| [tenancy.test.ts](../../apps/core/test/integration/tenancy.test.ts) | Settings, limits under simultaneous use, quotas between organizations, retries after every kind of crash |
| [access.test.ts](../../apps/core/test/integration/access.test.ts) | The new routes joined the permission matrix and the generated isolation test |
| [060_limits.sql](../../db/tests/060_limits.sql) | Overrides, expiry, retention by plan, the week of grace |

Five protections were broken on purpose to check the tests. Four were noticed. The fifth, one request counter
shared by all organizations, was not, because the test's second organization had no limit. The test was corrected
and now fails when that protection is broken.

## Common mistakes

| Mistake | Result |
|---|---|
| Calling `requireRoom` in a different transaction from the insert | The lock is gone by the time the row is added |
| Making a new `Idempotency-Key` for the retry | The retry counts as a new request and creates a second item |
| Changing a subscription and expecting the new quota at once | It is cached for up to a minute |
| Adding a metric for one plan only | Reading limits fails with an error. That is deliberate: a missing value must not mean unlimited |
| Doing the real work of a POST outside `CoreDb` | The retry key cannot tell whether it took effect |

## Known limits

- The numbers for each plan are starting values. Milestone 12 [measured](../web/README.md#measured) how many requests a team needs. Seats,
  projects and storage are a business decision.
- Audit history is kept for 30 days, 1 year or 3 years by plan. These periods were approved with this
  milestone.
- Each request makes several short Redis calls. At 300 requests a second they keep a quarter of one processor busy, so
  combining them is not worth it yet.
- Task history is kept as long as its task. Milestone 2 planned to drop it by month, but people see it in the product.
- Background queues are shared fairly since Milestone 8: each organization has its own line.
- Moving one customer to a database of their own, and exporting one organization, are prepared for in the schema but
  not built.

## Checklist

- [x] Settings by permission, with versions and audit entries
- [x] Limits hold under simultaneous requests; a downgrade deletes nothing
- [x] One organization at its quota does not affect another
- [x] Retried POST requests never repeat a change, crashes included
- [x] Audit history follows the plan; sign-in history is kept for 12 months
- [x] Every new route is in the permission matrix and the isolation test
- [x] Clean checkout builds on Linux, and the built image starts and stops cleanly
- [x] Milestone 5 approved, 2026-12-27
