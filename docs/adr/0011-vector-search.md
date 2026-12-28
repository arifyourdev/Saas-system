# ADR 0011: pgvector with Voyage embeddings

Status: accepted, 2026-12-27. The vectors come from OpenAI since [ADR 0021](0021-openai.md)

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

- Search compares every chunk of the organization, so its time grows with the size of the organization
- Index memory competes with normal queries
- Voyage is a further company that processes customer text

## 8. Scalability implications

5 million chunks need about 10 GB before the index. Beyond that, move the `ai` schema to its own database.

Milestone 10 measured the choice between exact search and an approximate index (HNSW, `ef_search` 40 to 200) for one
organization with 50,000 chunks:

| Search | Time per question | Share of the true 40 nearest found |
|---|---|---|
| Exact | 187 ms | 100% |
| Exact, vectors stored inside the row | 138 ms | 100% |
| Approximate index | 4 ms | 71% to 87% |

The whole search, with words and meaning together, took 9 ms at 1,000 chunks, 60 ms at 10,000 and 253 ms at 50,000.
An answer takes seconds in any case, so exact search stays, for organizations of every size. The vectors were made up
and form clusters. Real text may give an index better recall, so measure again with real data before adding one.
`apps/ai/tests/measure_search.py` repeats the measurement.

Look at this again when an organization passes about 100,000 chunks, or when searches slow down other queries.

## 9. Security implications

Chunks have the same policies as their source. Access is checked at query time, so revocation is immediate. Vectors can reveal their source text and are protected and erased like it.

## 10. Future migration strategy

Each chunk records its embedding model, so two models can coexist during a change. Retrieval sits behind an interface. Re-embedding 5 million chunks is roughly 2 billion tokens, about $120 at listed third-party rates.
