# Live updates, notifications and the audit log

Milestone 8. Open pages now follow what others do, people hear about what concerns them, and owners can read who
changed what. A third process, `realtime`, holds the WebSocket connections.

## Try it

```bash
pnpm install
pnpm setup:env             # adds REALTIME_PORT, AUTH_KEYS_URL and NOTIFICATION_EMAIL_DELAY_SECONDS to your .env
pnpm dev:infra             # applies the new migration
pnpm build
pnpm dev:api               # terminal 1
pnpm dev:worker            # terminal 2; writes notifications and passes events on
pnpm dev:realtime          # terminal 3; health on port 3002
```

Sign in and create a project as in the [projects guide](../projects/README.md#try-it). Then save this as
`apps/core/listen.mjs`, start it with `node listen.mjs` in that folder, and change something with `curl`:

```js
import { io } from 'socket.io-client';

const socket = io('http://localhost:3002', {
  path: '/realtime',
  transports: ['websocket'],
  // A function, so that a connection that is opened again later uses the token of that moment.
  auth: (send) => send({ token: 'YOUR_ACCESS_TOKEN' }),
});
socket.onAny((event, ...content) => console.log(event, JSON.stringify(content)));
socket.on('connect_error', (error) => console.log('refused:', error.data?.code));
socket.on('connect', async () => {
  console.log(await socket.emitWithAck('join', { orgId: 'ORG_ID' }));
  console.log(await socket.emitWithAck('join', { orgId: 'ORG_ID', projectId: 'PROJECT_ID' }));
});
```

## Folders

```text
apps/core/src/
├── main-realtime.ts, realtime.module.ts   The third process
├── modules/realtime/
│   ├── domain/              Who hears about which event, room names, shared queries
│   ├── application/         Who may listen, presence, collecting and sending
│   └── ws/                  Socket.IO: connecting, limits, the three requests
├── modules/notifications/
│   ├── application/         The list, preferences
│   ├── worker/              Decides who is told; sends the emails
│   └── http/
├── modules/audit/           Writing entries (as before) and now reading them
└── platform/events/         live-feed.ts sends to Redis, live-subscriber.ts listens
packages/contracts/src/      realtime.ts, notifications.ts, audit.ts
db/migrations/20261227001600_notifications_realtime.sql
```

## Endpoints

All start with `/v1/orgs/{orgId}`. The [API description](../api/openapi.json) has every field.

| Endpoint | Permission | Does |
|---|---|---|
| `GET /notifications` | Member | Your own, the newest first. `unread=true` for the unread ones |
| `GET /notifications/unread-count` | Member | Stops at 100. Show it as "99+" |
| `PUT`, `DELETE /notifications/{notificationId}/read` | Member | Mark as read or unread |
| `POST /notifications/read-all` | Member | Everything up to `upTo`, the newest one on the screen |
| `GET /notification-preferences`, `PUT .../{type}` | Member | In the product, by email, both or neither |
| `GET /audit-log` | `audit.read` | Filter by `action`, `actorUserId`, `targetType`, `targetId`, `from`, `to` |

## What people are told about

| Type | Who | Email by default |
|---|---|---|
| `task.assigned` | The new assignee | Yes |
| `comment.mentioned` | Those named in it. After an edit, only those named for the first time | Yes |
| `comment.created` | Everyone else who watches the task | Yes |
| `task.status_changed` | Everyone who watches the task | No |
| `task.due_soon` | The assignee, between 8 and 11 in the morning of the day before, in the organization's time zone. Since [Milestone 11](../web/README.md) | Yes |
| `project.added` | The person who was added | Yes |
| `file.rejected` | Whoever uploaded a file with malware | No |
| `billing.payment_failed`, `billing.trial_ending`, `billing.plan_ended` | Those who manage billing ([Milestone 9](../billing/README.md)) | Yes |
| `usage.warned` | Those who can see billing | Yes |

Nobody is told about their own actions, or twice about the same event. An email goes out three minutes later, only for what
is still unread, and one email holds everything that is waiting.

## The WebSocket

The [contract](../../packages/contracts/src/realtime.ts) describes every message. The web app shares these types.

| Browser sends | Server answers |
|---|---|
| `join` an organization or a project | `{ ok: true }`, or the code the REST API would give |
| `leave` it | `{ ok: true }` |
| `look` at a project or task, or `null` | `{ ok: true }`. Others in the project see it |

| Server sends | The browser should |
|---|---|
| `hints` | Read the named things again, unless it already shows that version |
| `resync` | Read what is on the screen again, after a random wait of up to `withinMs` |
| `presence` | Show who is here |
| `left` | Close that place. The person lost access to it |
| `ended` | Go to the sign-in page. The session is over |
| Connection drops | Nothing. Socket.IO connects again; then join and read again |

`unavailable` as an answer means a problem on our side. Try again after a second.

## The way of a change

```mermaid
sequenceDiagram
  participant A as Browser of Ann
  participant API as api
  participant DB as PostgreSQL
  participant W as worker
  participant R as Redis
  participant RT as realtime, every instance
  participant B as Browser of Ben
  A->>API: Move a task
  API->>DB: Task and event, in one transaction
  API-->>A: Done
  W->>DB: Any new events?
  W->>R: Queue: must happen (notifications, email)
  W->>R: Pub/Sub: may be lost (live updates)
  R-)RT: Event
  RT->>RT: Who joined this project? Collect for 100 ms
  RT-)B: "Task 17 has version 5"
  B->>API: Read task 17
  API-->>B: Only what Ben may see
```

## Decisions worth knowing

**A message says that something changed, never what.** So one place, the REST API, decides who sees which field. A message
that is lost, repeated or late does no harm. [ADR 0007](../adr/0007-realtime.md) compares the alternatives.

**Loss is noticed, not prevented.** Redis Pub/Sub keeps nothing. When the worker could not send, its next message says so.
When an instance had lost its connection to Redis, it knows by itself. In both cases it tells its browsers to read
again, and checks everyone's access again.

**Listening ends when access ends.** Any change to roles, teams, members, projects or the organization's rules makes every instance
check the people in that organization again, straight from the database. Someone who was just asking to join is asked for
again too. If the database cannot answer, the connections are closed. Every five minutes everything is
checked again, in case an event went missing.

**The realtime process can do little harm.** It is the one with the most open connections to the internet. It holds no signing
key, no storage or mail access, and a database role that cannot read passwords or tokens. It checks access
tokens with the public keys of the API.

**Hidden projects stay hidden.** The rest of the organization only hears "some project changed". Notifications look up
titles when they are read, so losing access to a project also takes its titles out of the list.

**Emails hold titles, never comments.** They are easily forwarded and kept for years. Names and titles cannot turn into links,
so nobody can use our emails to send people to another website.

**Questions that arrive together share a query.** When an instance restarts, over a thousand browsers come back within
seconds. The first version asked the database for each one separately, and the load test showed requests failing. Now those that arrive during a query
share the next one.

**Each organization has its own line in the queues.** An event's place in that line is its priority. If one customer uploads a
thousand files, the first file of another customer still comes second, not last.

## How the distributed parts work

| Topic | Here |
|---|---|
| Pub/Sub or queue? | Pub/Sub for what is worthless a moment later: live updates, presence. A queue for what must happen: notifications, email, scans |
| Synchronous or event? | Synchronous if the user needs the answer or the rule must hold at once: permissions, limits, versions. An event if a second later is fine, or another system is involved |
| Duplicates | Each consumer records the event ID in the same transaction as its effect. Notifications also have a unique key of event and person |
| Emails, which cannot share a transaction | The event claims the notifications first, then sends. A retry finds the same ones, minus what was read meanwhile, and uses the same message ID |
| Order | Not guaranteed. Hints carry the version, and combining two keeps the higher one. Consumers read the present state where it matters |
| Retries | Five attempts, about 1, 2, 4 and 8 seconds apart with some randomness. Then a dead letter, kept for 14 days, counted and logged. If another service says "too many requests", the event is put off, which does not count as an attempt |
| Lost jobs | Events that a consumer has not recorded after 5 minutes are queued again |
| Locks | Row locks in PostgreSQL, held by the transaction. No Redis locks: one that expires too early would let two through |

## Speed

Measured in Milestone 8 on a laptop with the built image, two realtime instances with half a processor each, and 2,600 connections. That
is the [expected peak](../architecture/05-capacity-and-cost.md):

| | 60 changes a second, the target | 150 changes a second |
|---|---|---|
| From sending a change until other browsers know, slowest 5% above | 331 ms | 2,598 ms |
| Of that, after the API had answered | 307 ms | 356 ms |
| Messages sent | 748 a second | 1,901 a second |
| Hints that did not arrive | 0 of 15,600 | 0 of 23,400 |

At 150 changes the single API process with two processors was the limit, not the live updates. All 2,600 browsers were connected
again 12 to 13 seconds after a cold start. An instance with 1,300 connections took 7 seconds to close them, in
portions, so that they do not all arrive elsewhere at once.

Milestone 12 repeated it through a load balancer and with the large database, at 10 changes a second (`pnpm load live`,
[guide](../performance/README.md)). 2,600 pages were connected after 16 seconds, and others knew of a change 330 ms after it was sent (p95). With 100
other requests a second it took 318 ms after the API's answer. All 8,699 hints arrived.

## Configuration

| Variable | Used by | Default in `.env.example` | Meaning |
|---|---|---|---|
| `REALTIME_PORT` | Realtime | `3002` | WebSockets and health checks |
| `AUTH_KEYS_URL` | Realtime | The local API | Where to read the public keys for access tokens |
| `API_URL`, `CORS_ORIGINS` | Realtime | As for the API | Who issues tokens, and which pages may connect |
| `DATABASE_URL_CORE`, `REDIS_CACHE_URL` | Realtime | As for the API | The worker now needs `REDIS_CACHE_URL` too |
| `NOTIFICATION_EMAIL_DELAY_SECONDS` | Worker | `180` | How long to wait before emailing what is unread |

In production the load balancer sends `/realtime` to this process, with an idle timeout above 45 seconds, because Socket.IO
sends a sign of life every 25. No sticky sessions are needed. Use `/health/live` to decide about restarts:
`/health/ready` also fails while Redis is away, and a restart would not help.

## Tests

| File | Proves |
|---|---|
| [realtime.test.ts](../../apps/core/test/integration/realtime.test.ts) | Real connections to two instances: who gets in, who hears what, every way to lose access, gaps, limits, presence, restarts |
| [notifications.test.ts](../../apps/core/test/integration/notifications.test.ts) | Who is told, who is not, the list, preferences, real emails |
| [audit.test.ts](../../apps/core/test/integration/audit.test.ts) | Filters, paging, permission, isolation |
| [events.test.ts](../../apps/core/test/integration/events.test.ts) | Live updates never hold up the queues; delays; fair lines |
| [realtime.test.ts](../../apps/core/test/unit/realtime.test.ts) (unit) | What a hint may contain, combining hints, noticing gaps |
| [090_notifications.sql](../../db/tests/090_notifications.sql) | Rights and clean-up in the database |

We broke the code on purpose in 52 places. The tests noticed 49. The other three are second checks behind another one, and
removing any of them alone changes nothing.

## Common mistakes

| Mistake | Result |
|---|---|
| Showing the content of a hint instead of reading again | There is none, on purpose. Only IDs and versions arrive |
| Reading again at once after `resync` | Everyone does so in the same second. Wait a random part of `withinMs` |
| Passing `auth` as an object | A connection opened again an hour later uses the expired token and is refused. Pass a function |
| Adding a new event type without listing it in `hints.ts` | It never leaves the worker, so open pages do not follow it |
| Putting names or titles into event payloads | They would be kept in the outbox and the queues, and outlive a deletion |
| Doing work that must happen in the realtime process | It can miss messages. Write an event consumer |
| Calling `afterAll` inside a hook or test | Vitest ignores it. Use `atEnd` in `support.ts` |

## Known limits

- **Suspicious activity detection is still missing.** The requirements promise simple rules and alerts. The table exists,
  but no milestone includes the work. It needs a decision.
- Someone who passes the second factor while connected must connect again to join organizations that require it. The
  web app does that by itself.
- Presence shows at most 100 people for each project, and the total.
- Notifications are deleted after 90 days.
- The Socket.IO version of the web app must fit the one here. Both come from this repository.
- Closing a tab ends presence at once. After losing the network it takes up to 45 seconds.
- Every realtime instance receives every event. That is fine up to about ten instances.
- The audit log can be filtered, but not searched by words or exported.

## Checklist

- [x] Live updates for tasks, comments, files, milestones, projects, labels, members and settings
- [x] Presence for projects and tasks, across instances
- [x] Notifications in the product and by email, with preferences
- [x] Losing access or signing out ends listening, on every instance
- [x] Lost messages are noticed and repaired
- [x] The audit log can be read and filtered by those with permission
- [x] Fair queues, as promised in Milestones 3 and 5
- [x] Every new route is in the permission matrix and the isolation test
- [x] Measured with 2,600 connections and 60 changes a second
- [x] The migration was rolled back and applied again
- [x] The whole flow works on the built image, with a real email
- [x] Milestone 8 approved, 2026-12-28
