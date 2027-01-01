# 5. Capacity and cost

The load is arithmetic from stated assumptions. The sizes come from the load tests of Milestone 12, whose full results are
in the [performance guide](../performance/README.md).

## 5.1 Load

| Quantity | Working | Result |
|---|---|---|
| Average requests | 2,000 concurrent users, one request every 10 seconds | 200 per second |
| Design peak | 3 times average | **600 per second** |
| Writes at peak | 10% | 60 per second |
| Live messages at peak | 60 writes, 8 people viewing each project | 480 per second. [Measured in Milestone 8](../realtime/README.md#speed) |
| WebSocket connections | 2,000 users, 1.3 tabs | 2,600 |
| Busy database connections | 600 per second at 15 ms per transaction | 9. Measured: 3.4 at 300 per second |
| Activity and audit growth | 10,000 users, 30 writes a day, 22 days, 1 KB each | 6.6 GB per month |
| Vector data | 5 million chunks, 1,024 dimensions, half precision | 10 GB before the index |

This is a moderate load. One well-indexed PostgreSQL primary should carry it. The scale comes from good
indexes and short transactions rather than from extra infrastructure.

## 5.2 Starting size

| Component | Production start | Scales on |
|---|---|---|
| web | 2 × 0.5 vCPU, 1 GB | CPU |
| api | 6 × 1 vCPU, 2 GB | CPU and p95 latency |
| realtime | 2 × 0.5 vCPU, 1 GB | Connections |
| worker | 2 × 1 vCPU, 2 GB | Age of oldest job |
| ai | 2 × 1 vCPU, 2 GB | Runs waiting |
| ClamAV | 1 × 1 vCPU, 2 GB | Files waiting for a scan |
| PgBouncer | 2 × 1 vCPU, 2 GB | CPU. One process uses one core at most |
| PostgreSQL | 4 vCPU, 16 GB, Multi-AZ | Vertical first |
| Redis | 2 small instances, each with a replica | Memory |

Milestone 12 measured what a request costs, in the mix people cause: mostly boards and tasks, one change in ten.

| Part | Processor time per request | At 600 per second | Planned |
|---|---|---|---|
| api | 6.5 ms | 3.9 cores busy | 6 × 1 vCPU, 65% busy |
| PostgreSQL | 4.1 ms | 2.5 cores busy | 4 vCPU, 62% busy |
| PgBouncer | 1.3 ms | 0.8 cores busy | One of two is enough |

The first plan had 4 API tasks, 2 vCPU for PostgreSQL and a quarter vCPU for each PgBouncer. The last one would have failed
first. **These figures come from one laptop**, on which everything shared six cores. Milestone 14 repeats the test on AWS before
anybody relies on them.

## 5.3 What breaks first, and the response

| Order | Bottleneck | Early sign | Response |
|---|---|---|---|
| 1 | Processors of the API | 503 with `Retry-After`, p95 of everything | More tasks. They hold nothing, so adding one takes a minute |
| 2 | PgBouncer, which uses one core | Its CPU above 70% | Another task behind the same address |
| 3 | Slow query on a large tenant | p95 rises for one organization | Fix the index; test data includes a 1-million-task tenant |
| 4 | Dashboards competing with edits | Database CPU during office hours | Rollup tables, then a read replica for analytics only |
| 5 | Model provider rate limits | 429 responses, runs waiting | Queue, per-tenant limits, higher account tier |
| 6 | A very busy project room | Event loop delay on realtime | Combine hints every 100 ms |
| 7 | Write throughput | WAL and disk latency | Larger instance, then partition tasks by `org_id` |
| 8 | Memory for vectors | Falling cache hit rate | Separate database for vectors |

**Read replicas are not in the starting design.** At this load they add replication lag, where users miss
their own edits, and solve no present problem. The Multi-AZ standby is for failover.

**Partitioning.** Audit and activity tables are partitioned by month from the start, because old data is
removed by dropping a partition. Tasks are not, but their primary key `(org_id, id)` leaves hash
partitioning possible without changing the key.

**Shedding load.** Above half of what a server can take on, it refuses reports, activity, the audit log and the lists of the
assistant. Viewing and editing tasks goes last. [ADR 0023](../adr/0023-overload.md)

### Benchmark plan

1. Load skewed data: 10,000 tenants, most tiny, one with 1 million tasks.
2. Use k6 with an open arrival model. A closed model slows down with the server and hides overload.
3. Run the stages: baseline, 600 per second for 15 minutes, a spike to 1,200, then climb until failure.
4. Repeat the peak while killing a task and forcing a database failover.
5. Publish the numbers with instance sizes and data volume. State the limit found, not just a pass.

Milestone 12 did all of this on one computer, with half of the peak: 300 per second for 15 minutes, a spike to 900, and a limit
at about 400. Milestone 14 repeats it with 600 and 1,200 on AWS, with the sizes above.

## 5.4 Running cost

Monthly estimate, us-east-1, on demand. **AWS unit prices are from memory and unchecked, so allow 30% either
way.** Terraform in Milestone 13 allows a proper estimate before anything is created.

| Item | Production start | Demo, always on |
|---|---|---|
| Containers | $540 | $80 |
| PostgreSQL | $525 | $30 |
| Redis | $90 | $25 |
| NAT, load balancer, CDN, WAF | $150 | $45 |
| Logs, metrics, backups, storage | $80 | $15 |
| **Infrastructure** | **about $1,385** | **about $195** |
| AI at full target usage | [about $350](03-ai-architecture.md#37-model-cost-and-retention) | Usage only |

- Production was $1,015 before the load tests. The larger database is most of the difference. Both sizes are for the design peak,
  so a new product can start smaller and grow by CPU.
- The demo runs single copies of everything in one zone and has no failover.
- Destroying the demo when idle brings it near zero. Local Docker Compose costs nothing and covers
  Milestones 2 to 12.
- With GPT-6.2 Sol, AI would cost about $6,400, more than everything else together. The credits of each plan limit it with
  either model.
