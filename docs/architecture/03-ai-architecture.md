# 3. AI architecture

Built in Milestone 10. The [guide](../ai/README.md) describes the result, and this document the reasons.

## 3.1 The rule everything follows

The model is an untrusted planner. It can ask for actions but holds no authority. Every tool call is
authorized by the core API as the user who started the run, limited to one organization, exactly as if
that user had clicked a button. Prompts are never relied on for security.

## 3.2 Components

```mermaid
flowchart LR
  user([User]) --> api[Core API]
  api -->|create run| svc[AI service]
  wk[worker] -->|decisions, texts to index| svc
  svc --> runs[(ai schema:<br/>runs, steps, usage, chunks)]
  aw[Agent worker] -->|claim, heartbeat| runs
  aw --> model[OpenAI]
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
| Meeting summary, progress report | One model call with a defined output schema. SQL computes the figures of the report |
| Search answer | The model chooses what to search for, usually once, then answers with sources |
| Prioritization, delay analysis, next steps | SQL computes the facts; one call explains and ranks them |
| Task generation, project planning, multi-step requests | Agent loop with tools |

Delay analysis shows why. Overdue tasks, blocked chains and velocity are arithmetic, so SQL calculates
them. The model explains figures and does not produce them.

## 3.4 Agent run lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: worker claims with lease
  running --> awaiting_approval: change proposed
  awaiting_approval --> queued: accepted in a conversation, credits left
  awaiting_approval --> succeeded: accepted elsewhere, or rejected
  awaiting_approval --> cancelled: nobody decided for 7 days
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

The conversation is stored exactly as sent and received, and only ever appended to. The API ties the
model's thoughts to the conversation that produced them and leaves out those whose history has changed. So
tidying a stored transcript would cost money and quality. A new version of our own instructions has this
effect once for each conversation that goes on.

## 3.5 Tools and approval

| Risk | Examples | Behaviour |
|---|---|---|
| Read | `search_tasks`, `get_project`, `search_knowledge` | Runs immediately with the user's permissions |
| Propose | `propose_tasks`, `propose_updates`, `propose_plan` | Saves a proposal. Nothing changes until a person accepts |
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
| Budgets | Credits are reserved before a run and settled afterwards. While a proposal waits, only what was used stays reserved. Limits per organization and per user |
| Invalid output | Output schemas, then our own checks: referenced IDs exist and are visible, dates are valid, dependencies have no cycle. One repair attempt, then fail |
| Refusals and cut-off answers | Check how an answer ended before using any of it, and never run tool calls from an incomplete one. A request that a safety filter stopped is not sent again |
| Prompt injection | Comments, files and transcripts are treated as data. The agent has no web or email tools, so injected text has nowhere to send information, and changes need approval |
| Leaks through rendering | Output is sanitized Markdown with no remote images or raw HTML. Links that the model writes cannot be clicked |
| Timeouts and retries | The SDK handles transient errors. Repeated failure returns the run to the queue, then opens a circuit breaker |
| Tracing | Per step: model, prompt version, tokens, cost, latency, tool, result. Prompt text is stored under the tenant's retention setting |

**Retrieval.** Comments, descriptions and text extracted from files are split into chunks and embedded in
the background. Each chunk records its project. A query combines vector and text search, filters by the
projects the user can see *before* ranking, and rechecks access to every cited source through the core API.
Filtering afterwards would leak through the answer. Losing access takes effect immediately because access
is evaluated at query time and never stored in the index.

**Memory.** Conversation history, plus short organization preferences that administrators can see and edit,
such as "sprints last two weeks". No hidden learned memory, since nobody could audit or erase it.

**Evaluation.** 18 fixed questions about a made-up organization cover schema validity, factual support, correct
tool choice, resistance to injection, and attempts to reach another tenant. Security cases must all pass. Quality
cases must not fall below the last release. They ask the real model, so they need a key and cost money.

## 3.7 Model, cost and retention

OpenAI's GPT-6 Luna, at medium effort for conversations and plans and at low effort for search answers and
reports, and `text-embedding-3-large` for the vectors. [ADR 0021](../adr/0021-openai.md) has the reasons.

The estimate assumes 20% of daily users make 3 AI requests on each of 22 working days, which is 132,000
requests a month. Prices per million tokens for input, output and cached input: $0.10, $0.50 and $0.01 for
GPT-6 Luna; $2, $10 and $0.10 for GPT-6.2 Sol.

| Request | Share | Assumed shape | GPT-6 Luna | GPT-6.2 Sol |
|---|---|---|---|---|
| Search answer | 60% | 2 calls | $0.002 | $0.03 |
| Summary or report | 25% | 1 call, 12,000-token source | $0.003 | $0.05 |
| Plan or task generation | 15% | 6 calls, growing context | $0.008 | $0.14 |
| **Average** | | | **$0.003** | **$0.05** |
| **Per month** | | | **about $350** | **about $6,400** |

That is about $0.20 or $3.20 per AI user per month. With GPT-6.2 Sol, it is more than all the servers at
launch. Without caching, both would cost almost twice as much. The token counts are my assumptions, and
reasoning tokens are billed as output, so real costs could be double. A first trial of GPT-6.2 Sol with the
short texts of an example organization cost about 1 cent for each kind of request. Three consequences:

1. AI credits are part of every plan from the first release, with a small allowance on Free.
2. Prompts are ordered for caching: fixed instructions and tools first, changing content last.
3. The real cost of a request is still to be measured, with real projects, before plan prices are set.

**The quality of GPT-6 Luna has not been measured.** The evaluation set has to show whether it is good enough
for plans and search answers. If not, GPT-6.1 Terra costs half as much as GPT-6.2 Sol. The model is one
setting for all features.

**Retention.** OpenAI does not train on data from the API, and keeps requests for up to 30 days to look for
misuse. If an enterprise contract demands zero retention, OpenAI has to approve it for the account first.
The privacy notice must list OpenAI as a processor. Organizations can turn AI off, which also stops
indexing.
