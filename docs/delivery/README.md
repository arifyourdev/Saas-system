# Delivery

Milestone 13. How a change gets from a computer to the people who use the product: images, environments, checks on every change, signatures,
updates that nobody notices, and the way back. Why it is done this way is in [ADR 0024](../adr/0024-releases.md). AWS follows in Milestone 14, with the same
images and the same rules.

```mermaid
flowchart LR
  pr["Pull request"] -->|"CI: tests, scans,<br/>a rehearsed release"| main["main"]
  main -->|"Release: the same tests,<br/>then publish and sign"| reg[("Registry:<br/>one signed release")]
  reg -->|"by itself"| staging["Staging"]
  reg -->|"Deploy: by hand,<br/>after an approval"| prod["Production"]
  prod -->|"Deploy: rollback"| prod
```

## Try it

You need Docker, and the images of the application on your computer. The rehearsal sets up a server that exists only for this, and takes one version
after another through it, while people use the product. It touches nothing else and removes everything at the end.

```bash
docker compose --env-file .env -f infra/compose/compose.yaml --profile app --profile ai build
pnpm rehearse              # about ten minutes the first time, then eight
pnpm scan                  # weaknesses in our own code, workflows, scripts and migrations; secrets in any commit
```

## Environments

| | Development | Staging | Production |
|---|---|---|---|
| Where | Your computer | One server | One server, or AWS from Milestone 14 |
| Files | [infra/compose](../../infra/compose/compose.yaml) | [infra/server](../../infra/server) | The same |
| A new version | You build it | After every merge | By hand, after an approval |
| Settings and secrets | `.env`, made by `pnpm setup:env` | `/etc/saas/settings.env`, made by `setup.sh` on the server | The same, with values of its own |
| People and data | Invented: `db/seed` | Invented, never a copy of production | Real |
| Email | Caught: http://localhost:8025 | Caught, or sent if `SMTP_URL` is set | Sent |
| Payments | None, or a Stripe sandbox | A Stripe sandbox | Live |
| Certificates | None | Let's Encrypt | Let's Encrypt |
| Passwords of databases | Simple and public, so the ports are open to this computer only | Random. Nothing but Nginx and SSH can be reached | The same |

Staging and production differ only in their settings. The files, the images and the commands are the same, so whatever works on staging has been tried in
the way in which production will do it.

## Folders

```text
apps/*/Dockerfile                  The three images: core (API, worker, live updates), web, ai
infra/compose/                     Your computer: compose.yaml, and files for tests, demo, load and scans
infra/server/                      A server
├── setup.sh                       Prepares it: folders, secrets, and who may deploy
├── settings.example.env           Every setting, explained
├── saas                           The command on the server: deploy, rollback, status
├── deploy.sh                      What a deployment does, step by step
├── compose.yaml                   What stays: Nginx, databases, files, virus scanner
├── compose.app.yaml               What changes: one version of the application, blue or green
├── nginx.conf                     Certificates, limits, and the way to each part
├── Dockerfile, publish.ts         The release: one image that names the others and brings the files above
└── test/                          The rehearsal
.github/workflows/                 ci.yml, release.yml, deploy.yml, nightly.yml
.github/ruleset.json               The rules for the main branch
scripts/scan.sh                    The scanners, and db/lint.sh for migrations
```

## Branches

There is one branch that lasts, `main`, and it can always be released. Work happens on short branches, and comes back as a pull request within a day or
two. What is not ready is hidden behind a setting, and not kept away on a long branch.

```bash
git switch -c board-filter main
git push -u origin board-filter     # then open a pull request on GitHub
```

- Each pull request becomes one commit on `main` (squash), so one commit is one change, one version, and one thing to go back from.
- An urgent repair takes the same way. There is no shortcut, because the way takes minutes, and a hurried change needs the tests most.
- There are no branches for releases or environments. Which version is where, GitHub shows under *Deployments*, and each server says with `saas status`.

[ruleset.json](../../.github/ruleset.json) makes GitHub enforce it: no direct change of `main`, no change of its history, and no merge before the check "Everything is
fine" is green. To set it up: *Settings → Rules → Rulesets → Import a ruleset*.

## What runs when

