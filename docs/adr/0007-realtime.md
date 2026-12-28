# ADR 0007: Socket.IO carrying change hints

Status: accepted, 2026-12-27. Changed in Milestone 8, 2026-12-27: no Redis adapter

## 1. Context

Users expect boards, notifications and presence to update live. About 2,600 connections are expected at peak across several instances.

## 2. Problem

How should changes reach browsers correctly when messages can be lost, reordered or sent to someone who has just lost access?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Polling | Simple, but slow or wasteful |
| Server-sent events | Good for one-way updates; presence needs a second channel |
| Plain `ws` | Lightest, but rooms, heartbeats and reconnection must be built |
| Socket.IO with its Redis adapter | Provides those, with NestJS support. The adapter does not say when messages were lost |
| **Socket.IO, fed from our own Redis channel** | The same, and every instance notices a gap |
| Hosted service | Least work, with per-message cost and another processor of customer data |

## 4. Selected solution

Socket.IO over WebSocket transport only. Messages are hints containing event type, entity ID and version. REST remains the only source of data.

The worker publishes events once on a Redis channel. Every `realtime` instance listens, decides which of its own connections should hear about them, and sends. After a gap it tells browsers to read again.

Milestone 1 chose the Redis adapter of Socket.IO instead. Milestone 8 replaced it, because each instance has to react to the events anyway, to end access, and because the adapter hides lost messages.

## 5. Reasons for selection

With hints, a lost or reordered message only delays a refresh. Sending full objects would need ordering, replay and per-field permission checks on a second path.

## 6. Advantages

- One authorization path for content
- Reconnection logic is simply "refetch open views"
- WebSocket-only transport needs no sticky sessions
- A lost message is noticed and repaired, instead of leaving a page old until the next change

## 7. Disadvantages

- Extra REST reads after changes, softened by batching
- Clients must use the Socket.IO protocol
- In networks that block WebSockets, pages must read again from time to time. The web app does this about once a minute, while someone looks at it

## 8. Scalability implications

Instances scale on connection count. Every instance receives every event once, which is fine for a handful and wasteful beyond roughly ten.

## 9. Security implications

Tokens are checked at connection and permissions when joining a room. After any change to access, everyone connected in that organization is checked again. Losing a project ends listening to it, and a revoked session closes the connection. If the check cannot be done, connections are closed. Hints contain no task content, and changes to private projects are announced to others without saying which project.

## 10. Future migration strategy

Move to sharded Pub/Sub, then to a dedicated gateway. Simultaneous document editing would be a separate service using CRDTs.
