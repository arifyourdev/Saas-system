# ADR 0020: The core starts every AI run and makes every change

Status: accepted, 2026-12-28. Refines [ADR 0010](0010-ai-service.md)

## 1. Context

ADR 0010 chose a separate AI service with a loop of its own. It left open how the core and that service work together: who starts a run, who counts the money, and what happens between a suggestion of the model and a changed task. The first drawing had an event start each run.

## 2. Problem

Two services share one piece of work. How do they agree on what is running, what it may cost, and what it changed, when either of them can fail at any moment?

## 3. Available alternatives

| How a run starts | Assessment |
|---|---|
| By an event through the queue, as first drawn | Survives an AI service that is down. But the person waits for an answer that may never begin, and nobody can tell them |
| **The core calls the AI service while the person waits** | They know at once whether it began. If the AI service is down, they get an error and their credits back |
| The browser calls the AI service | One step fewer. But that service would need its own sign-in, rate limits and access rules |

| How a change is made | Assessment |
|---|---|
| The AI service writes to the tables of the core | Every rule of the core would exist twice, or not at all |
| The AI service calls the public API as the person | The rules hold, but nobody agreed to the change |
| **The core stores a suggestion, and makes the changes when a person accepts** | The same code as for a click, as the person who accepts |

## 4. Selected solution

The browser only talks to the core. The core checks rights, sets credits aside, writes down the request and calls the AI service with an ID that it chose, so asking twice starts one run. The service reports how the run is going. Every five minutes the core asks after runs that have been quiet for ten.

For its tools, a run gets a token from the core: for five minutes, one person, one organization, some tools. The core looks up at every call what this person may do now.

A suggestion is a list of typed changes in the tables of the core. Accepting it calls the same functions as the pages for tasks and milestones, in one transaction. The model learns afterwards what became of it.

## 5. Reasons for selection

Every rule about people, money and data stays in the one service that already enforces it. The AI service can be wrong, slow or fooled, and the worst result is a bad suggestion.

## 6. Advantages

- Conversations stay out of reach for the core's tables, and projects out of reach for the AI service
- A lost message is repaired within minutes, because both sides can ask for the present state
- Credits are settled once, in the same transaction in which a run ends for the core
- Suggestions can be edited, because they are data and not text

## 7. Disadvantages

- With the AI service down, nothing can be asked. Runs that have begun wait and go on later
- Two tables describe one run, and can differ for some minutes
- A new kind of change needs a schema, a tool, an entry in the core and a page

## 8. Scalability implications

A run holds no connection of the core while the model thinks. Its tool calls are ordinary short requests. The number of runs at once is limited per organization and per worker, because the model provider's limits are reached first.

## 9. Security implications

- The two services prove who they are with a shared secret. Two can be valid at once while one replaces the other
- A run token opens nothing outside of `/internal/ai/tools`, and an access token opens nothing inside. `/internal` also refuses whatever came through a load balancer
- Removing a person, suspending them, or turning the assistant off ends their runs within five minutes, and their next tool call fails at once
- Anything that changes data needs a person who accepts, whatever text the model has read

## 10. Future migration strategy

If several parts of the product should start runs by themselves, such as a weekly report, a scheduled job can call the same use case for the person who ordered it. If other programs should use the tools, they can be offered through MCP with tokens of the same kind.
