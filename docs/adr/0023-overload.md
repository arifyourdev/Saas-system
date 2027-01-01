# ADR 0023: Refuse what is too much at once, and share the rest

Status: accepted, 2026-12-29

## 1. Context

With twice as many requests as the servers could answer, the first load tests ended in answers after 10 to 30 seconds, for everyone, and most of that work was for people who had already given up. The requirements ask for graceful degradation and backpressure.

## 2. Problem

Limits per person and organization do not help when everybody behaves well and there are simply too many. What should a server do with a request it cannot answer soon?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Let requests wait | Nothing is refused, and in the end nothing is answered in time either |
| Only start more servers | Right, and done by AWS, but it takes minutes. A spike takes seconds |
| A plugin that watches the delay of the event loop | Notices a busy processor, but not a slow database or Redis |
| A waiting limit for each organization in the database layer | Our first attempt. It refused honest bursts, such as 60 people moving cards at the same moment, after half of the work was done |
| **Count the requests in progress** | The number grows whatever is slow. Refusing costs 15 ms and needs neither Redis nor the database |

## 4. Selected solution

| Level | Rule |
|---|---|
| Request arrives | A server takes on 100 at once (`MAX_REQUESTS_AT_ONCE`), about as many as it answers in a second. The next one gets `503` with `Retry-After` of 1 to 4 seconds |
| Reports, activity, audit log, assistant lists | Refused from half of that. They are marked with `@CanWait()` |
| One organization | At most 60% of a server |
| Database connections | One line for everybody. An organization that already holds 30% of the connections of a server is passed over until it gives one back |
| Heavy work: summaries and searches, which read thousands of tasks | One at a time for each organization on each server. After it, the organization's heavy work rests three times as long as it took, at most a second. Ten more can wait, the next gets `503`. Its other work goes on |
| Health checks | Never refused, or the load balancer would send the same requests to fewer servers |

A request leaves its place when the work for it is done, also if the client has given up by then. Abandoned work keeps a server as busy as any other.

The web app waits as long as `Retry-After` says and tries again by itself, with the same retry key, so nothing happens twice.

## 5. Reasons for selection

The order follows what people need: opening and changing tasks goes last. The organization in the address counts before anybody has checked that the caller belongs to it. That check takes milliseconds, and an outsider would reach the limit for one address first.

The limit for one organization on a server was not enough. When one of them asked for the summary of a large project again and again, it stayed within its plan and its 60%, and still everybody else waited for 4 to 7 seconds: a summary counts like any other request there, but costs the database many times as much. So heavy work has a line of its own:

- It waits and is not refused at once, because a team that opens a report together does nothing wrong.
- With the rest, the reports of one organization use at most a quarter of one connection on each server. One at a time without a rest still kept one processor of the database busy for each server.
- The rest follows the work. When the database is slow, there is less heavy work by itself.
- 30% of the connections, because six servers with half of ten each would hold all 30 that PgBouncer shares.

## 6. Advantages

- At three times the load it can carry, a server keeps answering at its full speed, and is back to normal 2 seconds after the spike
- One organization cannot take all servers, however large it is
- No configuration depends on measured times

## 7. Disadvantages

- Under overload, some requests are refused although they would have been answered after a few seconds
- 100 fits the present cost of a request. It has to be checked again when that changes much
- A mistake in counting is an outage. The first version relied on an event that never comes when a client gives up. Each such request took a place for good, and after a hundred a server refused everything until its next start. The failure tests found it, and a test now guards it
- Each server decides for itself. With many servers, 60% of each is still a lot for one organization

## 8. Scalability implications

Refusals are the signal to add servers: they are counted by status code in the load balancer and in our metrics, before people notice slow answers.

## 9. Security implications

It also softens attacks that stay below the limit for one address. It does not replace AWS WAF and Shield, which stop traffic before it reaches us ([ADR 0012](0012-aws-runtime-and-edge.md)).

## 10. Future migration strategy

If one number no longer fits, because requests differ too much, the limit can follow the measured waiting time instead. The hook in `pressure.ts` is the only place that decides.
