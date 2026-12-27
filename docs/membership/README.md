# Organizations, members and teams

Milestone 6. People can now create an organization, invite others by email, manage who belongs to it, group members
into teams, and close it again. Until now only tests could create an organization.

## Try it

```bash
pnpm install
pnpm setup:env
pnpm dev:infra             # applies the new migration
pnpm build
pnpm dev:api               # terminal 1
pnpm dev:worker            # terminal 2; sends the invitations
```

Register first, as in the [access guide](../identity-access/README.md#try-it). Completing the registration returns an
`accessToken`. Then:

```bash
api=http://localhost:3000/v1; auth="authorization: Bearer PASTE_IT_HERE"; json='content-type: application/json'

curl $api/orgs -H "$auth" -H "$json" -d '{"name":"Acme"}'            # returns the organization's id
curl $api/orgs/ORG_ID/roles -H "$auth"                                # find the id of the role to give
curl $api/orgs/ORG_ID/invitations -H "$auth" -H "$json" \
  -d '{"email":"colleague@example.com","roleId":"ROLE_ID"}'
```

The invitation is in Mailpit, at <http://localhost:8025>. Its page arrives with the web app in Milestone 11. Until then,
register the colleague and send the part after `#token=` with their access token:

```bash
curl $api/invitations/accept -H "$auth" -H "$json" -d '{"token":"PASTE_IT_HERE"}'
```

## Folders

```text
apps/core/src/
├── modules/organizations/
│   ├── domain/              Address from a name; names made safe for email. No I/O
│   ├── application/         organizations, settings, members, invitations, teams
│   ├── http/                One controller for each of them
│   └── worker/              Sends invitation emails
├── modules/access/application/
│   ├── access-changes.ts    The one way to change who may do what
│   └── role-queries.ts
└── platform/http/
    ├── page.ts              Sorted lists with a cursor, now used by every list
    └── idempotency-key.ts
packages/contracts/src/      members.ts, invitations.ts, teams.ts, organizations.ts
db/migrations/20261227001400_membership.sql
```

## Endpoints

The [API description](../api/openapi.json) has every field.

| Endpoint | Who | Does |
|---|---|---|
| `GET /v1/orgs` | Signed in | The organizations you can open, for the switcher |
| `POST /v1/orgs` | Signed in | Create one and become its owner |
| `DELETE /v1/orgs/{orgId}` | `org.delete`, with fresh proof | Close it |
| `GET /v1/orgs/{orgId}/members`, `/{userId}` | `org.read` | Filter by `status`, `roleId`, `q`; sort by `name` or `-joinedAt` |
| `PATCH /v1/orgs/{orgId}/members/{userId}` | `member.update` | Suspend or restore |
| `DELETE /v1/orgs/{orgId}/members/{userId}` | `member.remove` | Remove |
| `DELETE /v1/orgs/{orgId}/me` | `org.read` | Leave |
| `GET`, `POST /v1/orgs/{orgId}/invitations` | `member.invite` | List by `status`, invite |
| `POST .../invitations/{invitationId}/resend` | `member.invite` | Send again, 7 more days |
| `DELETE .../invitations/{invitationId}` | `member.invite` | Revoke |
| `POST /v1/invitations/preview` | Holder of the link | What the invitation is for |
| `POST /v1/invitations/accept` | Signed in with the invited address | Join |
| `GET /v1/orgs/{orgId}/teams`, `/{teamId}`, `/{teamId}/members` | `org.read` | Read teams |
| `POST`, `PATCH`, `DELETE` on teams, `PUT`, `DELETE` on team members | `team.manage` | Change teams |

To hand over ownership, make the other person an owner with `PUT /members/{userId}/role`, then change your own role or
leave.

## From invitation to member

```mermaid
sequenceDiagram
  participant A as Admin
  participant API as api
  participant W as worker
  participant G as Guest
  A->>API: POST invitations (email, role)
  API->>API: Holds the role's permissions? Free seat?
  API->>API: Save the invitation, audit entry and event together
  API-->>A: 201
  W->>G: Email with the link, computed at this moment
  G->>API: preview (token)
  API-->>G: Organization, inviter, role
  Note over G: Signs in, or registers first
  G->>API: accept (token)
  API->>API: Same address? Still open? May the inviter still give this role?
  API-->>G: Member
```

## What happens when

| Event | Access | Seat | Teams and projects | History |
|---|---|---|---|---|
| Invited | None | Held for 7 days | None | |
| Suspended | Ends at once | Freed | Kept for their return | Kept |
| Removed, or left | Ends at once | Freed | Deleted, and their open invitations revoked | Kept, address hidden |
| Invited back | New role only | Used | Start empty | Continues |
| Organization closed | Ends for everyone at once | | Untouched for 30 days, then deleted for good | |

To undo closing within the 30 days, an operator runs
`UPDATE core.organizations SET deleted_at = NULL WHERE id = '...'`. Invitations stay revoked.

## Decisions worth knowing

**The link is not enough to join.** The person must also be signed in with the invited address. Otherwise anyone who
receives a forwarded email gets in.

**An invitation is only as good as its inviter.** When it is accepted, the inviter's rights are checked again. Someone
demoted or suspended since then cannot let an admin in through an email sent earlier. Sending it again makes the sender
the new inviter.

**Joining a team can be a promotion.** A team can hold a role in a private project. So changing who is in it follows the
same rule as giving roles: nobody hands out what they do not have. This matters for custom roles that hold `team.manage`
alone.

**The database ends the access of someone who is removed.** A trigger deletes their team and project memberships. If
application code did this, every future way to remove someone would have to remember it, and a person invited back
months later could find old private projects open.

**All changes to who may do what take turns.** They run through `AccessChanges.run()`, one at a time for each
organization, with the actor's permissions read again inside the transaction. Two owners leaving at the same moment
cannot both succeed.

**A retry of "create organization" finds the same one.** The usual retry keys belong to an organization, and here there is
none yet. So the new organization's ID is computed from the person and their `Idempotency-Key`. The second attempt
arrives at the first one's organization.

**Invitations are email to strangers, so they are limited.** Five for each address in an organization, then growing
delays from one hour; 100 for each sender, then from one minute. Names in the email are cut to one line and cannot form
links, because spammers use them to carry their message.

**Closing needs fresh proof.** The owner must have entered their password or code in the last 10 minutes. The new
`@RequiresFreshProof()` does this for any route.

**Addresses never change.** They end up in bookmarks and links. If one is taken, an address made from the name gets a
random ending; one that you chose is refused.

## Configuration

No new variables. The worker now needs the same `APP_SECRET_KEYS` as the API for invitations as well as account emails. If
they differ, the job fails and names the variable. Before this milestone the email was dropped without a trace.

New nightly work: `purge-closed-organizations` at 02:50 UTC, and `apply-retention` also deletes invitations 90 days after
they ended.

## Tests

| File | Proves |
|---|---|
| [membership.test.ts](../../apps/core/test/integration/membership.test.ts) | Every rule above through the API, with real emails and simultaneous requests |
| [access.test.ts](../../apps/core/test/integration/access.test.ts) | All 18 new organization routes in the permission matrix and the isolation test |
| [organizations.test.ts](../../apps/core/test/unit/organizations.test.ts) | Addresses, safe names, search text |
| [070_membership.sql](../../db/tests/070_membership.sql) | The trigger, what is found by a link, what is due for deletion |

Eight protections were removed on purpose: the address check, the inviter check, the seat check, the team rule, the
protection of owners, fresh proof, taking turns, and clearing cached permissions. The tests noticed all eight.

## Common mistakes

| Mistake | Result |
|---|---|
| Changing members, roles or teams outside `AccessChanges` | Old permissions stay cached for a minute, and two changes can break a rule together |
| Inserting a member without an invitation or `requireRoom` | The seat limit is passed |
| Putting the token in a web address after `?` | It ends up in server logs. Use the part after `#` |
| Listing with `offset`, or without a unique last sort column | Rows are skipped or repeated. Use `readPage()` |
| Sending `content-type: application/json` on a DELETE without a body | `400 malformed_request` |
| Treating "lead" of a team as a permission | It is a label. Rights in projects come from roles |

## Known limits

- Someone without an account confirms their address twice: once to register, once by accepting. One link could do both,
  since the invitation already proves the address. That is best decided with the web pages in Milestone 11.
- Members see each other's email addresses. Hiding them from some roles would need a new permission.
- One person can own 10 open organizations. The number is a starting value in the code.
- Closing does not cancel a subscription yet; billing arrives in Milestone 9.
- An organization with files is not purged until its files are gone from storage. Milestone 7 adds that step.
- Tasks of someone removed stay assigned to them. Milestone 7 decides what happens, using the `member.removed` event.
- There is still no endpoint for reading the audit log. It has no milestone yet; Milestone 8 would suit it.

## Checklist

- [x] Create, list, switch and close organizations
- [x] Invite, preview, accept, resend and revoke, with real emails
- [x] List, suspend, restore and remove members; leave; the last owner stays
- [x] Teams, with no way around private projects
- [x] Lists have paging, filters and sorting; changes have versions or are safe to repeat
- [x] Every change has an audit entry; no address or usable link in the audit log, events or database
- [x] Every new route is in the permission matrix and the isolation test
- [x] The migration was rolled back and applied again
- [x] The whole flow works on the built image, from registration to closing
- [x] Milestone 6 approved, 2026-12-27
