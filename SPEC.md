# demo-todo: rules everyone builds against

`contracts/` is the truth for both APIs. This file covers what the contracts can't say. Change either only through the
main session.

## Stack and layout
Node 26, TypeScript 6.0.x, Fastify 5, graphql 17 with GraphQL Yoga 6, `mongodb` driver 7.10.x, React 19 + Vite 8, Yarn 4
(node-modules linker). `server/` (API), `web/` (UI, built to static files the server serves at `/`), `test/` (server
integration tests with `node:test`). One process, one port.

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | 4100 | API, GraphQL (`/graphql`) and web app |
| `MONGO_URL` | `mongodb://localhost:4117/demo_todo` | Database |
| `JWT_SECRET` | none, required | Signs tokens (HS256, 1 hour) |
| `TEST_MODE` | `false` | Test routes and bug switches |
| `NODE_ENV` | `development` | With `production` and `TEST_MODE=true` the server refuses to start (exit 1) |

## Rules
- One service layer owns rules, permissions and errors; REST and GraphQL only translate. Same limits in both.
- Titles, names and tags are trimmed; empty after trimming is VALIDATION. Search is a case-insensitive literal match on
  title and notes (escape regex characters).
- Another user's list or todo is always NOT_FOUND, never FORBIDDEN. FORBIDDEN is only for admin operations.
- Every write to a list or todo adds 1 to `version`, but completing a completed todo, reopening an open one, restoring a
  live one or deleting a deleted one succeeds and changes nothing.
- Filter on `{_id, ownerId, version}` for versioned updates. New todos go last (`position` = highest + 1).
- `completedAt` is set only while COMPLETED. A soft-deleted todo can't be updated or completed (NOT_FOUND), only
  restored. `todo(id)` / GET still returns it with `deletedAt`.
- Sorting always ends with `_id` as tie-break; cursors are opaque and a malformed one is VALIDATION. Todos without a due
  date sort last in both directions. Priority sorts LOW < NORMAL < HIGH.
- Unauthenticated GraphQL (all but `health`) gives a top-level error with `extensions.code = UNAUTHENTICATED`; FORBIDDEN
  on `users` does the same with `FORBIDDEN`.
- Auth: `Authorization: Bearer` for APIs, or the `session` cookie (HttpOnly, SameSite=Strict) for the web app.

## MongoDB
Collections `users`, `lists`, `todos`, `idempotencyKeys` (TTL 24 h), each with a `$jsonSchema` validator. Ids are strings
(UUID v4 for new records). Partial todo indexes on `deletedAt: null`: `{ownerId, listId, position, _id}` and
`{ownerId, status, dueDate, _id}`. No multi-document transactions; deleting a list deletes its todos first.

## Seed data (`server/src/seed.ts`; the clock starts at 2026-01-15T12:00:00Z)
Password for all three: `demo-password` (demo data only).

| User id | Email | Name | Role |
| --- | --- | --- | --- |
| `user-ana` | ana@example.test | Ana | user |
| `user-ben` | ben@example.test | Ben | user |
| `user-admin` | admin@example.test | Admin | admin |

- `empty`: users only. `default`: below. `large`: `default` plus list `list-bulk` for Ana with 250 todos
  `todo-bulk-001`… titled `Bulk todo 001`….
- Ana: `list-home` "Home", `list-work` "Work". Ben: `list-ben` "Ben's list" with `todo-ben-1` "Ben's private todo".

| Todo id | List | Title | Priority | Due | Status | Tags |
| --- | --- | --- | --- | --- | --- | --- |
| `todo-milk` | list-home | Buy milk | NORMAL | 2026-01-16 | OPEN | shopping |
| `todo-plants` | list-home | Water the plants | LOW | none | OPEN | |
| `todo-rent` | list-home | Pay the rent | HIGH | 2026-01-10 | COMPLETED | money |
| `todo-report` | list-work | Send the report | HIGH | 2026-01-20 | OPEN | writing |
| `todo-old` | list-work | Old idea | LOW | none | OPEN, deleted | |

`todo-report` has subtasks `sub-draft` "Draft" (done) and `sub-review` "Review" (not done).

## Test routes (only when `TEST_MODE=true`, otherwise 404 like any unknown path)
- `POST /__test__/reset` `{ "seed": "empty|default|large", "userId"?: "user-ana" }`: with `userId`, resets only that
  user's data and leaves the active bugs on, because they are global; without it, also turns all bugs off. Answers 204.
- `POST /__test__/users` `{ "email", "name", "role"?, "seed"?: "default" }`: a fresh user (password `demo-password`)
  with its own copy of Ana's data under new ids, for parallel tests. Answers 201 `{ user, token, ids }`, where `ids` maps
  the seed ids above to the new ones.
- `PUT /__test__/clock` `{ "now": "<ISO>" }` freezes the clock; `null` returns to real time.
- `PUT /__test__/bugs` `{ "bugs": ["..."] }` replaces the active bugs; `GET` lists them and the known names.
- Header `X-Test-Bug: name[,name]` turns bugs on for one request only (safe with parallel tests).

| Bug | Effect |
| --- | --- |
| `stale-edit-accepted` | Versioned updates ignore the version |
| `foreign-todo-visible` | GET/`todo(id)` returns other users' todos |
| `search-ignores-notes` | Search looks at titles only |
| `complete-keeps-open` | Completing answers success but stores nothing |
| `contract-break` | Todo responses carry `dueDate` as a full timestamp |
| `slow` | Every API answer waits 3 s |
| `server-error` | Todo creation fails with 500 / a top-level error |

## Web app
Pages: `/login`, `/` (lists beside the todos of the selected one), `/trash`. Uses GraphQL. All controls have labels and
work by keyboard; status messages use a live region (`role="status"`), errors `role="alert"`; no animations when
`TEST_MODE=true`: the server then adds `data-test-mode="true"` to the page's `<html>`, and never otherwise. Title edits
happen inline (Enter saves, Escape cancels). A version conflict shows an alert with a "Reload" button and keeps the
user's text.

`data-testid`: `login-form`, `login-email`, `login-password`, `login-submit`, `login-error`, `user-menu`, `sign-out`,
`list-nav`, `list-item`, `list-create-name`, `list-create-submit`, `list-rename`, `list-delete`, `todo-create-title`,
`todo-create-submit`, `todo-list`, `todo-item` (also `data-todo-id`, `data-status`), `todo-toggle`, `todo-title`,
`todo-edit-title`, `todo-details`, `todo-notes`, `todo-priority`, `todo-due-date`, `todo-tags`, `todo-save`,
`todo-delete`, `todo-restore`, `subtask-item`, `subtask-toggle`, `subtask-create-title`, `subtask-create-submit`,
`filter-all`, `filter-open`, `filter-completed`, `search`, `sort`, `toggle-all`, `clear-completed`, `open-count`,
`load-more`, `empty-state`, `loading`, `status-message`, `error-message`, `conflict-reload`.
