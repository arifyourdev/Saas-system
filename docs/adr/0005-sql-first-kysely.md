# ADR 0005: SQL-first migrations with Kysely

Status: accepted, 2026-12-27

## 1. Context

The design depends on row-level security policies, composite foreign keys, partitioning, generated columns and vector indexes. Every query must run in a tenant transaction.

## 2. Problem

Which data access approach supports these features without hiding them, and keeps queries type-safe?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Prisma 7 | Excellent tooling, but policies and partitions need hand-edited SQL alongside its schema |
| Drizzle | Supports policies in its schema; version 1.0 was still a release candidate on 2026-12-27 |
| TypeORM or MikroORM | Entity tracking adds hidden behaviour that suits this design poorly |
| **Plain SQL migrations with Kysely** | Full PostgreSQL features and typed queries; more SQL to write |

## 4. Selected solution

Handwritten SQL migrations are the source of truth. Table types are generated from the migrated database, and Kysely builds the queries.

## 5. Reasons for selection

The most security-critical code is SQL, so it should be reviewed as SQL. Kysely translates directly to the query that runs, which makes query plans easy to reason about.

## 6. Advantages

- Any PostgreSQL feature is available
- What is reviewed is what runs
- Schema changes that break queries fail at compile time

## 7. Disadvantages

- More typing for simple create and update operations
- No automatic relation loading
- Kysely is below version 1.0, so upgrades need care

## 8. Scalability implications

Predictable queries make tuning easier, and N+1 patterns are visible in the code.

## 9. Security implications

The unrestricted database handle is private to the data layer. Modules receive one only inside a tenant transaction, and an import rule enforces it. Raw SQL fragments need review.

## 10. Future migration strategy

Migrations are plain SQL and outlive any library. Queries live in repositories, so replacing Kysely touches one layer. Drizzle 1.0 can be reconsidered once stable.
