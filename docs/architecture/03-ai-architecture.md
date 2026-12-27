# 3. AI architecture

## 3.1 The rule everything follows

The model is an untrusted planner. It can ask for actions but holds no authority. Every tool call is
authorized by the core API as the user who started the run, limited to one organization, exactly as if
that user had clicked a button. Prompts are never relied on for security.

## 3.2 Components

```mermaid
flowchart LR
  user([User]) --> api[Core API]
  api -->|event| wk[worker]
  wk -->|create run| svc[AI service]
  svc --> runs[(ai schema:<br/>runs, steps, usage, chunks)]
  aw[Agent worker] -->|claim, heartbeat| runs
  aw --> model[Claude]
  aw -->|delegated token| tools[Core API tool endpoints]
  tools --> authz{Same permission<br/>checks as REST}
  authz --> core[(Core tables)]
  aw -->|retrieval| runs
```

The AI service's database role can reach only the `ai` schema, also under row-level security. It has no
credentials for core tables. Projects, tasks and comments are reached only through tool endpoints.

## 3.3 Not everything is an agent

The simplest form that works is cheaper, faster and easier to test.

| Feature | Form |
|---|---|
| Meeting summary, progress report | One model call with a defined output schema |
| Search answer | Retrieve, then one call that cites sources |
| Prioritization, delay analysis | SQL computes the facts; one call explains and ranks them |
| Task generation, project planning, multi-step requests | Agent loop with tools |

Delay analysis shows why. Overdue tasks, blocked chains and velocity are arithmetic, so SQL calculates
them. The model explains figures and does not produce them.

## 3.4 Agent run lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: worker claims with lease
  running --> awaiting_approval: change proposed
  awaiting_approval --> queued: approved or edited
  awaiting_approval --> cancelled: rejected or expired after 7 days
  running --> queued: worker lost, lease expired
  running --> succeeded
  running --> failed: limits, refusal or repeated errors
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
```

A run is a row in PostgreSQL. Workers claim runs with `FOR UPDATE SKIP LOCKED`, renew a lease while
working, and save every step before the next. A run can wait days for approval or survive a deployment
without holding a process open.

The conversation is stored exactly as sent and received, and only ever appended to. Current Claude models
tie their reasoning blocks to the conversation that produced them and reject edited history, so tidying a
stored transcript would break resuming it.

## 3.5 Tools and approval

| Risk | Examples | Behaviour |
|---|---|---|
| Read | `search_tasks`, `get_project`, `search_knowledge` | Runs immediately with the user's permissions |
| Propose | `propose_tasks`, `propose_priorities`, `propose_plan` | Saves a proposal. Nothing changes until a person accepts |
| Never offered | Delete, invite, change roles, billing, export | No such tool exists |

A proposal is a list of typed changes that the user can edit, accept in part, or reject. On acceptance the
**core API** applies it as the approving user, rechecking permissions, plan limits and row versions,
because days may have passed. The proposal ID is the idempotency key, so a double click applies it once.

**Delegated token.** The core issues a five-minute token for a run: user, organization, run ID, allowed
tools. Renewing it rechecks that the user is still an active member, so removing someone stops their runs
within five minutes. Tool endpoints reject normal user tokens and the REST API rejects delegated ones.

## 3.6 Guardrails

| Concern | Control |
|---|---|
| Runaway loops | Limits per run on steps, tokens, money and wall-clock time |
| Budgets | Credits are reserved before a run and settled afterwards. Limits per organization and per user |
| Invalid output | Output schemas, then our own checks: referenced IDs exist and are visible, dates are valid, dependencies have no cycle. One repair attempt, then fail |
| Refusals and cut-off answers | Check the stop reason before using any content, and never run tool calls from an incomplete response |
| Prompt injection | Comments, files and transcripts are treated as data. The agent has no web or email tools, so injected text has nowhere to send information, and changes need approval |
| Leaks through rendering | Output is sanitized Markdown with no remote images or raw HTML |
| Timeouts and retries | The SDK handles transient errors. Repeated failure returns the run to the queue, then opens a circuit breaker |
| Tracing | Per step: model, prompt version, tokens, cost, latency, tool, result. Prompt text is stored under the tenant's retention setting |

**Retrieval.** Comments, descriptions and text extracted from files are split into chunks and embedded in
the background. Each chunk records its project. A query combines vector and text search, filters by the
projects the user can see *before* ranking, and rechecks access to every cited source through the core API.
Filtering afterwards would leak through the answer. Losing access takes effect immediately because access
is evaluated at query time and never stored in the index.

**Memory.** Conversation history, plus short organization preferences that administrators can see and edit,
such as "sprints last two weeks". No hidden learned memory, since nobody could audit or erase it.

**Evaluation.** Each feature gets a fixed test set before release: schema validity, factual support,
correct tool choice, resistance to injection, and attempts to reach another tenant. Security cases must all
pass. Quality cases must not fall below the last release.

## 3.7 Model, cost and retention

Default: Claude Opus 5.6 at medium effort, through Claude Platform on AWS. That gives IAM roles instead of
API keys, AWS billing, and features Amazon Bedrock lacks, including half-price batches for nightly reports.

Prices per million tokens: $4 input, $20 output, $0.20 cached input. The estimate assumes 20% of daily
users make 3 AI requests on each of 22 working days, which is 132,000 requests a month.

| Request | Share | Assumed shape | With caching | Without |
|---|---|---|---|---|
| Search answer | 60% | 2 calls | $0.05 | $0.10 |
| Summary or report | 25% | 1 call, 12,000-token source | $0.09 | $0.10 |
| Plan or task generation | 15% | 6 calls, growing context | $0.28 | $0.62 |
| **Average** | | | **$0.10** | **$0.18** |
| **Per month** | | | **about $12,800** | **about $24,000** |

That is about **$6.40 per AI user per month**, more than all the servers at launch. The token counts are my
assumptions, and reasoning tokens are billed as output, so real costs could be double. Three consequences:

1. AI credits are part of every plan from the first release, with a small allowance on Free.
2. Prompts are ordered for caching: fixed instructions and tools first, changing content last.
3. Milestone 10 measures real cost per request before plan prices are set.

A smaller model is the largest further saving: Claude Sonnet 5.6 is half the price per token and Haiku 5.5
is far below that. Whether quality holds for search answers and summaries is a question for the evaluation
set, and the trade is yours to make. The model is a setting per feature.

**Retention.** Opus 5.6 requires 30-day data retention by Anthropic. If an enterprise contract demands zero
retention, that customer needs another model such as Opus 5.5 and separate eligibility steps. The privacy
notice must list Anthropic and the embedding provider as processors. Organizations can turn AI off, which
also stops indexing.
