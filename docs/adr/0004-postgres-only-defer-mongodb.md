# ADR 0004: PostgreSQL for all durable data, MongoDB deferred

Status: accepted, 2026-12-27

## 1. Context

The brief names PostgreSQL as primary and MongoDB "where document-oriented storage is justified". Candidates are AI conversations, activity history, custom report definitions and notification content.

## 2. Problem

Does any version 1 data need a document database enough to justify a second one?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| **PostgreSQL only, `jsonb` for flexible parts** | One system to secure, back up and query |
| PostgreSQL and MongoDB for AI transcripts and activity | Flexible documents, but no shared transaction and a second isolation design |
| MongoDB as primary | A poor fit for relational data with strong constraints |

## 4. Selected solution

PostgreSQL 18 on RDS Multi-AZ holds everything, using `jsonb` for transcripts, event payloads and report definitions. MongoDB is not deployed.

## 5. Reasons for selection

Every candidate is read by known keys and belongs to a tenant. Activity must commit together with the change it describes. MongoDB has no equivalent of the row-level security used here, so isolation would rest on application code for some of the most sensitive data.

## 6. Advantages

- One backup, one restore point, one isolation model
- Joins and transactions across all data
- Lower cost and less to learn

## 7. Disadvantages

- Large transcripts add to database size and WAL volume
- The project does not showcase MongoDB, if that matters to you (decision D1)

## 8. Scalability implications

Append-only tables are partitioned by month. At 6.6 GB a month, activity is well within range.

## 9. Security implications

One set of credentials, policies and audit controls.

## 10. Future migration strategy

Transcripts and activity sit behind repository interfaces. Reconsider when append-only data exceeds about 1 TB, slows core queries despite partitioning, or needs querying by arbitrary nested fields. Moving old transcripts to S3 would probably come first.
