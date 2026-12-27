# ADR 0015: Retry keys saved in the same transaction as the change

Status: accepted, 2026-12-27

## 1. Context

Mobile networks and load balancers drop connections. A client that got no answer to a POST must be able to try again without creating a second project or a second invitation.

## 2. Problem

How do we recognise a repeated request, even if the server died at the worst moment?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Key in Redis | Fast, but keys can be evicted, and Redis cannot commit together with PostgreSQL |
| Key in PostgreSQL, answer saved after the change | Common, but a crash between the two lets the retry repeat the change |
| **Key in PostgreSQL, marked as applied inside the change's own transaction** | No gap. Costs one small update for each request that sends a key |
| IDs chosen by the client | Elegant for creating rows, but does not cover actions such as sending an invitation |

## 4. Selected solution

An interceptor reserves the key before the handler runs. `CoreDb` marks it as applied in the transaction that makes the change. The interceptor then saves the answer. A retry gets the saved answer, or an honest error if the change went through and its answer was lost.

## 5. Reasons for selection

The database commits the change and the mark together, so no crash can separate them. Handlers need no code for this, so nobody can forget it.

## 6. Advantages

- A change is never repeated, whenever the process dies
- Works on every POST under an organization
- Saved answers are protected by row-level security

## 7. Disadvantages

- In one rare case the client is told to reload instead of getting its answer
- `CoreDb` knows about retry keys, a hidden link between two parts of the platform
- A handler that changes data in two transactions is marked as applied after the first

## 8. Scalability implications

Two or three short extra transactions for each keyed request. Rows are deleted after 24 hours.

## 9. Security implications

A key works only for the same person, organization and request. The access check runs first, so a saved answer is never shown to someone who has lost access.

## 10. Future migration strategy

The header follows common practice, so clients would not notice a different store behind it.
