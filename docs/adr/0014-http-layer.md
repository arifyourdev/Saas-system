# ADR 0014: Fastify, with one Zod schema for each request and response

Status: accepted, 2026-12-27

## 1. Context

The API needs input validation, output that cannot leak fields, OpenAPI documentation, and types shared with the web app.

## 2. Problem

How do we describe each request and response once, instead of keeping four descriptions in step?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| class-validator and class-transformer | The traditional NestJS way; decorated classes cannot easily be shared with the web app, and output needs separate classes |
| TypeBox with Fastify's own validation | Fast, but bypasses NestJS pipes and is less familiar |
| **Zod through NestJS 12 schema support** | One schema for all four uses; validation costs slightly more CPU |

For the server, NestJS runs on Express or Fastify. Express has more middleware. Fastify has less overhead, and maintained plugins for everything needed here.

## 4. Selected solution

Zod schemas live in `packages/contracts`. NestJS 12 accepts them directly for input, output and OpenAPI. The server is Fastify.

## 5. Reasons for selection

NestJS 12 supports standard schemas itself, so this needs no adapter library. A single source removes a whole class of documentation and leak bugs.

## 6. Advantages

- Documentation always matches behaviour
- Fields missing from the response schema are never sent
- The web app gets the same types and checks

## 7. Disadvantages

- Every response is parsed, which costs CPU on long lists
- Most NestJS examples online use class-validator

## 8. Scalability implications

Milestone 12 measured what parsing responses costs: 0.33 ms of the 6.5 ms of processor time that an average request takes. No endpoint opts out. If one ever has to, it must select its columns explicitly.

## 9. Security implications

Input reaches handlers only after a check, which a lint rule enforces. Output filtering is a second barrier behind careful queries.

## 10. Future migration strategy

NestJS relies on the Standard Schema interface rather than on Zod, so another library that implements it could replace Zod one schema at a time.
