# ADR 0013: Next.js with TanStack Query and Zustand

Status: accepted, 2026-12-27. Refined by [ADR 0019](0019-browser-talks-to-the-api.md): signed-in pages are filled in by the browser, not by server components

## 1. Context

The interface is highly interactive, sits behind a login, and updates live. The brief allows Redux Toolkit or Zustand.

## 2. Problem

How should rendering and state be organized so that server data, live updates and local interface state do not conflict?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Everything in Redux Toolkit | Clear structure, but copies server data that then goes stale |
| **TanStack Query for server data, Zustand for interface state** | Each kind of state has one owner |
| Server components for everything | Little client code, but awkward for boards and live updates |
| Plain React with Vite | Simpler hosting, but no server rendering for public pages |

## 4. Selected solution

Next.js App Router. Server components render the public pages, layout and first load. Client components handle boards and lists. TanStack Query owns server data, Zustand owns panels and drafts, and filters live in the URL.

## 5. Reasons for selection

Live hints map directly to query invalidation. Once server data leaves the global store, little remains, and Redux adds more structure than that needs.

## 6. Advantages

- Optimistic edits with rollback are built in
- Filtered views can be shared as links
- Types come from the shared contracts package

## 7. Disadvantages

- Two state tools to learn
- Invalidating too broadly causes request storms
- The boundary between server and client components needs discipline

## 8. Scalability implications

Next.js runs as stateless containers with assets on the CDN. Long lists are virtualized.

## 9. Security implications

The interface hides actions a user cannot take, for convenience only. The API always decides. Tokens never enter local storage, and a strict content security policy applies.

## 10. Future migration strategy

API logic stays in NestJS and never moves into Next.js server actions, so another client can reuse all of it and the web app can be replaced alone.
