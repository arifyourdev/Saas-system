# ADR 0010: Separate AI service that owns its agent loop

Status: accepted, 2026-12-27. The model comes from OpenAI since [ADR 0021](0021-openai.md)

## 1. Context

The brief requires an independent Python and FastAPI service with tool permissions, human approval, usage tracking and tenant isolation. Runs take seconds to minutes and may wait days for approval.

## 2. Problem

Who runs the agent loop, where is its state kept, and how is it kept within the user's permissions?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| **Own loop on the Messages API, state in PostgreSQL** | Full control over approvals, budgets and storage |
| Claude Managed Agents | Anthropic runs the loop and sandbox. Less code, but beta, with session history stored outside our database |
| LangGraph | Ready-made checkpoints; adds an abstraction over model features that change often |
| Temporal | Excellent durability, but another platform to operate |

## 4. Selected solution

A FastAPI service with worker processes. The loop uses the official Anthropic SDK. Runs, steps and leases are rows in PostgreSQL. All product data is reached through core API tool endpoints with a delegated token.

## 5. Reasons for selection

Approval, spending limits and permission checks fall between the model's request and its execution, exactly the part a hosted loop would own. These agents call our own tools and need no code sandbox. The remaining loop is small.

## 6. Advantages

- Every step is stored, costed and auditable in one place
- Runs survive restarts and long waits
- The AI service cannot read core tables, whatever a prompt says

## 7. Disadvantages

- We maintain the loop and follow API changes
- Tool calls add a network hop
- Two languages in the repository

## 8. Scalability implications

Workers scale on waiting runs. Provider rate limits are reached before our compute, so concurrency is limited per organization.

## 9. Security implications

Tools run with the user's permissions, writes are proposals, and there are no tools that reach the internet. See the [AI architecture](../architecture/03-ai-architecture.md).

## 10. Future migration strategy

Tools are plain functions with schemas and can be exposed to Managed Agents or through MCP later. Consider Temporal if workflows gain many branches and timers. A provider interface covers simple calls. Changing provider for agents would still require re-running evaluations and adapting stored conversations.
