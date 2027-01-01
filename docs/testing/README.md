# Testing

Milestone 12, together with the [performance guide](../performance/README.md). Every milestone before this one brought its own tests. This guide
says which kinds there are, what each is for, and what Milestone 12 added: unusual requests to every endpoint, other browsers,
a look at what no test reaches, and tests under load.

## Try it

You need Docker and `pnpm install`.

```bash
pnpm check                 # types, lint, module boundaries, unit tests
pnpm test:integration      # the real servers with real databases, queues, storage and virus scanner
pnpm test:db               # migrations and the rules of the database, in SQL
pnpm test:ai               # the AI service, with fixed answers in place of the model
pnpm test:e2e              # whole flows in Chrome
pnpm test:fuzz             # thousands of unusual requests to every endpoint
pnpm test:coverage         # which code no unit or integration test reaches
pnpm rehearse              # a whole release on a throwaway server, and what can go wrong on the way
pnpm scan                  # weaknesses in our own code, workflows, scripts and migrations; secrets in any commit
```

All but the first start what they need in containers of their own, and remove it again. A running application is not touched. With
`KEEP_TEST_ENV=1` in front, the containers stay for the next run, which then starts faster.

**The integration tests, the browser tests, the fuzz test and the load test share these containers. Run one of them at a time.**

| | Tests | Time here |
|---|---|---|
| Unit | 238 | 3 seconds |
| Integration | 517, and 3 more on Linux, which stop a server with a signal | 2 minutes |
| Database | 287 checks | Half a minute |
| AI service | 141 | 2.5 minutes |
| Browser | 57 | 5.5 minutes |
| Fuzz | About 10,300 requests to 138 of 141 operations | 2.5 minutes |

## Folders

```text
packages/contracts/                What a request may contain. The tests of both apps use it
apps/core/test/unit/               Rules of the core
apps/core/test/integration/        The real servers. support.ts makes people, organizations and requests
apps/web/test/unit/                Rules of the web app
apps/web/e2e/                      Whole flows in a browser
├── stack.ts                       Starts everything for them, on ports of its own
├── test.ts                        What each test checks besides: errors in the browser, breaches of the security policy
└── fuzz.ts                        Unusual requests to every endpoint
apps/ai/tests/                     The AI service, with an imitation of OpenAI
└── evaluation/                    Fixed questions for the real model
db/tests/                          The rules of the database, in SQL
load/                              Load and failures
infra/server/test/                 The rehearsal of a release
.github/workflows/                 ci.yml for every change, nightly.yml for every night
```

## What belongs where

A test belongs on the lowest level that can show the mistake. The lower the level, the faster it runs and the more exactly it says what is
wrong.

