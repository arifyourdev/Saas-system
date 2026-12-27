# ADR 0002: Shared schema with row-level security

Status: accepted, 2026-12-27

## 1. Context

A Free plan means thousands of small organizations and a few very large ones. A leak between tenants would be the most damaging failure this product could have.

## 2. Problem

Which tenancy model gives dependable isolation at a cost that suits free tenants?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| **Shared schema, `org_id` on every row** | Cheapest and simplest to run; isolation needs layered enforcement |
| Schema per tenant | Better separation, but migrations run thousands of times and the catalog grows very large |
| Database per tenant | Strongest isolation, but far too expensive for free tenants |
| Shared schema with filters in application code only | One forgotten filter is a breach. Rejected |

## 4. Selected solution

Shared schema. Every tenant table has `org_id`, a primary key that begins with `org_id`, composite foreign keys, and a forced row-level security policy. The policy reads `app.org_id`, set for each transaction.

## 5. Reasons for selection

It is the only model whose cost is close to zero for an idle tenant, and database policies remove the main weakness. [Spike 001](../architecture/spikes/001-rls-pooling/README.md) showed no leak in 18,690 pooled transactions.

## 6. Advantages

- One migration and one pool for everyone
- A forgotten filter returns nothing instead of another tenant's data
- Cross-tenant operations remain possible through dedicated roles

## 7. Disadvantages

- Every query needs a transaction, adding a little latency
- Full-text search needs a reviewed function, because policies prevent use of the text index
- Restoring a single tenant needs export and import tooling
- Tenants compete for the same resources

## 8. Scalability implications

Indexes begin with `org_id`, so cost follows the size of one tenant and not the whole table. Tasks can later be hash-partitioned by `org_id`.

## 9. Security implications

The application role neither owns tables nor bypasses policies. Composite foreign keys are required because PostgreSQL checks references without applying policies. Roles that work across tenants are few, named and limited to specific tables.

## 10. Future migration strategy

A large or regulated customer can move to a dedicated database: copy rows by `org_id`, then route that organization to a new connection. A tenant directory that maps organization to database is included from the start, with one entry.
