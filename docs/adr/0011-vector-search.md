# ADR 0011: pgvector with Voyage embeddings

Status: accepted, 2026-12-27

## 1. Context

Search answers and planning need relevant comments, descriptions and files. About 5 million chunks are expected, split among thousands of tenants.

## 2. Problem

Where should vectors be stored so results are relevant, isolated by tenant and filtered by project access?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| **pgvector in PostgreSQL** | Same isolation, transactions and backups; large indexes need memory |
| Pinecone, Qdrant or Weaviate | Faster at very large scale, with a second isolation model and data copy |
| OpenSearch | Strong combined search, expensive and heavier to run |

## 4. Selected solution

pgvector in the `ai` schema under row-level security, combined with PostgreSQL text search. Embeddings come from Voyage at 1,024 dimensions, stored at half precision.

## 5. Reasons for selection

Access rules are the hard part of retrieval, and they already live in PostgreSQL. Most tenants have few chunks, where an exact search within the tenant is fast and has perfect recall.

## 6. Advantages

- Deleting a task and its chunks is straightforward
- Tenant and project filters are ordinary SQL
- No extra system

## 7. Disadvantages

- Approximate indexes lose results under selective filters. Small tenants use exact search, and large ones use iterative index scans
- Index memory competes with normal queries
- Voyage is a further company that processes customer text

## 8. Scalability implications

5 million chunks need about 10 GB before the index. Beyond that, move the `ai` schema to its own database. Recall by tenant size is measured in Milestone 10.

## 9. Security implications

Chunks have the same policies as their source. Access is checked at query time, so revocation is immediate. Vectors can reveal their source text and are protected and erased like it.

## 10. Future migration strategy

Each chunk records its embedding model, so two models can coexist during a change. Retrieval sits behind an interface. Re-embedding 5 million chunks is roughly 2 billion tokens, about $120 at listed third-party rates.