| | When | What |
|---|---|---|
| [CI](../../.github/workflows/ci.yml) | Every pull request | Types, lint, module borders and unit tests; integration, database, AI and browser tests; unusual requests to every endpoint; the three images, a rehearsed release, and a scan of the images; weaknesses in our own code, secrets |
| [Release](../../.github/workflows/release.yml) | Every commit on `main` | The same again, built from nothing. Then those very images are published and signed, and staging gets them |
| [Deploy](../../.github/workflows/deploy.yml) | By hand | A version, or the one before, on staging or production |
| [Nightly](../../.github/workflows/nightly.yml) | Every night | Thousands of other unusual requests; Firefox and WebKit; weaknesses found since yesterday in what we use and in the newest release; our whole code |

`pnpm scan` runs six scanners at the same time, in half a minute:

| Part | Program | Looks for |
|---|---|---|
| `secrets` | Gitleaks | Passwords and keys, in every commit that there ever was |
| `code` | Semgrep | Patterns in our code that tend to be weaknesses |
| `workflows` | zizmor | Ways in which a pull request could take a workflow over |
| `workflow-syntax` | actionlint | Mistakes in workflows that would show only when they run |
| `scripts` | ShellCheck | Mistakes in scripts, some of which run on a server as root |
| `migrations` | squawk | Statements that stop people from working, or break the version before |

They are programs of other people, so they get only what Git knows, never `.env`, and all but Semgrep have no way to the internet. Semgrep fetches its newest rules
each time. If one of them names code that has been there for long, CI is red for everybody until somebody has looked at it: repair it, or write next
to it why it is none (`nosemgrep`, as in [extract.py](../../apps/ai/src/saas_ai/knowledge/extract.py)).

## Set up a server

It takes about half an hour, most of it waiting for other people's programs.

**1. Get what you need.** A server with Ubuntu 24.04 or 26.04, an x86-64 processor, 4 cores, 8 GB of memory and 80 GB of disk. For staging, 2 cores and
4 GB are enough: everything together needs about 2 GB, and 0.7 GB more while a version is being replaced. Two names that lead to it, such as
`app.example.com` and `files.example.com`, with an `A` record each, and an `AAAA` record if it has IPv6. From outside, only the ports 22, 80 and 443 have
to be open.

