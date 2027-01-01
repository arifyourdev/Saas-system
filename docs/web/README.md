# Web app

Milestone 11, built before Milestone 10. Everything that the API can do so far now has a page: sign-in, organizations,
members, projects, boards, tasks, files, live updates, notifications, settings and billing. The pages of the [assistant](../ai/README.md) came with Milestone 10.
After that the whole app got a new look, a bar at the top with instant search and **Create**, a new first page, and a summary for each project.

## Try it

The whole product in containers:

```bash
pnpm setup:env             # adds APP_NAME, REALTIME_URL and WEB_PORT to your .env
docker compose --env-file .env -f infra/compose/compose.yaml --profile app up -d --build --wait
```

Open <http://localhost:3100>, choose **Create an account**, and read the email at <http://localhost:8025>.

To work on it, with pages that follow every saved file:

```bash
pnpm install
pnpm setup:env
pnpm dev:infra             # databases, email and storage; applies the new migration
pnpm build
pnpm dev:api               # terminal 1
pnpm dev:worker            # terminal 2
pnpm dev:realtime          # terminal 3
pnpm dev:web               # terminal 4; http://localhost:3100
```

To see live updates, sign in as two people in two browsers and open the same board.

## Folders

```text
apps/web/
├── src/
│   ├── app/                 Addresses. Each file only says which page belongs to an address
│   │   ├── (public)/        First page, prices, sign-in, links from emails
│   │   └── (app)/           Everything that needs a session
│   ├── features/            One folder for each topic: board, tasks, projects, members, billing, ...
│   ├── api/                 The client, its types, errors, reading lists, changing things
│   ├── session/             Who is signed in, and proving it again
│   ├── live/                WebSocket, and what to read again after a hint
│   ├── ui/                  Buttons, forms, dialogs, notices. They know nothing about the product
│   ├── lib/                 Dates, money, drafts, settings, security policy
│   ├── services.tsx         The one place that connects these parts
│   └── proxy.ts             Sets the security policy of every page
├── test/unit/               Logic without a browser
├── e2e/                     Whole flows in a real browser, against the real product
└── Dockerfile
```

`api`, `session`, `live`, `ui` and `lib` may not import from `features`. ESLint checks that.

## Pages

| Address | Shows |
|---|---|
| `/`, `/pricing` | For visitors |
| `/register`, `/login`, `/password/...`, `/invitations/accept` | Accounts, and the links from our emails |
| `/start`, `/orgs` | Leads on after signing in: to the last organization, an invitation, or creating one |
| `/orgs/{orgId}` | Your tasks by how pressing they are, your projects, and what is new |
| `.../tasks`, `.../tasks/{taskId}` | Tasks of all projects, with search and filters; one task |
| `.../projects`, `.../projects/{projectId}/...` | `summary`, `board`, `list`, `milestones`, `people`, `settings` |
| `.../members`, `.../teams`, `.../notifications` | People, invitations, teams, news |
| `.../assistant`, `.../assistant/{conversationId}` | Questions, answers, and suggestions to accept |
| `.../settings/...` | `general`, `security`, `roles`, `labels`, `notifications`, `assistant`, `billing`, `audit` |
| `/account/...` | Name, colours, password, two-step sign-in, sessions |

`?task={taskId}` opens a task beside a board or list. Filters are in the address too, so a view can be sent to someone.

The bar at the top is on every page of an organization. `Ctrl K` goes to its search, which shows projects and tasks while someone types;
Enter shows every match on the page of tasks. **Create** makes a task in any project.

## The look

Everything comes from a few shared parts, so a new page fits in without styling of its own.

| Part | Where | Rule |
|---|---|---|
| Colours, corners, shadows | `src/app/globals.css` | Every colour has a light and a dark value under one name, such as `bg-panel`. Other colours do not exist |
| `Card`, `Panel`, `Rows`, `Table` | `src/ui` | `Card` for one of several things on an overview, `Rows` for lists |
| `Tile`, `Avatar` | `src/ui` | A project is a square and a person is a circle. The ID decides the colour, so it is the same for everyone |
| `StatusChip`, `PriorityIcon`, `TaskMark` | `features/tasks/bits.tsx` | A state is never shown by its colour alone |
| Charts | `features/projects/summary-charts.tsx` | HTML and SVG without a library. Every number is also written out or in a table, and leads to its tasks |

