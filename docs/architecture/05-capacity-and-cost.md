# 5. Capacity and cost

Everything here is arithmetic from stated assumptions. Milestone 12 replaces it with measurements.

## 5.1 Load

| Quantity | Working | Result |
|---|---|---|
| Average requests | 2,000 concurrent users, one request every 10 seconds | 200 per second |
| Design peak | 3 times average | **600 per second** |
| Writes at peak | 10% | 60 per second |
| Live messages at peak | 60 writes, 8 people viewing each project | 480 per second. [Measured in Milestone 8](../realtime/README.md#speed) |
| WebSocket connections | 2,000 users, 1.3 tabs | 2,600 |
| Busy database connections | 600 per second at 15 ms per transaction | 9 (30 if transactions take 50 ms) |
| Activity and audit growth | 10,000 users, 30 writes a day, 22 days, 1 KB each | 6.6 GB per month |
| Vector data | 5 million chunks, 1,024 dimensions, half precision | 10 GB before the index |

This is a moderate load. One well-indexed PostgreSQL primary should carry it. The scale comes from good
indexes and short transactions rather than from extra infrastructure.

## 5.2 Starting size

| Component | Production start | Scales on |
|---|---|---|
| web | 2 × 0.5 vCPU, 1 GB | CPU |
| api | 4 × 1 vCPU, 2 GB | CPU and p95 latency |
| realtime | 2 × 0.5 vCPU, 1 GB | Connections |
| worker | 2 × 1 vCPU, 2 GB | Age of oldest job |
| ai | 2 × 1 vCPU, 2 GB | Runs waiting |
| ClamAV | 1 × 1 vCPU, 2 GB | Files waiting for a scan |
| PgBouncer | 2 × 0.25 vCPU, 0.5 GB | Client connections |
| PostgreSQL | 2 vCPU, 8 GB, Multi-AZ | Vertical first |
| Redis | 2 small instances, each with a replica | Memory |

Four API tasks assume 150 requests per second each. Milestone 7 measured the first real endpoints on one core of
a laptop, with 100,000 tasks in the organization: about 210 single tasks, 290 lists or 90 full boards per second.
The assumption holds for ordinary requests, while a board costs two to three times as much. A Fargate vCPU is
probably slower than that core, so the load test in Milestone 12 has the last word.

## 5.3 What breaks first, and the response

| Order | Bottleneck | Early sign | Response |
|---|---|---|---|
| 1 | Slow query on a large tenant | p95 rises for one organization | Fix the index; test data includes a 1-million-task tenant |
| 2 | Dashboards competing with edits | Database CPU during office hours | Rollup tables, then a read replica for analytics only |
| 3 | Model provider rate limits | 429 responses, runs waiting | Queue, per-tenant limits, higher account tier |
| 4 | A very busy project room | Event loop delay on realtime | Combine hints every 100 ms |
| 5 | Write throughput | WAL and disk latency | Larger instance, then partition tasks by `org_id` |
| 6 | Vector index memory | Falling cache hit rate | Separate database for vectors |

**Read replicas are not in the starting design.** At this load they add replication lag, where users miss
their own edits, and solve no present problem. The Multi-AZ standby is for failover.

**Partitioning.** Audit and activity tables are partitioned by month from the start, because old data is
removed by dropping a partition. Tasks are not, but their primary key `(org_id, id)` leaves hash
partitioning possible without changing the key.

**Shedding load.** Under pressure, features stop in this order: AI, exports, analytics, presence and live
hints. Viewing and editing tasks goes last.

### Benchmark plan

1. Load skewed data: 10,000 tenants, most tiny, one with 1 million tasks.
2. Use k6 with an open arrival model. A closed model slows down with the server and hides overload.
3. Run the stages: baseline, 600 per second for 15 minutes, a spike to 1,200, then climb until failure.
4. Repeat the peak while killing a task and forcing a database failover.
5. Publish the numbers with instance sizes and data volume. State the limit found, not just a pass.

## 5.4 Running cost

Monthly estimate, us-east-1, on demand. **AWS unit prices are from memory and unchecked, so allow 30% either
way.** Terraform in Milestone 13 allows a proper estimate before anything is created.

| Item | Production start | Demo, always on |
|---|---|---|
| Containers | $415 | $80 |
| PostgreSQL | $280 | $30 |
| Redis | $90 | $25 |
| NAT, load balancer, CDN, WAF | $150 | $45 |
| Logs, metrics, backups, storage | $80 | $15 |
| **Infrastructure** | **about $1,015** | **about $195** |
| AI at full target usage | about $12,800 | Usage only |

- The demo runs single copies of everything in one zone and has no failover.
- Destroying the demo when idle brings it near zero. Local Docker Compose costs nothing and covers
  Milestones 2 to 12.
- AI dominates at scale, so plan limits matter more than server tuning.
