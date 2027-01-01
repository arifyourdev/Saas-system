# 1. Requirements

## 1.1 Product in one paragraph

A multi-tenant project and team management product. Organizations sign up, invite members, and
organize work into projects, milestones, tasks and subtasks on lists and Kanban boards. Changes
appear live to colleagues. Organizations pay for Free, Pro or Enterprise plans. An AI assistant plans
work, summarizes meetings and answers questions about the organization's own data, always within the
permissions of the person asking.

## 1.2 Scope of version 1

| Area | In version 1 | Deferred, and why |
|---|---|---|
| Identity | Email and password, Google and GitHub OAuth, TOTP MFA with recovery codes, sessions, devices, password reset, lockout | SAML and SCIM: enterprise sales features. The identity table is designed to accept them |
| Organizations | Registration, switching, settings, teams, invitations, membership | Organization merge, sub-organizations |
| Access | Seven built-in roles, custom roles, project-level roles | Per-field permissions, deny rules |
| Projects and tasks | Projects, milestones, tasks, one level of subtasks, dependencies, priorities, labels, comments, attachments, history, Kanban, filters, search | Gantt editing, time tracking, custom fields, automations |
| Real-time | Live task updates, presence, notifications, activity feed | Simultaneous rich-text editing. It needs CRDTs and is a project of its own |
| Billing | Three plans, trials, upgrades, cancellation, limits, invoices, payment history, webhooks | Metered overage billing, multiple currencies |
| Analytics | Organization, team and project dashboards, saved reports, CSV export | Warehouse, free-form BI |
| Audit | Audit log, login history, permission changes, rule-based suspicious activity alerts | Machine-learned anomaly detection, SIEM export |
| AI | Task generation, planning, prioritization, delay analysis, progress reports, summaries of pasted or uploaded transcripts, search, recommendations | Recording or transcribing meetings, autonomous writes without approval |

## 1.3 Conflicts and gaps found in the brief

Each has a proposed resolution. Approving Milestone 1 accepts these.

| # | Issue | Resolution |
|---|---|---|
| C1 | The brief asks for a modular monolith and also an API gateway | No separate gateway product. CloudFront, WAF and the load balancer handle edge concerns. Authentication, tenancy and rate limits run in the API because they need application data ([ADR 0012](../adr/0012-aws-runtime-and-edge.md)) |
| C2 | MongoDB "where justified" | Nothing in version 1 justifies it ([ADR 0004](../adr/0004-postgres-only-defer-mongodb.md)). **Your decision, see 1.6** |
| C3 | Redis Pub/Sub is listed for distributed events | Pub/Sub drops messages when a subscriber is away. It carries live UI updates only. Durable events use an outbox and queues ([ADR 0006](../adr/0006-outbox-bullmq.md)) |
| C4 | Nginx is required, yet AWS load balancers do the same job | Nginx fronts Docker Compose environments, including TLS. Production uses CloudFront and an ALB |
| C5 | "Subtasks" is listed as its own table | A subtask is a task with a `parent_id`. A second table would duplicate comments, labels, history and assignment |
| C6 | Soft delete conflicts with the right to erasure | Soft delete for recovery, then a scheduled purge after 30 days. Personal data in audit rows is replaced by a pseudonym |
| C7 | Super Admin sits beside tenant roles, but tenants must be isolated | Super Admin is a platform role, not a tenant role. It cannot read tenant content without a time-limited, audited access grant |
| C8 | "User activity" and "team productivity" can become surveillance | Team aggregates by default. Individual figures are visible to that person and to holders of a specific permission. Organizations can switch them off |
| C9 | Testing and CI are Milestones 12 and 13 | Tests ship with every milestone and CI starts in Milestone 3. Milestones 12 and 13 cover load testing, hardening and deployment ([delivery plan](06-delivery-plan.md)) |
| C10 | "Usage-based limits" has no units | Limits on seats, projects, storage, API requests per minute and AI credits. Seats, projects, storage and AI are blocked at the limit; storage and AI also warn at 80% |

## 1.4 Assumptions

| # | Assumption | If wrong |
|---|---|---|
| A1 | One AWS region at launch | Data residency needs a second full deployment, with tenants assigned to a region |
| A2 | A typical organization has 5 to 50 members; the largest has about 2,000 members and 1 million tasks | Larger tenants may need their own database, which the tenancy design allows |
| A3 | A user can belong to several organizations with one login | None; the opposite is easier |
| A4 | English interface, all times stored in UTC, displayed in the user's zone | Search dictionaries and copy need work per language |
| A5 | GDPR-style duties apply: export, erasure, processor list | Little is saved by dropping this |
| A6 | No payment card data touches our servers | Handling cards ourselves would bring full PCI DSS scope |
| A7 | One small team builds and runs it | A larger team could justify earlier service extraction |
| A8 | Attachments up to 100 MB each | Video would need multipart upload and transcoding |

## 1.5 Quality targets

These are design targets. The [performance guide](../performance/README.md) says which of them were measured, where, and which are still open.

| Quality | Target | Measured by |
|---|---|---|
| Scale | 100,000 registered, 10,000 daily active, 2,000 concurrent users | k6, open arrival model |
| Peak load | 600 requests per second sustained for 15 minutes | k6 |
| API latency at peak | p95 under 200 ms for reads and 300 ms for writes, measured at the load balancer | Prometheus histograms |
| Live update delay | p95 under 1 second from commit to other clients | Synthetic client pair |
| Availability | 99.9% per month, about 43 minutes of downtime | Error-budget alerts |
| Data loss after a disaster (RPO) | 5 minutes or less | Restore drill |
| Time to recover (RTO) | 1 hour or less | Restore drill |
| Tenant isolation | Zero cross-tenant reads or writes | An isolation test for every endpoint, required in CI |
| AI answer start | p95 under 5 seconds to first visible progress | Tracing |

## 1.6 Decisions, settled 2026-12-27

The defaults below were accepted. Each has cost or product consequences, so revisit them if
circumstances change.

| # | Question | Default | Why it matters |
|---|---|---|---|
| D1 | Leave MongoDB out of version 1? | Yes | Including it adds a second database to secure, back up and isolate by tenant, for no functional gain |
| D2 | Is this a commercial launch or a portfolio system? | Production design, with a small environment you start when needed | An always-on production footprint costs far more than a demo one ([cost](05-capacity-and-cost.md#54-running-cost)) |
| D3 | Can your company open a Stripe account in its country? | Yes, Stripe | If not, a merchant of record such as Paddle replaces it. Milestone 2 includes payment tables, so tell me early |
| D4 | Which AI model, given its price and 30-day data retention? | Claude Opus 5.6. Changed to OpenAI in Milestone 10, now GPT-6 Luna ([ADR 0021](../adr/0021-openai.md)) | It is the main variable cost, and retention may matter to enterprise customers ([AI, 3.7](03-ai-architecture.md#37-model-cost-and-retention)) |