The structure follows what people know from Jira: projects at the side, tabs for the views of a project, a board of cards, and a task with its
details at the right. Name, logo, colours and texts are our own, and the icons are the free ones of Lucide.

The colours of the charts were checked with a script for people who see fewer colours. Yellow is too pale to stand alone on white, so its
name and number stand next to the ring.

## The way of a change

```mermaid
sequenceDiagram
  participant P as Person
  participant W as Page of Ann
  participant API as api
  participant RT as realtime
  participant B as Page of Ben
  P->>W: Drops a card in another column
  W->>W: Shows it there at once
  W->>API: Move task 17, seen as version 4
  alt It worked
    API-->>W: Version 5
    RT-)W: "Task 17 has version 5". Known already, so nothing happens
    RT-)B: "Task 17 has version 5"
    B->>API: Read the board
  else Someone was faster, or it is not allowed
    API-->>W: 412 or 403
    W->>W: Puts the card back and says why
    W->>API: Read the board
  end
```

## Decisions worth knowing

**The browser asks the API directly.** The Next.js server knows no user and holds no token, so it cannot mix up two of them.
[ADR 0019](../adr/0019-browser-talks-to-the-api.md) compares the alternatives.

**The access token lives in memory only.** A reload gets a new one with the cookie, which no script can read. Requests that
need a new token at the same moment share one. If the network fails, nobody is signed out.

