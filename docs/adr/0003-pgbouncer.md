# ADR 0003: PgBouncer instead of RDS Proxy

Status: accepted, 2026-12-27

## 1. Context

Many API and worker processes share a database whose connections are costly. Tenant context is set inside each transaction.

## 2. Problem

Which pooler shares connections effectively with row-level security and prepared statements?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Application pools only | Enough at launch, but connections spike during deployments and scaling |
| RDS Proxy | Managed with fast failover, but pins connections under our access pattern |
| **PgBouncer, transaction mode** | Shares connections properly; we run it ourselves |

## 4. Selected solution

PgBouncer in transaction mode with `max_prepared_statements` enabled, run as two small tasks in AWS and included in Docker Compose and CI.

## 5. Reasons for selection

[AWS documents](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy-pinning.html) that `set_config(name, value, true)` pins an RDS Proxy connection. That is the standard way to pass a tenant ID as a parameter. The exempt form, `SET LOCAL`, does not accept parameters, so it would mean building SQL text from an ID. Pinned connections are not shared, which defeats the proxy.

## 6. Advantages

- 50 clients ran on 2 connections in the spike
- The same pooler everywhere, so pooling mistakes appear in development
- Cheap, with no lock-in

## 7. Disadvantages

- Another component to patch and monitor
- Slower failover handling than RDS Proxy. With its default settings, PgBouncer would even wait for a quarter of an hour for a database whose computer has disappeared. Ours gives it up after 10 seconds without a sign of life ([measured in Milestone 12](../performance/README.md#when-a-part-fails))
- Session features are unavailable: `LISTEN`, session advisory locks, plain `SET`

## 8. Scalability implications

Allows thousands of client connections over a few dozen server connections. PgBouncer uses one CPU core per process, so more tasks are added if needed.

## 9. Security implications

Setting the tenant at session level would leak between tenants. The data layer offers only a transaction-scoped method, and CI runs the leak test through PgBouncer. Connections use TLS and SCRAM authentication.

## 10. Future migration strategy

The pooler is a connection string. If RDS Proxy stops pinning on this call, switching is a configuration change checked by the same test.
