# Projects, tasks and files

Milestone 7. Teams can now plan and do their work: projects with their own members and roles, tasks on a board,
dependencies, labels, milestones, comments, history, search, and files that are checked for malware.

## Try it

```bash
pnpm install
pnpm setup:env             # adds the storage and scanner settings to your .env
pnpm dev:infra             # applies the new migration; now also starts file storage and ClamAV
pnpm build
pnpm dev:api               # terminal 1
pnpm dev:worker            # terminal 2; scans the files
```

ClamAV needs about 1 GB of memory. Sign in and create an organization as in the
[membership guide](../membership/README.md#try-it), then:

```bash
org=http://localhost:3000/v1/orgs/ORG_ID; auth="authorization: Bearer PASTE_IT_HERE"; json='content-type: application/json'

curl $org/projects -H "$auth" -H "$json" -d '{"name":"Website Relaunch"}'            # its key becomes WR
curl $org/projects/PROJECT_ID/tasks -H "$auth" -H "$json" -d '{"title":"Write the copy"}'   # WR-1
curl $org/projects/PROJECT_ID/board -H "$auth"                                        # columns with their IDs
curl $org/tasks/TASK_ID/move -H "$auth" -H "$json" -d '{"statusId":"STATUS_ID"}'
curl "$org/tasks?q=copy" -H "$auth"
```

Sending a file takes three steps. The second command needs one `-F` for each field in the first answer, and the file last:

```bash
curl $org/tasks/TASK_ID/attachments -H "$auth" -H "$json" -d '{"fileName":"notes.txt","sizeBytes":12}'
curl UPLOAD_URL -F 'key=...' -F 'Policy=...' -F file=@notes.txt
curl -X POST $org/tasks/TASK_ID/attachments/ATTACHMENT_ID/complete -H "$auth"
```

## Folders

```text
apps/core/src/
├── modules/tasks/           Tasks, board, statuses, labels, dependencies, watchers, history
│   ├── domain/rank.ts       A position between two cards
│   ├── application/
│   └── worker/              Frees the work of people who leave
├── modules/projects/        Projects, their members and teams, milestones
├── modules/collaboration/   Comments, mentions, attachments
│   └── worker/              Scans files, deletes files
├── modules/access/application/project-access.ts   Who may do what in a project
└── platform/storage/        S3 and ClamAV
packages/contracts/src/      projects.ts, tasks.ts, collaboration.ts
db/migrations/20261227001500_work_and_files.sql
```

`tasks` knows nothing of the other two. Projects ask it to set up a board, and comments ask it who may open a task.

## Endpoints

All start with `/v1/orgs/{orgId}`. The [API description](../api/openapi.json) has every field.

| Endpoint | Permission in the project | Does |
|---|---|---|
| `GET /projects` | | Those you can open. Filter by `status`, `archived`, `mine`, `q` |
| `POST /projects` | `project.create` in the organization | Create, and become its lead and project manager |
| `GET`, `PATCH`, `DELETE /projects/{projectId}` | `project.read`, `.update`, `.delete` | Read, change, archive, delete |
| `/projects/{projectId}/members`, `/teams` | `project.manage_members` to change | Who works in it, and as what |
| `/projects/{projectId}/milestones` | `milestone.manage` to change | Goals with a date and their progress |
| `/projects/{projectId}/statuses`, `/status-order` | `workflow.manage` to change | The columns of the board |
| `GET /projects/{projectId}/board` | `project.read` | Every column with its first tasks. Filter by `assignee`, `priority`, `labelId`, `milestoneId` |
| `GET /projects/{projectId}/summary` | `project.read` | Tasks counted by status, priority, person and week |
| `GET /projects/{projectId}/activity` | `project.read` | The history of all its tasks, newest first |
| `GET /tasks` | `project.read` | Filter, sort and search across projects |
| `POST /projects/{projectId}/tasks` | `task.create` | Create a task or subtask |
| `GET`, `PATCH`, `DELETE /tasks/{taskId}` | `project.read`, `task.update`, `task.delete` | Changing the assignee needs `task.assign` |
| `POST /tasks/{taskId}/move` | `task.update` | Another column or position |
| `/tasks/{taskId}/labels/{labelId}`, `/blockers/{blockerId}` | `task.update` | Connect and disconnect |
| `PUT`, `DELETE /tasks/{taskId}/watch` | `project.read` | Follow a task |
| `GET /tasks/{taskId}/activity` | `project.read` | Its history |
| `/tasks/{taskId}/comments` | `comment.create`, `comment.moderate` | Discuss. Only authors edit; moderators can delete |
| `/tasks/{taskId}/attachments`, `.../complete`, `.../download` | `attachment.create`, `project.read` | Files |
| `/labels` | `label.manage` in the organization, to change | Labels, shared by all projects |

A project you cannot see answers `404`, as if it did not exist. One you can see but not change answers `403`.

## The way of a file

```mermaid
sequenceDiagram
  participant B as Browser
  participant API as api
  participant S as Storage
  participant W as worker
  B->>API: name and size
  API->>API: May attach here? Space left in the plan?
  API-->>B: Signed form, valid for 10 minutes
  B->>S: The file, into the uploads bucket
  B->>API: complete
  API-)W: file.uploaded
  W->>S: Read the file, pass it to ClamAV
  alt clean
    W->>S: Copy to the files bucket, if unchanged since the scan
  else malware
    W->>S: Delete it
  end
  B->>API: download
  API-->>B: Address in the files bucket, valid for 5 minutes
```

[ADR 0017](../adr/0017-file-storage-and-scanning.md) explains the choice of storage and scanner.

## Decisions worth knowing

**One function decides access inside a project.** Row-level security separates organizations, not projects. So every use
case calls `requireInProject` or `requireInTask` first. Lists use `visibleProject`, and a test compares both answers for
80 combinations of people and projects.

**Hidden projects do not leak through links.** A blocker in a project you cannot see is left out of the task, its counter
and search. The history stores the ID of a blocker, never its key.

**Nobody gives out rights they lack in this project.** The same rule as for roles in the organization, now for project
members and teams. Anyone can take themselves out.

**A card's position is a piece of text.** Between `A` and `B` there is always room for `AV`, so moving a card changes that
card alone. New positions and task numbers in one project are given out one at a time, otherwise two people could put
their cards on the same spot.

**Moving needs no version, editing does.** When two people drag the same card, the last one wins, as they would expect.
When two people edit the same description, the second gets `412` instead of erasing the first one's text.

**Columns have a meaning besides their name.** Teams call them what they like. The category tells the system when a task
is finished. A column in use cannot switch between finished and unfinished, because that would rewrite history.

**Work never stays with someone who is gone.** When a person leaves the organization, or can no longer open a project after
being taken out of it, their unfinished tasks go back to nobody. Finished ones keep their name.

**Deleting a project changes one row.** Its tasks become unreachable with it, and are erased together after 30 days. An
operator can undo it until then.

**Used storage is counted, not tracked.** It is the sum of the files that exist, counted from the moment they are
announced. A separate counter would drift with every failed upload.

**A file's row outlives the file.** The row goes only after storage confirmed the deletion. If the worker crashes halfway,
the hourly job finds the row and tries again, so no forgotten file stays behind.

## Speed

Measured on a laptop with 100,000 tasks in one organization, including the network layer of Docker Desktop:

| Request | Typical | Slowest 5% above |
|---|---|---|
| One task | 23 ms | 28 ms |
| 25 tasks, any sort order | 14 to 21 ms | 18 to 25 ms |
| Board, 175 cards | 37 ms | 48 ms |
| Search for a rare word | 19 ms | 23 ms |
| Search for a word in 14,000 tasks | 39 ms | 48 ms |

Measuring found two slow queries that small test data had hidden. Board columns were sorted completely to show the first
50 cards, and "everything assigned to me" read the whole table. The first needed a different condition, the second an
index. The database tests now check both plans.

## Configuration

| Variable | Used by | Default in `.env.example` | Meaning |
|---|---|---|---|
| `STORAGE_REGION` | Both | `us-east-1` | Region of the buckets |
| `STORAGE_URL` | Both | Local storage | Leave out on AWS |
| `STORAGE_PUBLIC_URL` | API | Local storage | Address for browsers, if different |
| `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | Both | Local values | Leave out on AWS, where the server's role is used |
| `STORAGE_UPLOADS_BUCKET`, `STORAGE_FILES_BUCKET` | Both | `saas-uploads`, `saas-files` | Must be two different buckets |
| `SCANNER_URL` | Worker | `tcp://127.0.0.1:3310` | ClamAV |

In production, give the uploads bucket a lifecycle rule that deletes everything after one day, and make both private. The
hourly job `delete-files` clears unfinished uploads after a day, and the files of deleted projects and closed
organizations after 30 days.

## Tests

| File | Proves |
|---|---|
| [projects.test.ts](../../apps/core/test/integration/projects.test.ts) | Every built-in project role against every route, archive, keys, members, leaving |
| [tasks.test.ts](../../apps/core/test/integration/tasks.test.ts) | Numbers, positions and circles under simultaneous requests; filters, search, history, comments |
| [files.test.ts](../../apps/core/test/integration/files.test.ts) | Real uploads and scans, malware, swapped files, storage limit, cleaning up |
| [access.test.ts](../../apps/core/test/integration/access.test.ts) | All 47 new endpoints refuse other organizations |
| [work.test.ts](../../apps/core/test/unit/work.test.ts) | Positions, keys, file names, filter rules |
| [080_files.sql](../../db/tests/080_files.sql) | Which files are due for deletion, and what goes with a project |

We removed 24 protections on purpose. The tests noticed 22. One of the others was the lock behind card positions; its test
is now sharper and notices. The last is a second check behind another one, and removing it alone changes nothing.

## Common mistakes

| Mistake | Result |
|---|---|
| Querying tasks without `requireInTask` or a list of visible projects | Private projects leak inside the organization |
| Setting `rank` or `number` without `lockBoard` | Two cards on one position |
| Showing descriptions or comments as HTML | Script injection. They are stored as written; whoever displays them must make them safe |
| Filtering one project with `= any(...)` | Correct, but the index order is lost and the whole project is sorted |
| Sending `file` before the other form fields | Storage ignores what follows the file and refuses the upload |
| Counting a file as uploaded when the browser says so | It may never have arrived. `complete` looks for it |

## Known limits

- Losing access because a team was removed, or because a project became private, does not free the person's tasks. Only
  leaving the project or the organization does.
- Moving a card counts as a change. Someone editing that task at the same time gets `412` and has to load it again.
- Search finds whole words and their forms, not beginnings: `invoic` finds `invoices`, `inv` does not.
- Combining filters without a project can read all tasks of an organization, for example everything one person created. It
  took 16 ms with 100,000 tasks and grows with them. The database stops any query after 15 seconds.
- Sorting by priority reads all matching tasks of the project. This is the one sort order without an index.
- Creating many tasks in one project happens one at a time, about 50 per second here. Imports will need a bulk endpoint.
- Tasks cannot move to another project. Keys, columns and permissions would all have to change.
- Mentioned people are told since [Milestone 8](../realtime/README.md).
- ClamAV cannot look inside encrypted archives.

## Checklist

- [x] Projects with roles, teams, lead, dates, status, archive and milestones
- [x] Tasks with subtasks, dependencies, priorities, labels, estimates, assignment and history
- [x] Board with own columns, order and limits as a signal
- [x] Filters, five sort orders and full-text search
- [x] Comments with mentions; attachments scanned before anyone can download them
- [x] Storage limit enforced; files of closed organizations deleted, so these can be erased
- [x] Every new route is in the permission matrix and the isolation test
- [x] Measured with 100,000 tasks
- [x] The migration was rolled back and applied again
- [x] The whole flow works on the built image, with a real upload and a test virus
- [x] Milestone 7 approved, 2026-12-27