**2. Install Docker** on it, [as Docker describes it](https://docs.docker.com/engine/install/ubuntu/). Version 28 or later.

**3. Make a key for GitHub** on your computer, and copy the files to the server:

```bash
ssh-keygen -t ed25519 -N "" -C github -f deploy-key
scp -r infra/server root@app.example.com:setup
```

**4. Prepare the server.** The last argument is the public half of the key:

```bash
ssh root@app.example.com
cd setup && bash setup.sh app.example.com files.example.com OWNER/REPOSITORY "ssh-ed25519 AAAA... github"
nano /etc/saas/settings.env      # name of the product, email, payments, assistant
```

**5. Tell GitHub about it.** *Settings → Environments*: make `staging` or `production`, with

| | |
|---|---|
| Variable `DOMAIN`, variable `KNOWN_HOSTS` | `setup.sh` printed both |
| Secret `DEPLOY_SSH_KEY` | The content of the file `deploy-key`. Delete that file afterwards |
| *Deployment branches* | Only `main` |
| *Required reviewers*, for production | Who has to agree. On a private repository, GitHub offers this only with the Enterprise plan |

**6. Let the server read the releases.** After the first release, GitHub keeps the four packages private. Either make them public, as they contain no secret,
or sign in once on the server with a token that may only read packages: `docker login ghcr.io`.

**7. Deploy.** *Actions → Deploy → Run workflow*, or on the server:

```bash
saas deploy VERSION              # the full name of a commit on main
saas status
```

Nginx fetches the certificates by itself, within seconds after the first start, and renews them long before they end. Nothing has to be set up for that.

## What a deployment does

`saas deploy` fetches the release, checks that our workflow signed it, and starts [deploy.sh](../../infra/server/deploy.sh):

| | | For visitors |
|---|---|---|
| 1 | Get the images | Nothing changes |
| 2 | Bring databases, storage and virus scanner up to the files of this release | Nothing, unless one of them has a new version |
| 3 | Migrations | The version in service goes on with the changed database |
| 4 | Start the new version in the free colour, and wait until all of it is ready | Nothing |
| 5 | Put the script files of its pages beside the earlier ones, where they stay for a week | Pages that are open find their files |
| 6 | Nginx reads its new configuration | New requests go to the new version, those on their way finish at the old one |
| 7 | Ask for a page and for the API through Nginx. If one is wrong after 10 seconds: back to the old version | |
| 8 | Stop the old version | Live updates connect again, within a third of a second |

If a step fails, the version before stays in service, or comes back. That goes for a database that does not start, too: it gets the files and the settings
back with which it ran before. The deployment says what happened, and the command that shows why. It does not print the messages of the application, because
the log of a public repository can be read by everybody.

Once started, a deployment comes to its end, even if GitHub loses the connection. A second one meanwhile is refused.

## Changes of the database

Two versions of the application use the same database during a release, and after going back. So:

**A migration only adds.** Removing or renaming takes two releases:

| Release | Change | Works with the version before |
|---|---|---|
| 1 | Add the new column. Write both, read the new one where it is filled. A job fills the rest | Yes, it does not know the column |
| 2 | Drop the old column, which nothing has used since release 1 | Yes, that is release 1 |

- A new column may be empty or has a default. The version before does not fill it.
- An index on a large table: `CREATE INDEX CONCURRENTLY`, in a file of its own that begins with `-- migrate:up transaction:false`.
- A migration gives up after waiting for a lock for 5 seconds, so it never holds up people for long. Then try again at a quieter time.

`pnpm scan` and CI read every new migration with [squawk](https://squawkhq.com/docs/rules), and name the statements that break this rule or stop people from
working. Where one is right, as in release 2, the file says so, and why:

```sql
-- migrate:up
-- Nothing has used it since the release of 12 January.
-- squawk-ignore ban-drop-column
ALTER TABLE core.tasks DROP COLUMN colour;
```

**A migration on `main` is not changed any more.** A database remembers which ones it has, and not what was in them, so a change would reach only new
databases. CI refuses it. If a migration fails in production, correct the data that it stumbled over, and deploy again.

## The way back

*Actions → Deploy → rollback*, or `saas rollback` on the server. Without a version it takes the one that was in service before, and with one any that has been
in service there. It takes as long as a deployment, and nobody notices it either. The last five versions are still on the server, so the registry is not
needed.

**Only the application goes back.** Databases, storage and Nginx keep the version that they have, because a database cannot always read what a newer one has
written. Migrations stay too: undoing one would delete what people have entered since. That is why they only add.

The server knows how far back is safe: to the version that was in service when the database changed last, or to any that knows all of its changes. It
refuses to go further. Then the better way is forward: undo the change in Git (`git revert`), and release that.

## Settings and secrets

| Where | What |
|---|---|
| [settings.example.env](../../infra/server/settings.example.env) | Every setting of a server, with an explanation |
| `/etc/saas/settings.env` | The values. Only root can read it. `setup.sh` made up every secret, so they exist nowhere else: **keep a copy in your password manager**, above all of `APP_SECRET_KEYS`. The server itself keeps one of those that worked last, in `/var/lib/saas` |
| GitHub, for each environment | The address of the server, its host key, and a key that may ask for a deployment. Nothing of the product |
| `.env` on your computer | Development only, never in Git |

After a change, put the present version into service again: `saas deploy`, without a version. That, too, goes through the other colour, so nobody notices.

When a new version needs a setting that the file does not have yet, its deployment stops before anything changes and names it. Copy the new `infra/server` to the
server and run `setup.sh` again: it adds what is missing and changes nothing else.

To replace a secret:

| Secret | How |
|---|---|
| `AUTH_SIGNING_KEYS` | Put the new key in front of the old one, with a comma between them, and deploy. Remove the old one after ten minutes, when nothing signed with it is valid any more, and deploy again. Nobody has to sign in again |
| `APP_SECRET_KEYS` | The same, but the old one stays: it can still open what was locked with it. See the [guide on identity](../identity-access/README.md) |
| `AI_SERVICE_SECRETS` | New one in front, deploy, remove the old one, deploy |
| `STRIPE_WEBHOOK_SECRETS` | Both, with a comma between them, until Stripe uses only the new one |
| `OPENAI_API_KEY`, `STRIPE_SECRET_KEY`, `SMTP_URL`, keys of Google and GitHub | Replace, deploy, then delete the old one where it was made |
| Passwords of the database | [Below](#a-new-password-for-the-database) |
| `DEPLOY_SSH_KEY` | Run `setup.sh` with a new key. Only the newest one is accepted |

### A new password for the database

PostgreSQL reads the passwords in the settings only once, when it creates the database. Later both sides have to change, and for some seconds the application cannot
open new connections:

```bash
new=$(openssl rand -hex 24)
docker exec -i saas-base-postgres-1 psql -U postgres <<<"ALTER ROLE app_core PASSWORD '$new'"
sed -i "s/^APP_CORE_PASSWORD=.*/APP_CORE_PASSWORD=$new/" /etc/saas/settings.env
saas deploy
```

## Nginx

It is the only part that the internet can reach, besides SSH. What [nginx.conf](../../infra/server/nginx.conf) does:

| | |
|---|---|
| Certificates | Asks Let's Encrypt for them and renews them, without another program. Names that are not ours get no answer |
| Protocol | TLS 1.2 and 1.3, HTTP/2. Browsers are told to never use the unprotected way again |
| Ways | `/v1/` to the API, `/realtime/` to live updates, everything else to the web app. Health checks and the addresses for our own services have no way in |
| Files | Under a name of their own, so that a file that somebody uploaded can never act as the person who opens it |
| Limits | 100 requests a second for one visitor, before they cost anything. With IPv6, a visitor is a whole network |
| Who is asking | Writes the address of the visitor itself. What a visitor says about that is overwritten |
| Log | One line of JSON for each request, without what follows the question mark: signatures and codes are there |
| Nothing answers | A page that tries again by itself, and for the API an error in its usual form |

To look at it: `docker logs --follow saas-base-nginx-1`.

## The rehearsal

[rehearsal.ts](../../infra/server/test/rehearsal.ts) is a test of everything above, with real parts: Ubuntu with SSH and Docker in a container, the real setup, Nginx, a
registry, and [Pebble](https://github.com/letsencrypt/pebble), the certificate authority that Let's Encrypt made for tests. Nothing in it reaches the internet. While versions change, somebody
outside sends about 60 requests a second and keeps one page with live updates open.

| While people use the product | Requests | Failed | Slowest | Live updates were silent for |
|---|---|---|---|---|
| An update, with a migration and another setting for a database | 2,226 | 0 | 0.2 s | 0.3 s |
| Four faulty versions in a row: the migration fails, the program does not start, it answers wrongly, a database does not start | 5,888 | 0 | 1.2 s | Not at all |
| The way back | 1,567 | 0 | 0.2 s | 0.3 s |
| A changed setting | 1,651 | 0 | 0.4 s | 0.2 s |

It also tries:

- a release without our signature, one that somebody else signed, and an old one under a new name
- other commands with the key of GitHub, and every port that should be closed
- a connection that is lost in the middle of a deployment, and two deployments at once
- two migrations of which only the first works, and a setting that a database does not accept
- a power failure
- an application that is gone: people get a page that says so
- whether anything that left the server contains one of its secrets

It runs on every pull request, with the images of that change.

## When something goes wrong

| | |
|---|---|
| "It does not get ready" | `docker compose --project-name saas-green logs --tail 50`, with the colour that the message names. Often a setting is wrong |
| "One of them does not start" | The same with `saas-base`. The line above the message names the container. Changed a setting of a database? It is not in use, but still in the file |
| "No answer at https://…" on a new server | Do both names lead to this server? `docker logs saas-base-nginx-1 2>&1 \| grep acme` says what the certificate authority answered. Nginx tries again every minute |
| "is not signed by our workflow" | The version was not released by `release.yml` on `main`, or the repository has another name now: `SIGNED_BY` in the settings |
| "There is no release" | The Release workflow is not finished, or the server may not read the packages: step 6 above |
| "Another deployment is running" | `ls -t /var/log/saas \| head -1` names its log |
| A page shows an error after a release | `saas rollback` first, then look for the reason |
| `pnpm scan` found a secret in a commit | Replace it where it was made. Deleting the commit does not help: somebody may have read it already. Then put the fingerprint that the scanner shows into `.gitleaksignore` |
| The server is gone | Set up a new one with the copy of its settings. The data comes back from a backup, which Milestone 14 brings |

## Decisions in the code

| Where | Decision | Why |
|---|---|---|
| [apps/core/Dockerfile](../../apps/core/Dockerfile) | Exactly the packages of the lockfile, in an image without a shell | Nothing runs that no test has seen, and an intruder finds no tools |
| [release.yml](../../.github/workflows/release.yml) | Releases are built without any cache | Another run could have changed it, and then we would sign that |
| | Signing is done in this file, and in no other | The signature names the file. A server accepts only this one |
| [deploy.yml](../../.github/workflows/deploy.yml) | By hand, only versions that the whole Release workflow has passed | Otherwise "I am sure it works" would be enough |
| [saas](../../infra/server/saas) | The version inside a release has to be the one that was asked for | Or an old release with a known weakness could be offered under a new name |
| [deploy.sh](../../infra/server/deploy.sh) | Nginx and PgBouncer get their signal from inside their container | After `docker kill --signal HUP`, Docker takes a container for stopped on purpose. It then stays off when the server starts again. The rehearsal found it |
| [compose.yaml](../../infra/server/compose.yaml) | Only what talks to other companies has a way out to the internet | Somebody who gets into the web server or a database finds no way to carry data away |
| | No password has a default | A forgotten one stops the start, instead of being known to everybody |
| [nginx.conf](../../infra/server/nginx.conf) | Names of containers are looked up again every few seconds | One that starts anew can have another address |

## Common mistakes

| Mistake | Consequence |
|---|---|
| Changing `/var/lib/saas` or a container by hand | The next deployment overwrites it. Change the files in Git |
| Building again for production | What people get is not what was tested. Tags and packages may have changed meanwhile |
| A new name for a column in one release | The version before stops working in the middle of the release |
| Copying production data to staging | Real people get emails, and their data lies on a server that is watched less |
| The same key or the same secrets for two servers | Whoever gets into staging is in production |
| Changing a migration that is on `main` | It works on a new database, and in no other. CI refuses it |
| Putting a secret into the settings of a build | It stays readable in the image for ever |

## Known limits

- **The workflows have not run on GitHub yet**, because they have not been pushed. Two programs checked them, and every command in them was tried here. Expect the first run to show
  something small.
- **One server has no second one.** If it fails, the product is away until another is ready. AWS in Milestone 14 changes that.
- **No backups yet.** They come with Milestone 14. Until then, do not keep anything on a server that nobody may lose.
- Updating Nginx itself interrupts for about a second, updating PostgreSQL, PgBouncer or the storage for several. The application, Redis and the virus scanner are
  replaced unnoticed.
- A wrong setting of PostgreSQL is taken back by itself, but the product stands still for some seconds until then.
- The images are for x86-64 processors. ARM needs a second build.
- Applications can still reach `169.254.169.254`, where some providers offer data about the server. Do not put secrets into the "user data" of a server, and on AWS keep the limit of one hop.

## Checklist

- [x] Images that hold only what runs, and nothing in them is an administrator
- [x] One environment for development, and one set of files for staging and production
- [x] Short branches, and rules for `main` in a file that GitHub takes
- [x] Every change: types, lint, tests, images, scans and a rehearsed release
- [x] A release is built once and signed. Staging gets it by itself, production after an approval
- [x] A server refuses what our workflow has not signed
- [x] Updates, faulty versions, changed settings and the way back, without one failed request
- [x] Migrations only add, and a scanner says so if one does not
- [x] Nginx fetches and renews its certificates by itself
- [x] Secrets are made on the server and never leave it
- [x] 18 protections taken out on purpose. The rehearsal noticed 17, and behind the last one there is a second
- [ ] The workflows seen running on GitHub
- [ ] A real server with names of its own
- [ ] Milestone 13 approved
