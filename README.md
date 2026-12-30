# demo-todo

A todo list web app with a REST and a GraphQL API on MongoDB, made as a target for test tools. It holds demo data only.
The rules are in `SPEC.md`; the APIs are in `contracts/openapi.yaml` and `contracts/schema.graphql`.

## Run it

With Docker, in test mode and with demo data:

```sh
JWT_SECRET=any-secret TEST_MODE=true NODE_ENV=development docker compose up --build --wait
```

Open http://localhost:4100 and sign in as `ana@example.test` with `demo-password`. `APP_PORT` and `MONGO_PORT` change the
ports.

Without `TEST_MODE` it runs as production: no test routes, no bug switches, and an empty database. Add the demo users
and todos with `docker compose exec app node server/src/seed.ts default` (`--force` replaces existing data).

Without Docker you need Node 26, Yarn 4 and a MongoDB at `MONGO_URL`:

```sh
yarn install
yarn workspace demo-todo-web build
JWT_SECRET=any-secret TEST_MODE=true yarn start
```

## Test it

```sh
yarn typecheck
MONGO_URL=mongodb://localhost:4117/demo_todo yarn test
```

Each test file uses its own temporary database on that server, never the one in the URL.

## How it is built

| File in `server/src` | What it does |
| --- | --- |
| `service.ts` | All rules, permissions and errors |
| `contract.ts` | Reads the OpenAPI file; the same schemas check the input of REST and GraphQL |
| `rest.ts`, `graphql.ts` | Translate requests and answers |
| `paging.ts` | Sorting and cursors |
| `db.ts`, `seed.ts` | Validators, indexes, demo data |
| `testMode.ts`, `testRoutes.ts` | Clock, bug switches, resets |

## Good to know

- Test routes: `SPEC.md` lists them. For parallel tests, create a user per test with `POST /__test__/users` and turn bugs
  on with the `X-Test-Bug` header. Bugs set with `PUT /__test__/bugs` are for everyone; only a full reset clears them.
- Freezing the clock changes the dates that are stored, not when sessions expire. A reset doesn't unfreeze it.
- Seed records are created one second apart, starting at 2026-01-15T12:00:00Z.
- Records with the same sort value are ordered by id, in the same direction as the sort.
- A todo moved to another list goes last there, unless a position is sent.
- GraphQL has no error code for a reused idempotency key: it answers `VALIDATION` on the field `idempotencyKey`.
