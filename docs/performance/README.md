# Performance

Milestone 12, together with the [testing guide](../testing/README.md). It puts the whole product under load with a database of realistic size, finds what
gives way first, and changes that. The targets come from the [requirements](../architecture/01-requirements.md#15-quality-targets), and what they mean in servers
and money is in [capacity and cost](../architecture/05-capacity-and-cost.md).

## Results

Everything ran on one laptop: database, four API servers, workers, live updates, load balancer and the program that sends the requests,
together on six cores. **So these figures show how the parts behave and what limits them, not what AWS will do.** Milestone 14 repeats
the test there.

| Target | Here |
|---|---|
| 100,000 registered people | 100,500 people in 10,001 organizations with 1.7 million tasks, one million of them in one organization |
| 2,000 at the same time, 2,600 open pages | 2,600 pages, open within 16 seconds. None lost its connection, also not with 100 requests a second at the same time |
| 600 requests a second for 15 minutes | **Half of it**: 300 a second for 15 minutes, 279,114 requests, none failed. At about 400 this computer is full |
| Reads under 200 ms, writes under 300 ms (p95) | 71 and 148 ms at 300 a second |
| Live updates under 1 second (p95) | 330 ms after someone changed something. All 8,699 messages arrived |
| Spikes | From 300 to 900 a second within one second: about 400 are answered, the rest is refused after 15 ms. Normal again 2 seconds after the spike |
| Thousands of jobs in the background | 50,279 delayed emails were caught up in about six minutes, with two workers |
| No access across organizations | No test found one, [on any layer](../testing/README.md#tenant-isolation-on-every-layer) |

p95 is the time that 95 of 100 requests stay below. The run of 15 minutes took place at night, when nothing else used the computer. With the final code we
repeated one minute of it beside a browser and other programs: 115 ms for reading and 258 ms for writing.

## Try it

It needs Docker, 6 GB of free memory, 10 GB of disk and `pnpm install`. Stop other programs first: on a full computer you measure the hard disk.

```bash
pnpm load up                          # builds, fills the database (5 to 8 minutes the first time), starts everything
pnpm load work RATE=300 FOR=1m        # people at work: 300 requests a second for a minute
pnpm load live 2600 60                # 2,600 open pages; how long a change takes to reach them
pnpm load fail database-crash         # what people notice when a part dies. Without a name: all of them
pnpm load down                        # stops everything and deletes the data
```

`pnpm load up small` takes a minute and has less data. It is for changing the tests, not for measuring.

Each run prints how many requests failed, the times of each kind of request, what each server was busy with, and the queries that cost most. A copy
stays in `load/.data`.

## Folders

```text
load/                              The tests of this guide, in TypeScript
├── cli.ts                         pnpm load ...
├── environment.ts                 Starts, fills and stops everything, and signs people in
├── k6/work.ts                     What people do, and how often
├── measure.ts                     Runs that, and reports what people, servers and the database noticed
├── live.ts                        Open pages, and when a change reaches them
├── failures.ts                    Breaks one part, and counts what was lost
├── plans.ts, profile.ts           Kept against fresh query plans; where an API server spends its time
└── .data/                         Keys and results. Not in Git
infra/compose/compose.load.yaml    The environment: load balancer, four API servers, two workers, two servers for live updates
db/seed/volume.sql, load.sql       The organizations, people and tasks
apps/core/src/platform/
├── http/pressure.ts               Refuses what is too much at once
├── database/turns.ts              Shares the connections of a server among organizations
└── database/prepared.ts           Keeps the plans of marked queries
apps/web/src/features/org/head-start.ts   Asks at once for what an address names
```

## How the test works

```mermaid
flowchart LR
  k6["k6: people at work"] --> lb[Load balancer]
  pages["2,600 open pages"] --> lb
  lb --> api["4 API servers"]
  lb --> rt["2 servers for live updates"]
  api --> pool[PgBouncer] --> db[("PostgreSQL")]
  api --> cache[("Redis: cache, limits")]
  api --> queue[("Redis: jobs")]
  worker["2 workers"] --> queue
  worker --> pool
  worker --> cache --> rt
```

- **The same images as in production**, in a Compose project of their own ([compose.load.yaml](../../infra/compose/compose.load.yaml)).
- **Most organizations are tiny and one is huge.** Averages hide what a large customer feels. The test asks the largest one about as often as its size
  suggests.
- **The mix follows the web app**: 30 of 100 requests open a board, 10 change something, and somebody signs in every second. Changing it takes one line in
  [work.ts](../../load/k6/work.ts).
- **Requests arrive at a fixed rate**, whether or not the earlier ones were answered, as from thousands of people who know nothing of each other. A test that waits
  for each answer slows down together with the server and hides that it is overloaded.
- **The first 20 seconds do not count.** Programs and caches start cold.
- **Each part has its own processors.** A limit such as `cpus: 1` freezes a container for the rest of every tenth of a second, also while it holds a lock. That
  made the database look ten times slower than it is.

## What was slow, and what changed

The first run gave way at 190 requests a second. In the order in which they appeared:

| Found | Change | Effect |
|---|---|---|
| PostgreSQL planned the large queries again for each request, which took longer than running them | Plans of simple, frequent queries are kept ([ADR 0022](../adr/0022-statements-under-load.md)) | Board: 29 → 3 ms in the database, together with the next two |
| The board ran one query for each column | One query for all columns | |
| Checking someone's rights took three queries | One | |
| Connections waited for our next statement, not for the database | The start of a transaction and its first query go out together | Connections in use at 300 requests a second: 8.5 → 3.4 |
| Lists looked up the names of every match, then kept 50 | The page is chosen first, then the names are added | In the largest organization 300 → 3 ms |
| PostgreSQL expected one task in a project of 10,000, so which index it used was chance | Statistics over organization, project and status together | The same good plan every time |
| Ranking a word that is in 100,000 tasks took a second | A common word is ranked among its newest 1,000 matches. A rare one is searched completely | One second → 15 ms |
| The count of unread notifications read names it did not show | It counts only | |
| PgBouncer waited 15 seconds before it tried a failed database again | 1 second | Recovery after a crash: 3.6 s |
| A lost connection to the database ended every API server | Only the query that used it fails | |
| With too many requests, everybody waited 10 to 30 seconds | The surplus is refused at once ([ADR 0023](../adr/0023-overload.md)) | See [below](#more-than-it-can-do) |
| A request whose client gave up kept its place among the 100 for ever. After a hundred, the server refused everything until its next start. Browsers give up whenever someone closes a page | The place is free as soon as the work is done, whether or not anybody still waits | The [failure tests](#when-a-part-fails) found it: they got worse from one to the next |
| Nobody gave up a connection to a computer that had disappeared. Whoever used it waited for a quarter of an hour | Every connection has a limit for silence: 2 seconds for Redis, 10 between PgBouncer and PostgreSQL, 20 between a server and PgBouncer | [Below](#when-a-computer-disappears): from an outage without end to none, or to seconds |
| The search for events that Redis may have lost read all of a day, for each of 13 consumers, every minute | It looks at the last quarter of an hour, and at a whole day only once an hour. What waits on purpose is left out | 164 → 0.3 ms for each consumer. Just after a start of the database it had taken 9 s |
| The list of notifications read all of a person's, with their tasks, to show the newest 25 | The page is chosen first, as with tasks | In the largest organization 11 → 0.6 ms |
| The summary of a project read its tasks five times | One query reads them once and counts in every way | In a project of 10,000 tasks 58 → 13 ms in the database |
| One organization could take every database connection of a server, and its reports kept the database busy for everybody | It is passed over once it holds 30% of them. Its reports run one at a time, with a rest in between | See [below](#one-organization-that-asks-too-much) |
| Every finished task made all open pages read the project and its milestones again | Pages read what they show | A team of five at work: 234 → 154 requests a minute |
| A page asked for the organization, then the project, then the board | It asks for all of them together | Opening a board again: 1.8 → 1.3 s from far away |
| Accepting the largest plan of the assistant, 100 tasks that each wait for 20 others, made the links one by one. Nobody could move a card on that board meanwhile | All links of a task at once | 25 → 3 s |

What did *not* help was taken out again: an index that the tests suggested but no query used, a limit on how much ordinary
work of an organization may wait for the database, and leaving unused checks out of the web app.

## The techniques, and where they are

The brief names these. Each is worth something only at a certain point, so the last column says when.

| Technique | Here | Matters when |
|---|---|---|
| Horizontal scaling | API, workers, live updates and web keep nothing in memory that another copy needs. Any of them can be added or stopped | Processors are busy. Always the first answer |
| Load balancing | To the server with the fewest open requests. One that fails is left out after a second | More than one server |
| Redis caching | Sessions and rights for a minute. Lists are not cached: they change all the time, and the database answers in 3 ms | The same thing is asked often and seldom changes |
| Database optimization | [Indexes with `org_id` first](../database/README.md), kept plans, one query instead of many | Before buying anything |
| Connection pooling | PgBouncer shares 30 database connections among all servers | More than a few servers: each PostgreSQL connection costs memory |
| Queues | Emails, notifications, files, search index, deletions. The request only notes them | Work that nobody waits for |
| Backpressure | A server takes on 100 requests at once, and refuses the next with a time to come back | A spike, or a slow database |
| Graceful degradation | Reports and activity are refused first; without Redis people go on working; without live updates pages read again each minute | Something is overloaded or broken |
| Distributed rate limiting | By address, person and organization, counted in Redis so that all servers share the numbers ([guide](../tenancy/README.md)) | One client or customer asks too much |
| CDN | Scripts, styles and fonts never change under their name and can be kept for ever. Comes with Milestone 14 | People are far away |
| Read replicas | Not used. They lag behind, so people would miss their own changes. First for reports, when those disturb the others | Reading alone fills the database server |

## One organization that asks too much

A script of a customer can ask for the most expensive report again and again, by mistake or not. In this test the largest organization asks for summaries of its
projects 150 times a second, while all others work as usual, with 50 requests a second.

| What the others notice | Alone | Beside it |
|---|---|---|
| Reads, median and p95 | 12 and 30 ms | 15 and 76 ms |
| Writes, median and p95 | 27 and 57 ms | 34 and 132 ms |
| Refused | None | None |

The greedy organization gets 36 summaries a second, and for the rest the answer that it asks too much at once.

**The first run of this test went badly.** The organization stayed within its plan and its share of each server, and yet everybody else waited 4.5 s for reads and
6.9 s for writes (p95), and 3% of their requests were refused. A summary counted like any other request, but kept the database busy many times as long. What
reads thousands of rows now has a line of its own, in which each organization gets one turn at a time on each server and pauses after it
([ADR 0023](../adr/0023-overload.md)). The code says so with one word: `tenant(scope, work, { heavy: true })`.

## More than it can do

| Requests a second | Answered | Reads, median and p95 | Refused |
|---|---|---|---|
| 300 | All | 12 and 71 ms | None |
| 350 | All | 15 and 267 ms | None |
| 400 | 99.5% | 26 and 227 ms | 0.5% |
| 450 | 97% | 160 and 999 ms | 3% |
| 600 | 62 to 82% | 0.2 to 0.4 s, and 2.5 to 4.8 s | 18 to 38% |

Above 400 a second, two runs at the same rate differ a lot, because the servers, the database and the test itself compete for the last
processor. In production each part has its own.

**Below the limit, everybody is served. Above it, some are, and quickly.** During a spike from 300 to 900 requests a second, the servers went on
answering 300 to 480 a second. The others got `503` within 15 ms, with a time to come back, and the web app repeats them by itself.
Two seconds after the spike the times were as before. Before this protection, everybody waited 10 to 30 seconds.

## When a part fails

60 requests a second went on while something broke. What fails is repeated with the same key for 45 seconds. (The web app does that twice by itself. Then it shows
the error, and pressing the button again uses the same key.) Afterwards the test compares what was confirmed with what is in the database.

| What broke | First attempts that failed | With repeated attempts | Lost or made twice |
|---|---|---|---|
| One of four API servers died, and was replaced after 10 seconds | 5 of 2,686 | All went through, the last after 5.7 s | Nothing |
| All API servers were replaced one after another, as in a release | 3 of 3,719 | All, the last after 3.6 s | Nothing |
| Redis for sessions, limits and live updates was gone for 15 seconds | None | | Nothing |
| Redis for jobs was gone for 15 seconds | None | | Nothing |
| All workers died, and were replaced after 10 seconds | None | | Nothing |
| PgBouncer died, and was replaced after 2 seconds | 27 of 2,177 | All but one, which could go through after a minute | Nothing |
| PostgreSQL was killed, and started again after 3 seconds | 549 of 2,247 | All, the last after 15.4 s | Nothing |
| Something locked the table of tasks for 10 seconds | 202 of 2,608 | All, the last after 11.9 s | Nothing |

Notifications about the changes arrived in every case, each once.

**A few changes stay open for a minute.** When PgBouncer or the database fails, a server may just have reserved the key of a change and cannot say any more that the
change failed. The key stays reserved for a minute, so that nothing can happen twice, and until then the answer is "still running"
([idempotent requests](../adr/0015-idempotent-requests.md)). We accept this: it concerned at most 4 of 850 changes, and on AWS
switching to the other database usually takes a minute or two anyway.

### When a computer disappears

When a program dies, its operating system closes its connections, and everybody notices at once. A computer that loses its power or its network closes nothing.
Whoever has asked it something goes on waiting, and Linux gives up only after about a quarter of an hour. In these tests another computer, with another address,
takes over after three seconds.

| What disappeared | At first | Now |
|---|---|---|
| Redis for sessions, limits and live updates | 1,821 of 2,326 requests failed, all of them for good | None failed, the slowest took 7.9 s |
| Redis for jobs | 633 notifications were still missing after a minute | None failed, all notifications arrived |
| PgBouncer | 47 connections were still waiting after 90 seconds | In two runs 174 and 901 of about 2,500 failed at first. All went through, the last after 27 s |
| PostgreSQL | 1,908 of 2,414 failed, until the end of the test | In three runs 15, 657 and 1,262 of about 2,400 failed at first. All went through except 5 of 2,407 changes, which could after a minute |

Nothing was lost and nothing made twice. The runs without the database differ because it took 2 to 10 seconds to start, and because it matters how many connections
are in use when it happens. All was normal at most 8 seconds after it had started.
Where the limits are, and why they differ, is in the [backend guide](../backend/README.md#decisions-worth-knowing).

## The first page

People open boards most, so this is about one with 40 cards. It is the time until the cards are there, in a real Chrome, over a network that is slower on
purpose. Each figure is the middle of seven attempts. The old and the new version took turns, because this computer is not equally fast all the time.

| Where | First visit | Opened again |
|---|---|---|
| Nearby: 40 ms there and back, 40 Mbit/s | 1.3 → 1.0 s | 1.2 → 0.7 s |
| Another continent: 220 ms, 40 Mbit/s | 3.4 → 2.9 s | 1.8 → 1.3 s |
| A phone: 165 ms, 9 Mbit/s, processor four times slower | 4.6 → 4.7 s | 3.8 → 3.7 s |

**Pages waited for one answer after another**: the organization, then the project, then the board. A page now asks at once for everything that its address
names ([head-start.ts](../../apps/web/src/features/org/head-start.ts)). If that fails, the page asks again itself and says what is wrong.

**On a phone, the processor decides and not the network.** It spends about 1.2 s on reading the scripts in and as much on drawing the page. A board loads
about 400 kB of scripts, compressed: React is 74 of them, Next.js 48, and our own services with validation and live updates 75. Leaving out
more would take other building blocks, not other settings.

**One address for everything**: when the API has an address of its own, the browser asks it for permission before the first real request. If
`/v1` of the web app's address leads to the API, a first visit from another continent takes 2.4 instead of 2.9 s. This needs HTTP/2. With
HTTP/1.1, a browser opens only six connections to one address, and opening a board again got slower. On a server of our own, [Nginx](../delivery/README.md#nginx)
does this. On AWS it comes with Milestone 14.

[first-load.spec.ts](../../apps/web/e2e/first-load.spec.ts) guards this: it fails if the scripts grow by a tenth, if a request is sent twice, or if a page waits for its
organization again. It found a mistake at once: each page view renewed the session twice.

## Finding what is slow

1. **Run `pnpm load work` with the rate that is too much.** Note which request goes over its limit first. All of them at once means a shared part.
2. **Look at the processors in the report.** One at 100% is the bottleneck: more copies, or less work in each request. `pnpm load profile` shows what an API server
   spends its time on.
3. **Nothing is at 100%? Then something waits.** Look at the list of queries: a large total, a large spread, or thousands of calls a second.
4. **Run the slow query with `EXPLAIN (ANALYZE, BUFFERS)`** in the largest organization, and as the role of the application, because row-level security changes the plan.
5. **Change one thing, and measure twice.** Two runs of the same code differ by up to 20% here. Smaller gains are noise.

A query that is marked with `keepPlan` has to pass `pnpm load plans`, which compares a kept with a fresh plan in a large and in a small organization.

## Configuration

| Setting | Value | Where |
|---|---|---|
| Requests that one API server takes on at once | `MAX_REQUESTS_AT_ONCE`, 100 | [config.ts](../../apps/core/src/platform/config/config.ts) |
| Database connections of each server | `DATABASE_POOL_SIZE`, 10 | [config.ts](../../apps/core/src/platform/config/config.ts) |
| Shared database connections | `pool_size` for each role, 30 for `app_core` | [pgbouncer.ini](../../infra/compose/pgbouncer/pgbouncer.ini) |
| Requests for each organization and minute | 600, 3,000 or 12,000, by plan | table `core.plan_limits` |
| What the load test asks for | `RATE`, `FOR`, `STAGES`, `GREEDY` | [work.ts](../../load/k6/work.ts) |

No new secrets. The load environment makes its own keys, and they stay in `load/.data`.

## Common mistakes

| Mistake | Result |
|---|---|
| Measuring with an empty database | Everything is fast. The mistakes appear with the first large customer |
| Marking every query with `keepPlan` | A plan made for an average organization took 300 instead of 3 ms in the largest |
| `... or exists (select ...)` on a large table | PostgreSQL may read the whole table once instead of one row at a time: 400 ms for the count of unread notifications. `offset 0` inside forbids it |
| Trying a query with one person | The same query took 0.6 ms for one person and 440 ms for the next, who had more notifications. Try it with hundreds |
| Reading averages | One request in a hundred can take ten seconds and the average looks fine. Read p95 and p99 |
| Raising the number of database connections | The database gets slower: they share the same processors |
| Raising `MAX_REQUESTS_AT_ONCE` because of a 503 | Everybody waits longer instead. Add a server |
| Killing a program to see what happens when its computer fails | It looks harmless, because the operating system closes the connections. Take away the network first |
| Running the load test beside the integration or browser tests | Both measure each other |
| Comparing runs of different days | Another program, or a warm laptop, changes more than your code. Measure before and after in one go |

## Known limits

- **600 requests a second for 15 minutes are not proven.** On this laptop, 300 a second ran that long without a single error. At 600 its processors are full, and
  the servers refuse a part. Milestone 14 repeats the test on AWS with 600, and with 1,200 for a few minutes.
- Everything runs on one computer. There is no network between the parts, and no second data center to switch to. The tests start the same database again, under
  another address. How long AWS takes to switch to the second one, and whether its load balancers close old connections, can only be tried there.
- What people do is an assumption. It follows the requests of the web app, but no customer has used it yet. Compare it with real use after the launch.
- The test leaves out uploads, which go straight to the storage, Stripe, and the assistant, whose speed the provider of the model decides.
- Losing data and restoring it from a backup belongs to Milestone 14, which has the backups.

## Checklist

- [x] Database of realistic size: 100,500 people, 10,001 organizations, one of them with a million tasks
- [x] The first bottlenecks found and removed, each measured before and after
- [x] 300 requests a second for 15 minutes without an error, and within the targets for reading and writing
- [x] 2,600 open pages with live updates under a second
- [x] More than the servers can do: the surplus is refused at once, and all is normal seconds later
- [x] A crash of each part, a computer that disappears, a deployment and a locked table lose nothing and make nothing twice
- [x] One organization that asks too much does not slow down the others
- [x] Production sizes and cost calculated again from what was measured
- [ ] 600 requests a second for 15 minutes on AWS, in Milestone 14
- [x] Milestone 12 approved, 2027-01-01
