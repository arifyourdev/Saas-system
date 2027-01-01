# ADR 0019: The browser talks to the API, and the web server holds no session

Status: accepted, 2026-12-28. Refines [ADR 0013](0013-frontend.md)

## 1. Context

ADR 0013 chose Next.js and let server components render the first load. Milestone 4 then settled how sessions work: a refresh token in a cookie that only `/v1/auth` receives, and an access token of ten minutes in the page's memory. The Next.js server gets neither of them, so it cannot read anything on behalf of a signed-in person.

## 2. Problem

Who reads the data of signed-in people: the browser, or the web server in between? And how does a page with a strict content security policy fit the answer?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Next.js as a go-between that keeps the session (backend for frontend) | First page arrives with content, and no token in the browser. But every request takes a detour, sessions exist twice, and the server becomes a place where one person's data can be cached for another |
| Pass the cookie on to server components | The same content at once. But a refresh token changes at every use, so two components that render at the same time would end the session |
| **The browser asks the API directly** | One path for data, live updates and files. Signed-in pages show a short loading state first |
| Drop Next.js for a plain single-page app | Same behaviour behind the login, simpler to host. But no public pages from the server, and no nonce for each request |

| How scripts are allowed | Assessment |
|---|---|
| `unsafe-inline` | Next.js works without effort, and so does an injected script |
| Hashes of the scripts | Pages can be cached. Still experimental in Next.js |
| **A nonce for each request** | The strictest one that works. Every page is rendered when it is asked for |

## 4. Selected solution

The Next.js server sends the frame of a page, its scripts, the public pages, and a content security policy with a fresh nonce. It knows no user. In the browser, one set of services for each tab (`createServices`) holds the session, the API client, the cache and the live connection. The access token is a private field of an object. All tabs share the cookie and tell each other who signed in or out.

## 5. Reasons for selection

The API already decides everything, checks every caller and counts requests for each organization. A second server with sessions would add a copy of that responsibility and nothing that people would notice behind a login.

## 6. Advantages

- One implementation of access rules; the web server cannot leak what it never has
- The web app can be replaced or joined by a mobile app without touching the API
- Web servers are identical and keep nothing, so any of them can answer and any can stop

## 7. Disadvantages

- After a reload, content waits for the script, a new token and the first answers
- An injected script could still act as the person while the page is open. The policy, and showing all text without raw HTML, make injection hard, not impossible
- The API and the web app must be on the same site, such as `api.example.com` and `app.example.com`, or the browser does not send the cookie

## 8. Scalability implications

A web server only fills in small pages. Data never passes through it, so its load follows visits and not work on boards. Scripts and styles have names that change with their content, so a CDN can keep them for ever. The pages themselves cannot be kept, because each has its own nonce.

## 9. Security implications

- No token in local storage, in the address, or on the web server
- The interface hides what someone may not do. That is a convenience; the API refuses it in any case
- Settings that the web server passes to the browser are listed one by one and contain no secret
- Tokens in links from emails stand after `#`, which browsers never send to a server. Each works once and not for long

## 10. Future migration strategy

If the first load turned out to be too slow for people, the way would be a go-between for reading only, on the same address as the web app. The pages would stay as they are, because they ask `createApi` and not the network.

Milestone 12 [measured it](../performance/README.md#the-first-page), and a go-between is not needed. What people waited for were requests one after the other: first the organization, then the project, then the board. A page now asks at once for everything that its address names. Opening a board again takes 1.3 s from another continent, before that 1.8 s, and 0.7 s from nearby.

One detour is left on the first visit if the API has another address: the browser asks it for permission first. So on a server, Nginx sends `/v1` of the web app's own address straight to the API ([ADR 0024](0024-releases.md)), and Milestone 14 does the same on AWS. That saves about half a second from another continent, and the web server still knows no user.