| Level | Question | Belongs here | Does not belong here |
|---|---|---|---|
| **Unit** ([core](../../apps/core/test/unit), [web](../../apps/web/test/unit)) | Does this rule calculate correctly? | Limits, dates, prices, codes, how a hint is read, how a lost request is repeated | Anything that needs a mock of the database. Such a test repeats what the code says |
| **Integration** ([folder](../../apps/core/test/integration)) | Do our parts work together with the real PostgreSQL, Redis and queues? | Transactions, retries, two people at the same moment, crashes, workers | How a page looks |
| **API** (in the same folder, and the [fuzz test](#requests-that-nobody-thought-of)) | Does each endpoint keep its promise? | Rights, status codes, paging, the published description | Calculations with many cases |
| **Database** ([db/tests](../../db/tests)) | Would the database refuse this even if our code is wrong? | Row-level security of every table, constraints, privileges, locks, query plans, rolling a migration back | Rules that only the application knows |
| **Tenant isolation** (on every level, [below](#tenant-isolation-on-every-layer)) | Can one organization see, change or slow down another? | Every new table, route, cache key, queue, search and live message | |
| **End to end** ([folder](../../apps/web/e2e)) | Can a person do their work? | The main flows, two people at once, a lost network, keyboard, phone, accessibility | Each rule of a form |
| **Security** ([threat table](../architecture/04-security.md#42-main-threats)) | Does each control hold when someone attacks it? | One test for each threat, in the file of its topic | |
| **Load** ([performance guide](../performance/README.md)) | Is it fast enough with the expected number of people? | The usual mix of requests with a large database | Finding out whether something works at all |
| **Stress** ([performance guide](../performance/README.md#when-a-part-fails)) | What happens beyond that, and when a part dies? | More than it can do, crashes, outages, a deployment in the middle | |
| **Rehearsal** ([delivery guide](../delivery/README.md#the-rehearsal)) | Does a new version reach people without an interruption, and a bad one not at all? | The images, Nginx, certificates, signatures, deployment, the way back | What the application does |
| **AI evaluation** ([AI guide](../ai/README.md#is-the-model-good-enough)) | Are the answers of the real model right and safe? | Fixed questions with known answers, hidden orders | Rights and limits. The core checks those, and normal tests cover them |

**Real parts instead of mocks.** The integration tests use the same PostgreSQL, PgBouncer, Redis, storage and virus scanner as production, with
their data in memory. Only what belongs to others is imitated: Stripe, Google, Microsoft, GitHub and OpenAI. The imitation of Stripe is itself
compared with the official mock server of Stripe ([stripe-contract.test.ts](../../apps/core/test/integration/stripe-contract.test.ts)).

**Each test makes its own people and organizations.** Nothing is cleaned up in between, so tests can run at the same time and never depend
on their order.

**No test is repeated until it passes.** One that fails now and then has found something, or is itself wrong.

## Tenant isolation on every layer

Each layer has to hold when the one above it fails, so each is attacked directly:

| Layer | Attack | Test |
|---|---|---|
| Route | Someone who is not a member calls every route. Every answer has to be the same as for an organization that does not exist | [access.test.ts](../../apps/core/test/integration/access.test.ts) |
| Rights | Every route with every role. A new route without a line in this table makes the test fail | [access.test.ts](../../apps/core/test/integration/access.test.ts) |
| IDs inside a request | A member uses IDs of another organization in the address and in the body | [access.test.ts](../../apps/core/test/integration/access.test.ts), and the fuzz test |
| Query | A query without `WHERE org_id` sees one organization; without a scope it sees nothing | [database.test.ts](../../apps/core/test/integration/database.test.ts) |
| Connection | 400 transactions of two organizations take turns on five shared connections, also with kept query plans | [database.test.ts](../../apps/core/test/integration/database.test.ts) |
| Table | For every table: read, insert, change and delete across the border, as the role of the application | [020_isolation.sql](../../db/tests/020_isolation.sql) |
| Cache and quotas | A busy organization uses up nothing of another one | [tenancy.test.ts](../../apps/core/test/integration/tenancy.test.ts) |
| Live updates | Each way of losing access while a page is open | [realtime.test.ts](../../apps/core/test/integration/realtime.test.ts) |
| Files | A link to a file belongs to one person and one file, and ends after minutes | [files.test.ts](../../apps/core/test/integration/files.test.ts) |
| Search and assistant | The index answers only for the projects that the core names | [test_index.py](../../apps/ai/tests/test_index.py), [assistant.test.ts](../../apps/core/test/integration/assistant.test.ts) |
| Capacity | One organization asks for more than its share while others work | [Load test](../performance/README.md#one-organization-that-asks-too-much) |

The tests of tables and routes read the list of what exists from the database and from the application. Something new is covered from the first
moment, or the test fails.

## Requests that nobody thought of

`pnpm test:fuzz` reads our own [API description](../api/openapi.json) and lets [Schemathesis](https://schemathesis.readthedocs.io) invent requests for each of its
operations: valid ones, and ones that break a rule on purpose. The [script](../../apps/web/e2e/fuzz.ts) gives it an organization with something of every kind,
so that the requests reach further than "not found". Each answer has to fit the description:

- no 500, whatever arrives
- a status code, headers and a body that the description names
- what the description calls valid is not refused as invalid, and what it calls invalid is not accepted
- nothing without a token, and nothing deleted that still answers

The first runs found six kinds of mistakes that all the other tests had missed:

| Found | Now |
|---|---|
| A cursor of another list, or one that someone changed, ended in a 500 | Each list checks the kind of position before the database sees it, and answers 400 |
| A very long cursor of the assistant ended in a 503 | 400 |
| Some errors arrived as `application/json` | All are `application/problem+json`, as promised |
| Texts of spaces alone were refused, although the description called them valid | The description says that something has to be there |
| Texts that were too long only because of spaces at the end were accepted | The limit counts what was sent |
| Headers for retry keys and versions were described too loosely | The description has their exact form |

The invented requests depend on a number. By default it is 1, so the same code gives the same result and a failure in CI comes from the change. Every
night other numbers are used. To repeat such a run, or to look further yourself:

```bash
pnpm test:fuzz --seed 20261229 --max-examples 250   # about three minutes
```

What it cannot do: it does not know which answer would be *right*, only which would be possible. And it reaches a success on 101 of the operations. The others
need an email, Stripe, an authenticator or an upload, and the integration tests cover those.

## Breaking the code on purpose

A test that cannot fail proves nothing. So in every milestone we removed protections one by one and looked whether a test noticed: 333 in all.
The few that nobody noticed were second checks behind another one, or got a test.

Do the same with your own change: take the new condition out, run the tests of that file, and put it back.

## What no test reaches

```bash
pnpm test:coverage         # then open coverage/index.html
```

Unit and integration tests together reach 95.8% of the lines. We do not demand a percentage: a number can be reached with tests that check nothing.
The report is for reading: is something red that matters? This is what reading it found in Milestone 12:

| Never tried | Why it matters |
|---|---|
| Accepting a suggestion of the assistant to *change* a task, and turning suggestions down | Only the refusals had tests. If accepting had stopped working, nobody would have noticed |
| New recovery codes, ending all other sessions, replacing a password hash that was saved with weaker settings | People use these when something is wrong with their account |
| Giving a team a smaller role in a project than it has | It must need the same rights as giving the larger one |
| Closing a project to oneself, a file that is reported as uploaded twice, three filters, the limits for labels, links and columns | Mistakes in these are found by customers |
| Two scheduled jobs of the assistant, with the rights that the worker has | A missing right shows only when the job runs |

All of it worked, and has tests now. What is still red are mostly the programs around the code, which the browser and failure tests start, and
answers for cases that should never happen.

## Known weaknesses

Programs compare us with what has gone wrong elsewhere, on every change and every night. Trivy looks at the packages and images that we use. `pnpm scan`
[looks at what we wrote ourselves](../delivery/README.md#what-runs-when): code, workflows, scripts and migrations.

The 564 rules of Semgrep pointed at 14 places in 663 files. None is a weakness of the product: most are false alarms, or about tests. It warned about
reading Word files, for example, which happens in a process of its own with little memory and time, and a test tries it with a harmful file. Each has a
note beside it now, so anything that the scan says is new. Two advices were good, and are in [pnpm-workspace.yaml](../../pnpm-workspace.yaml): pnpm refuses a
release that comes without the proof of origin that earlier ones had, which is how a stolen account shows, and packages that do not come from the registry.

Such programs know patterns, not our rules. Whether one customer can see another is checked by our own tests alone.

## Browsers

| | How |
|---|---|
| Chrome | `pnpm test:e2e` uses the one on this computer. CI installs Chromium |
| Firefox | `pnpm --filter @saas/web exec playwright install firefox`, then `TEST_BROWSER=firefox pnpm test:e2e` |
| WebKit, the engine of Safari | The same with `webkit` |

All 57 tests pass in the three of them. Trying the other two for the first time found what Chrome had kept to itself:

| Found | Now |
|---|---|
| On every page, the library that checks data tried whether it may turn its checks into code. The security policy of our pages forbids that. Firefox said so, Chrome refused in silence | It is told not to try. In every browser, each test now fails if a page breaks its own policy |
| On an iPhone, the page with the members was wider than the screen and moved sideways | A heading that only screen readers see stays inside of its table |
| Accepting a large plan of the assistant took many seconds on a busy computer, and a test gave up waiting | [25 → 3 s](../performance/README.md#what-was-slow-and-what-changed) for the largest plan |

WebKit does not start on some Windows computers. Windows may also refuse Firefox, because these test versions are not signed: here, Smart App
Control allowed it on one day and stopped it on the next. Leave that protection on. Both work from a container of Playwright:

```bash
# Terminal 1
docker run --rm --init -p 127.0.0.1:3400:3400 --user pwuser mcr.microsoft.com/playwright:v1.66.1-noble npx -y playwright@1.66.1 run-server --port 3400 --host 0.0.0.0
# Terminal 2, in Git Bash
export PW_TEST_CONNECT_WS_ENDPOINT=ws://127.0.0.1:3400/ PW_TEST_CONNECT_EXPOSE_NETWORK='<loopback>'
TEST_BROWSER=webkit pnpm test:e2e     # or firefox
```

## In CI

| When | What |
|---|---|
| Every pull request ([ci.yml](../../.github/workflows/ci.yml)) | Everything in the first table; whether generated files are up to date; the development environment starts; the images have no known serious weakness; no weakness in our own code; no secret in any commit; no change of a migration that is on `main` |
| Every release ([release.yml](../../.github/workflows/release.yml)) | The same, with images that are built from nothing |
| Every night ([nightly.yml](../../.github/workflows/nightly.yml)) | The fuzz test with other requests and six times as many; Firefox and WebKit; weaknesses that became known since yesterday, in what we use, in the newest release and in all of our code |
| By hand | [Load and failure tests](../performance/README.md), and the [evaluation of the model](../ai/README.md#is-the-model-good-enough), which costs money |

Load tests are not in CI. Its small, shared servers would measure themselves. Milestone 14 repeats them on the servers that customers will use.

## Adding a test

1. Decide the level with the [table above](#what-belongs-where).
2. For a new route, add one line to the table in `access.test.ts`: who may use it. Without that line the test fails.
3. For a new table, add a row for both organizations to `db/tests/001_fixture.sql`. The isolation test finds the table by itself, and fails
   if there is nothing to see. Then test the rules of the table.
4. Name the test after what is true for a person: `a task cannot be moved into another project`, not `test moveTask error`.
5. Break the code once and see the test fail.

## Common mistakes

| Mistake | Result |
|---|---|
| Two kinds of tests at the same time | They share containers and disturb each other |
| Computing a code of an authenticator app at the end of its half minute | It arrives too late, about once in 50 runs. Wait for the next half minute |
| Waiting for a fixed time in a test | Too short on a busy computer, too long on others. Wait for what should happen |
| Counting everything in a table | Other tests write there too. Ask only for your own organization |
| Checking only that an error was thrown | It may be another error. Check its code |
| Trying a failure by stopping a program | Its computer still closes the connections. One that disappears closes nothing, and three of our four connections waited for ever. [Take away the network](../performance/README.md#when-a-computer-disappears) |
| Trying only clients that wait for the answer | Real ones close the page. Each time, our servers lost one of their 100 places for good, and all tests were green |
| A mock for PostgreSQL or Redis | It never has a deadlock, a full pool or a changed query plan |
| Building the web app while the browser tests run | Windows refuses with `EBUSY` |
| Starting a load test on a computer that is short of memory | It measures the hard disk |

## Known limits

- **Nobody from outside has tried to break in yet.** All attacks here were thought up by the people who built the product, or by a program. Before the
  first real customers, someone who did not build it should try for a few days.
- The nightly workflow has not run on GitHub yet, because it has not been pushed yet. Its commands were tried here.
- The integration tests imitate Stripe, Google, Microsoft and GitHub. Nobody has bought a plan or signed in with the real ones yet.
- The evaluation with the real model has been run in parts only. The [AI guide](../ai/README.md#is-the-model-good-enough) says which.
- Programs find about a third of the problems that people with disabilities have. Nobody has tried a screen reader yet.
- The engine of Safari is tested, not Safari on a real iPhone. The keyboard on its screen and its gestures are missing.

## Checklist

- [x] Unit, integration, API, database, tenant isolation, end-to-end, security, load, stress and AI evaluation tests exist, and this guide says what belongs where
- [x] Every route with every role, and every table across organizations. Something new cannot be forgotten
- [x] Requests that nobody thought of, for 138 of 141 operations
- [x] Whole flows in Chrome, Firefox and the engine of Safari, and none breaks the security policy of its page
- [x] 333 protections taken out on purpose
- [x] What no test reaches was read
- [x] Runs for every change and every night are written for CI
- [ ] Nightly workflow seen on GitHub
- [ ] An attack by someone from outside
- [x] Milestone 12 approved, 2027-01-01
