# ADR 0016: Plan limits in PostgreSQL, request quotas in Redis

Status: accepted, 2026-12-27

## 1. Context

Plans limit seats, projects, storage, requests, AI credits and audit history. Thousands of organizations share the same servers.

## 2. Problem

How do we enforce limits exactly where money is involved, and cheaply where they only protect capacity?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Everything in Redis | Fast, but counts can be lost and cannot commit with the data they describe |
| Everything in PostgreSQL | Exact, but writing a counter on every request is expensive |
| Quotas at the edge, in the WAF or a gateway | Useful against floods, but the edge does not know the organization or its plan |
| **Limits in PostgreSQL, quotas in Redis** | Each where its need for accuracy fits |

## 4. Selected solution

`requireRoom` counts rows behind a transaction-level lock for that limit and organization. Requests are counted in Redis with a sliding window, once for the person and once for the organization. One SQL function defines which limits apply.

## 5. Reasons for selection

A seat too many is a billing error, so it must be impossible. A few requests too many harm nobody.

## 6. Advantages

- Simultaneous requests cannot exceed a plan limit
- Limits come from live data, so a counter cannot drift
- A cache outage does not stop the product

## 7. Disadvantages

- Adding projects in one organization happens one at a time
- Without Redis there are no request quotas
- A plan change reaches the request quota up to a minute later

## 8. Scalability implications

Counting costs grow with the seats or projects of one organization, thousands at most. Storage is the sum of an organization's files, read from an index (changed in Milestone 7, because a counter would drift with every failed upload). AI credits change too often to count and use a counter row.

## 9. Security implications

The application role cannot change limits or overrides. Quotas are checked after membership, so outsiders cannot use up an organization's share.

## 10. Future migration strategy

If counting becomes slow, a counter row can replace it behind the same function. Heavy API customers can get an override without a new plan.
