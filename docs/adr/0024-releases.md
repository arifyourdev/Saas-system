# ADR 0024: One signed release for every environment, and two colours on a server

Status: accepted, 2027-01-01

## 1. Context

Staging, a demo and a small start run on one server, with Nginx and Docker Compose ([ADR 0012](0012-aws-runtime-and-edge.md)). Production on AWS follows in Milestone 14. A change should reach people minutes after it was merged, without an interruption, and a bad one should be gone as quickly.

## 2. Problem

How does a version get from a merged pull request to a server, so that nobody who uses the product notices, a fault is undone, and somebody who breaks into GitHub or the registry still cannot run their own code on our servers?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Build on the server from Git | The server needs the source, the tools and the time. What runs there is not what was tested |
| A key for the server in GitHub, and `docker compose up` over SSH | Simple and common. Whoever has the key has the server, each release interrupts everybody for 10 to 20 seconds, and there is no way back |
| A program on the server that fetches the newest images by itself | No key in GitHub. But it knows nothing of migrations, of an order, or of a version that does not start |
| Docker Swarm or a small Kubernetes | Updates without interruption are built in. So is a cluster to look after, for one server |
| Kamal | Close to what we need, with its own proxy. It needs a full login from GitHub, and has no place for signatures or for our rule about migrations |
| **A release that describes itself, and a script on the server that puts it into service** | About 250 lines of our own, which are rehearsed on every change |

## 4. Selected solution

**One commit is one version**, and its full name is the name of the version. CI builds the images once, tests them, and publishes exactly those. Nothing is built a second time for another environment. What differs is in the settings of each server.

**A release is a small image** that says which three images belong together, by their content, and brings the migrations and the files for the server. The workflow `release.yml` signs it without a key of its own: GitHub confirms to [Sigstore](https://www.sigstore.dev) which workflow of which repository is running. One signature therefore covers everything that a server is going to start.

**The server decides.** GitHub may ask for `deploy VERSION`, `rollback` and `status`, and for nothing else: its SSH key opens no shell. The server fetches the release, checks the signature, and refuses what our workflow on the main branch has not signed.

**Two colours.** Databases, files and Nginx stay. The application runs as blue or as green. A new version starts in the free colour, beside the one that people are using. When all of it reports that it is ready, Nginx leads new requests to it, and the script asks for two pages from outside. If one of them is wrong, Nginx leads back. Going back to an earlier version is the same in the other direction. It concerns only the application: a database cannot always read what a newer version of itself has written.

**Migrations only add.** The version before goes on working with the changed database, during a release and after going back. What is no longer used is removed one release later. CI looks for statements that break this rule.

## 5. Reasons for selection

- The same commands put a version into service on staging and in production, so each release to staging rehearses the one to production.
- A key that can only name a version is worth little to a thief. They could bring back a version that we signed once, and that is all.
- Signatures without a key leave nothing to steal, to store or to renew.
- Compose is already the development environment. Nobody has to learn another tool.

## 6. Advantages

- Measured while people used the product: no failed request during an update, a faulty update, a change of settings and a way back. Live updates are interrupted for a third of a second
- From the request to the new version in service it takes about 25 seconds, and the way back takes the same
- A server needs nothing but Docker, and a new one is ready within minutes
- Everything that can go wrong is tried on a throwaway server for every pull request ([guide](../delivery/README.md#the-rehearsal))

## 7. Disadvantages

- Two versions side by side need twice the memory of the application for half a minute
- One server is one server. When it fails, the product is away until another one is set up
- An update of Nginx itself interrupts for about a second, one of PostgreSQL for several. Both are rare, and the release says so in its changes
- Port 22 is open to the world, because GitHub has no fixed addresses. Only keys are accepted
- Signatures without a key are written into a public register, with the name of the repository. For a private repository, that name becomes known

## 8. Scalability implications

A server can be made larger, and `API_REPLICAS` adds processes of the API. More than one server is the task of AWS in Milestone 14.

## 9. Security implications

| If somebody gets | They can | They cannot |
|---|---|---|
| The SSH key in GitHub | Put any version that we signed into service | Run a command, read a setting or a file, reach another computer through the server |
| The registry | Delete releases, or offer another image under a name | Get it started: the signature is missing |
| The right to write to a branch | Open a pull request, which runs the tests without any secret | Publish, sign or deploy |
| The right to merge to `main` | Publish a version and put it on staging | Put it into production without the approval of another person, where the environment asks for one |

Secrets are made on the server and never leave it. GitHub knows none of them.

## 10. Future migration strategy

Amazon ECS takes the same release: the three images by their content, the migrations as a task of their own, and the same signature. Its own gradual deployment replaces the two colours and Nginx. The rule for migrations stays, because there, too, two versions run side by side.