**A page asks at once for everything that its address names.** The address of a board contains the organization and the project, so nothing has to wait
for an answer about either. That saves up to half a second ([measurements](../performance/README.md#the-first-page)).

**Session, cache and live connection exist once in each tab, outside of React.** React may begin a page twice before it is complete. What the first attempt
had made would otherwise go on listening, and renew the session a second time.

**Hiding a button protects nothing.** Pages ask `can('project.create')` to leave out what would be refused. The API checks every
request again, and the page shows its refusal in words.

**One schema checks a form twice.** Forms use the same Zod schemas as the API, from `packages/contracts`. Only the API's answer
counts. If it refuses a field, the message appears at that field.

**A lost answer creates nothing twice.** Each creation carries a key. If no answer came, the client repeats it with the same key, also
when the person presses the button again themselves. After 30 seconds without an answer it counts as lost, for example because the network went
silent.

**Live hints only say what to read again.** One table, `live/stale.ts`, lists what each hint makes out of date. The first change shows at
once; those that follow are read together, every 2.5 seconds at most. A hint about your own change is ignored.
When the browser says that the network is back, the page connects again at once and reads what it missed.
Where a network blocks WebSockets, a page that someone looks at reads again about once a minute, and says that live updates are paused.

**What someone typed is kept.** Comments and descriptions that were not sent survive a reload or a wrong click, for that tab. They are
deleted when the person signs out.

**Sensitive steps ask again.** If the API wants fresh proof of who is there, the client asks for the password or a code and then goes on with
the same request. Pages do not have to know about it.

**Text from people is never HTML.** Descriptions and comments are Markdown without raw HTML, and pictures from other servers do not load.
The security policy would stop a script that got in anyway: only scripts with the secret number of that page view run.

**The board works without a mouse.** Cards move with the mouse, with the keyboard, and with a menu, which also serves phones.

**Settings are read when the server starts.** One image fits every environment. If a setting is missing, the server stops and
names it, instead of failing on somebody's screen.

## New in the API

Using the API for real showed what was missing.

| Endpoint | Why |
|---|---|
| `GET /v1/auth/options` | Shows the buttons for Google and GitHub only if they are set up |
| `PUT /v1/me/name` | A name could not be changed |
| `GET /v1/me/invitations`, `POST /v1/me/invitations/{invitationId}/accept` | Someone who registers after an invitation no longer needs its link a second time |
| `GET .../projects/{projectId}/board` | Takes filters: assignee, priority, label, milestone |
| Notification `task.due_soon` | In the morning before a task is due, in the time zone of the organization, its assignee is told |
| `GET .../projects/{projectId}/summary` | Counts by status, priority, person and week. Counting in the browser would need every task |
| `GET .../projects/{projectId}/activity` | What happened in a whole project, newest first |

The summary shows how much open work each person has, which everybody sees on the board anyway. It does not say how much anyone got done:
that is a statistic about individuals, which an organization must switch on first.

## Adding a page

1. Add a file under `src/app` that returns a component from `features`, and nothing more.
2. Read with `useQuery` and show it with `<Loaded query={...}>`, which covers waiting, failure and trying again.
3. Change with `useAction`. It says what went wrong and reads again what is listed in `stale`.
4. Build forms with `<Form schema={...}>` and a schema from the contracts.
5. If others can change the same thing, look at `live/stale.ts`.
6. Give the page one `<Title>`, and add its address to `e2e/accessibility.spec.ts`.

After a change to the API, `pnpm generate:openapi` updates the types. The type check then finds every place that no longer fits.

This version of Next.js differs from many examples on the internet. Its own guides are in `apps/web/node_modules/next/dist/docs`.

## Configuration

Browsers can see all of these except the last one. Never add a secret here.

| Variable | Default in `.env.example` | Meaning |
|---|---|---|
| `APP_NAME` | `SaaS System` | The name on every page |
| `API_URL` | `http://localhost:3000` | Where browsers find the API |
| `REALTIME_URL` | `http://localhost:3002` | Where browsers open the WebSocket |
| `STORAGE_PUBLIC_URL` | `http://localhost:8333` | Where browsers send files |
| `WEB_PORT` | `3100` | Port on your computer |
| `API_INTERNAL_URL` | Not listed | A shorter way to the API for the web server itself. It only reads the prices |

The API must know the web app too: its address belongs in `WEB_URL` and `CORS_ORIGINS`, and in `CORS_ORIGINS` of the storage. In production,
both must be on the same site, such as `app.example.com` and `api.example.com`. Otherwise the browser does not send the cookie.

## Tests

```bash
pnpm test                  # with all other unit tests; 2 seconds
pnpm test:e2e              # builds, starts everything on ports of its own, 57 tests; about 5 minutes
```

`pnpm test:e2e` uses the Chrome on your computer. The [testing guide](../testing/README.md#browsers) says how to use Firefox or the engine of Safari. While writing
tests, leave the product running and repeat only one file:

```bash
cd apps/web
node e2e/stack.ts                                                  # terminal 1
STACK_RUNNING=1 pnpm exec playwright test board.spec.ts --headed   # terminal 2, in Git Bash
```

| File | Proves |
|---|---|
| [start.spec.ts](../../apps/web/e2e/start.spec.ts) | From the first page to a task on a board; password reset; unknown pages; the security policy |
| [board.spec.ts](../../apps/web/e2e/board.spec.ts) | Moving cards in three ways, filters, two people at once, reading only |
| [overview.spec.ts](../../apps/web/e2e/overview.spec.ts) | The summary and its live numbers, the first page, searching and creating from every page, faces as filters, the folded menu |
| [task.spec.ts](../../apps/web/e2e/task.spec.ts) | A whole task, mentions, files with the virus check, two people changing the same thing, scripts hidden in texts and names |
| [members.spec.ts](../../apps/web/e2e/members.spec.ts) | Invitation, changing and losing access while the page is open, full plan, own role |
| [account.spec.ts](../../apps/web/e2e/account.spec.ts) | Two-step sign-in, new password, many tabs at once, sensitive steps, required two-step sign-in |
| [billing.spec.ts](../../apps/web/e2e/billing.spec.ts) | Every state of a subscription, with invented answers of the API |
| [failures.spec.ts](../../apps/web/e2e/failures.spec.ts) | No network, blocked WebSockets, a lost answer, a server in trouble |
| [first-load.spec.ts](../../apps/web/e2e/first-load.spec.ts) | What a first visit costs: size of the scripts, number of requests, none sent twice, none that waits without need |
| [accessibility.spec.ts](../../apps/web/e2e/accessibility.spec.ts) | Pages, dialogs and search results in light, dark and on a phone 360 pixels wide, checked with axe |

Every browser test also fails if React, the security policy or a script reports an error.

We broke the code on purpose in 45 places: 33 for the unit tests and 12 for the browser tests. Three were not noticed at first; they
have tests now.

## Measured

On this computer, with an organization of 30 tasks:

| Step | API requests that count for the organization |
|---|---|
| Open the first page | 7 |
| Load a board or a list from nothing | 10 |
| Load a summary from nothing | 9 |
| Change from the board to the summary | 3 |
| Open a task beside it | 4 |
| Close it, open it again, or go back to the board | 0 |
| Search | 1 for each pause while typing |

The Free plan allows 600 a minute for the whole organization. Five people who keep the same project open while one of them changes something every two
seconds need about 150, because everyone who looks at it reads the change. Beyond the limit, pages keep what they show, wait
and ask again by themselves.

The summary of a project with 10,000 tasks takes the API 26 ms. That is why it counts when someone asks and not in advance.

The first visit to a board loads about 400 kB of scripts, compressed. Later pages add little to that. How long that takes from nearby, from another continent and on a phone is in
the [performance guide](../performance/README.md#the-first-page). The container needs 112 MB of memory.

## Common mistakes

| Mistake | Result |
|---|---|
| Building while `node e2e/stack.ts` or `pnpm start` runs | Windows refuses with `EBUSY`. Stop it first |
| Reading data in a server component | It has no session, so the API answers 401 |
| Copying server data into Zustand or `useState` | Live updates no longer reach it |
| Calling `fetch` directly | No token, no new token, no retry key. Use `useApi()` |
| Forgetting a new hint in `live/stale.ts` | The type check fails. Entering an empty list hides the change from open pages |
| Using `dangerouslySetInnerHTML`, or a script or style from another server | The policy blocks it, and the browser tests fail |
| Opening the app at `127.0.0.1:3100` | The API refuses it. Its address is `localhost:3100` |
| Asking for something only after another answer has arrived, although the address names both | Everybody waits for one more round trip. Add it to `head-start.ts` |
| Asking for a role by name | Custom roles silently do not work. Use `can()` |
| Expecting the paid plan as soon as Stripe sends the browser back | It arrives with the webhook. The billing page waits for it |

## Known limits

- **Buying a plan was not tried with the real Stripe.** The pages were tested with invented answers.
- One switch of the API has no page yet, because nothing uses it: statistics about individuals.
- **Reports over several projects and statistics have no pages and belong to no milestone**, although the brief asks for them. The summary of
  a project covers a part. The tables exist. It needs a decision.
- There is no calendar and no timeline of tasks yet.
- Tested in Chrome, Firefox and the engine of Safari, but not on a real iPhone or Android phone.
- Programs find about a third of the problems that people with disabilities have. Nobody has tried it with a screen reader yet.
- English only. Dates and numbers are also in English.
- Without a network, pages stay readable and keep what was typed. They do not save changes for later.
- Long lists and columns load in parts, with "Show more". ADR 0013 planned to draw only the visible rows. That is worth it above a
  thousand rows on one screen.
- An email address cannot be changed, because the API has no way to do it.

## Checklist

- [x] Everything a person can do through the API has a page, except for the switch above. Compared for all 125 operations
- [x] Live updates, presence, notifications, and catching up after a lost connection
- [x] Server data, live updates and interface state each have one owner
- [x] No token in storage or on the web server; strict security policy with a nonce for each request
- [x] Loading, empty, failed, refused and "plan is full" states on every page
- [x] Light and dark, phone and desktop, mouse and keyboard; no findings by axe
- [x] Whole flows tested in a real browser, also in CI
- [x] The new API routes have tests, also with other people's invitations; the migration was rolled back and applied again
- [x] Image without a shell, with a read-only disk and no fixable vulnerabilities
- [x] Tried in Firefox and in the engine of Safari, in Milestone 12
- [ ] Tried on real phones, and with a screen reader
- [x] Milestone 11 approved, 2026-12-28
