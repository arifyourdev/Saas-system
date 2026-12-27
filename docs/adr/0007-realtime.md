# ADR 0007: Socket.IO carrying change hints

Status: accepted, 2026-12-27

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
| **Socket.IO with Redis adapter** | Provides those, with NestJS support |
| Hosted service | Least work, with per-message cost and another processor of customer data |

## 4. Selected solution

Socket.IO over WebSocket transport only, with the Redis adapter. Messages are hints containing event type, entity ID and version. REST remains the only source of data.

## 5. Reasons for selection

With hints, a lost or reordered message only delays a refresh. Sending full objects would need ordering, replay and per-field permission checks on a second path.

## 6. Advantages

- One authorization path for content
- Reconnection logic is simply "refetch open views"
- WebSocket-only transport needs no sticky sessions

## 7. Disadvantages

- Extra REST reads after changes, softened by batching
- Clients must use the Socket.IO protocol
- Networks that block WebSockets fall back to polling

## 8. Scalability implications

Instances scale on connection count. The adapter sends every message to every instance, which is fine for a handful and wasteful beyond roughly ten.

## 9. Security implications

Tokens are checked at connection and permissions when joining a room. Removal from a project or a revoked session disconnects the socket. Hints contain no task content.

## 10. Future migration strategy

Move to sharded Pub/Sub, then to a dedicated gateway. Simultaneous document editing would be a separate service using CRDTs.
