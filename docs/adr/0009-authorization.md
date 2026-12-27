# ADR 0009: Scoped RBAC with permissions defined in code

Status: accepted, 2026-12-27

## 1. Context

There are seven built-in roles plus custom roles. Permissions apply to an organization or to a single project.

## 2. Problem

How can roles be flexible for customers while checks stay simple, fast and testable?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Fixed roles checked by name | Simple, but custom roles are impossible |
| **Permission-based RBAC with scopes** | Covers the brief and is easy to test |
| Policy engine such as OPA or Cedar | Powerful, with another language and component |
| Relationship service such as OpenFGA | Best for deep sharing trees, unnecessary here |

## 4. Selected solution

Permissions such as `task.update` are constants in code. Roles are sets of permissions stored per organization. A member has one organization role and optional project roles. Their access is the union, and there are no deny rules.

Built-in roles: Owner, Admin, Member and Viewer apply to the organization. Project Manager, Team Lead, Developer and Viewer apply to projects. Super Admin is a platform role, separate from all tenants.

Member was added in Milestone 2. Someone who is a Developer on one project needs an ordinary organization role, and Viewer would have wrongly described them.

## 5. Reasons for selection

Code asks "may this user do this here?" and never "is this user an admin?". Custom roles then need no code changes. With no deny rules, results never depend on order.

## 6. Advantages

- A full table of role, action and expected result can be tested
- Customers can see exactly what a role allows
- No extra infrastructure

## 7. Disadvantages

- "Everyone except" rules cannot be expressed
- Conditions on data, such as "own comments only", are checked in the use case

## 8. Scalability implications

Permissions are cached for 60 seconds per member and cleared on change. Lists filter by visible project IDs in SQL and do not check each row.

## 9. Security implications

Nobody can grant a permission they lack. The last owner cannot leave. Row-level security isolates tenants, not projects, so project checks rest on application code and need the most thorough tests.

## 10. Future migration strategy

All checks pass through one function. If nested sharing or guest links arrive, that function can call a relationship service instead.
