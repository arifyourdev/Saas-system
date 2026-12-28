# ADR 0008: Short access tokens with server-side sessions

Status: accepted, 2026-12-27

## 1. Context

The brief asks for JWT access and refresh tokens, session and device management, MFA and OAuth. Users belong to several organizations.

## 2. Problem

How can sessions be revoked immediately while the API stays stateless enough to scale?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Opaque session cookie | Simple and revocable; less convenient for the AI service and API clients |
| Long-lived JWT | Cannot be revoked. Rejected |
| **Short JWT, rotating refresh token, session record** | Revocable, at the cost of one fast lookup |
| Hosted provider such as Cognito or Auth0 | Less to build, but cost per user and less control. The strongest alternative for a very small team |

## 4. Selected solution

A 10-minute signed access token holding only user ID and session ID, kept in browser memory. A 30-day refresh token in an HttpOnly, Secure, SameSite cookie, replaced on every use. Each request checks the session in Redis.

## 5. Reasons for selection

Roles are not in the token because they differ by organization and must change immediately. Rotation makes a stolen refresh token detectable: using an old one revokes that session and warns the user.

## 6. Advantages

- Sign-out and removal take effect at once
- Device list comes from the session table
- Other services verify tokens with a public key

## 7. Disadvantages

- We own security-critical code
- Several tabs refreshing together look like theft. So for ten seconds a repeated token gets the same answer, and the tabs need no lock between them

## 8. Scalability implications

The session check is one Redis read. If Redis is down, sessions are read from PostgreSQL. This was changed in Milestone 4: the first plan accepted tokens until they expired, which would have kept ended sessions alive.

## 9. Security implications

Argon2id password hashing, refresh tokens stored as hashes, asymmetric signing with key rotation, fixed algorithm list. Recent MFA is required for sensitive actions. OAuth uses PKCE and links accounts only after signing in to the existing one.

## 10. Future migration strategy

Identities are stored apart from users, so SAML and SCIM can be added as new identity types. Moving to a hosted provider would mean importing hashes and replacing one module.
