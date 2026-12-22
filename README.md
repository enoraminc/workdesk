# Workdesk

A work-order tracker for small service companies. Several companies share one
installation, and Postgres itself keeps their data apart.

This is a sample. All companies, people and work orders in it are made up, and it
does not run in production anywhere.

![The list of work orders in the demo data](docs/work-orders.png)

**If you have five minutes,** read [002_organizations.sql](db/migrations/002_organizations.sql),
which holds the central rule, then
[tests/db/isolation.test.ts](tests/db/isolation.test.ts), which attacks it, and then
"Known limits" in [docs/security.md](docs/security.md).

## Start

You need Node.js 22 or later. You do not need a database server: development uses
[PGlite](https://pglite.dev), which is Postgres running inside the Node process.

```sh
git clone https://github.com/enoraminc/workdesk.git && cd workdesk
npm ci
npm run dev
```

Open http://localhost:3000 (not 127.0.0.1: the origin check compares the exact
address). The first start creates a database in `.data/` with demo data.

Everyone's password is `workdesk-demo-only`.

| Sign in as           | Organization           | Role                                           |
| -------------------- | ---------------------- | ---------------------------------------------- |
| `olivia@example.com` | Lakeside Heating & Air | Owner                                          |
| `marcus@example.com` | Lakeside Heating & Air | Manager                                        |
| `tessa@example.com`  | Lakeside Heating & Air | Technician                                     |
| `sam@example.com`    | Both                   | Technician at Lakeside, manager at Brightwater |
| `priya@example.com`  | Brightwater Plumbing   | Owner                                          |

Owners manage people and read the activity log. Owners and managers create and
assign work orders. Technicians see only the work orders assigned to them.

## How companies are kept apart

If a query for work orders, notes or activity forgets its `WHERE org_id = ...`, it still
returns only the current company's rows. That is the one property this sample is built
around. Two things are visible across companies on purpose: your own memberships, and the
names of the companies they are in. You need both to choose a company.

```
 browser      app                               Postgres, as role workdesk_app
    |          |                                      |
    |  cookie  |  BEGIN                               |
    |--------->|  set app.user_id, app.org_id ------->|  a claim, not yet trusted
    |          |    (this transaction only)           |
    |          |                                      |
    |          |  SELECT * FROM work_orders --------->|  policy: is org_id the claimed one,
    |          |                                      |  and does active_role() find this
    |          |                                      |  user in memberships for it?
    |          |<------- only rows that pass both ----|
    |          |  COMMIT                              |  settings are gone
```

1. **The app has no special rights.** It connects as `workdesk_app`, which owns no
   tables and cannot bypass policies. The server refuses to start with a role that can.
2. **Policies are on and forced** for every tenant table, so even the table owner is
   subject to them. With no user set, every one of these tables looks empty.
3. **Membership is checked in the database.** The app says who is asking and for which
   company. `active_role()` looks that up in `memberships`, and the policies use the
   answer. Claiming a company you are not in yields nothing of it.
4. **References cannot cross.** Foreign keys between tenant tables include `org_id`, so a
   work order cannot be assigned to a member of another company.

The policies are in [db/migrations](db/migrations). These tests try to get around them:

- [isolation.test.ts](tests/db/isolation.test.ts) runs queries without a `WHERE` clause,
  claims other companies, and also switches row-level security off to show that the leak
  then appears.
- [privileges.test.ts](tests/db/privileges.test.ts) skips the app's own checks and sends
  SQL straight to the database.
- [server.test.ts](tests/db/server.test.ts) makes two connections race. PGlite has only
  one connection, so these run only with `npm run test:postgres`, which CI does.

The activity log uses the same idea. Triggers write it in the same transaction as each
change, and the app's role can read it but not insert, update or delete.

[docs/security.md](docs/security.md) lists the threats considered and where each is handled.

## Find your way around

| Path               | What is there                                                      |
| ------------------ | ------------------------------------------------------------------ |
| `db/`              | Roles, tables, policies and triggers as plain SQL                  |
| `src/domain/`      | Roles, the status machine and input rules                          |
| `src/server/db/`   | The transaction interface and its two drivers: PGlite and `pg`     |
| `src/server/auth/` | Passwords, sessions, two-factor codes, rate limits                 |
| `src/server/*.ts`  | One function per thing a user can do                               |
| `src/app/`         | Pages and form actions. A lint rule keeps database imports out      |

## Commands

| Command                 | What it does                                                    |
| ----------------------- | --------------------------------------------------------------- |
| `npm test`              | Unit and database tests on PGlite                               |
| `npm run test:postgres` | The database tests on the server in `TEST_DATABASE_URL`         |
| `npm run test:e2e`      | The main paths in a browser. Stop `npm run dev` first           |
| `npm run typecheck`     | TypeScript, strict                                              |
| `npm run lint`          | ESLint                                                          |
| `npm run db:reset`      | Deletes the local database. Stop `npm run dev` first            |

The browser tests need `npx playwright install chromium` once, or
`PLAYWRIGHT_CHANNEL=chrome` to use an installed Chrome. They use the development server on
PGlite. With `TEST_DATABASE_URL` set they use the production build instead, as CI does, so
run `npm run build` first. `TEST_DATABASE_URL` must be an administrator's connection to a
throwaway server: the tests create and drop databases and change the password of
`workdesk_app`.

## With a Postgres server

```sh
MIGRATION_DATABASE_URL=postgres://admin:...@host/workdesk npm run db:migrate
# as the administrator, once:  ALTER ROLE workdesk_app LOGIN PASSWORD '...';
npm run build
DATABASE_URL=postgres://workdesk_app:...@host/workdesk \
APP_ORIGIN=https://workdesk.example.com \
ENCRYPTION_KEY=$(openssl rand -base64 32) npm start
```

If the database is on another machine, add `?sslmode=verify-full` to both addresses.
Without it the connection may not be encrypted, and the app does not check.

Keep the encryption key: two-factor secrets cannot be read without it.
[.env.example](.env.example) describes every setting. The server refuses to start in
production without the required ones.

## Choices

**Sign-in, two-factor codes, the query layer and the migration runner are written by
hand,** on top of Node's own cryptography and `pg`. In a sample, that lets you read how
each one works. The cost is that nobody else maintains or reviews them. For a client
project I would start from an established sign-in library or the client's identity
provider, and a widely used migration tool. I would keep the row-level security.

**Each request opens several short transactions,** because each one states who is asking.
The list of work orders takes five: two for the session, one for the organization, one for
the list and one for the names in the filter. That is easy to reason about and slower than
one. Nobody has load-tested this.

**It was written with Claude Code,** as the commit trailers say. A separate AI review then
attacked the running app and broke rules on purpose to see whether a test noticed. It found
real faults, among them a way to forge the activity log. The commits that fix them say what
was wrong.

## Left out on purpose

- **Email.** So there is no address verification, password reset or invitation. An
  owner adds people who already have an account. They are not asked first.
  They can leave, but not while they have unfinished work or are the only owner.
- **Two-factor recovery codes and a QR code.** Losing the phone means an administrator
  has to clear the setting in the database.
- **Editing and deleting.** Work orders can be assigned, moved along and noted, but not
  rewritten or removed. Attachments, customers and invoices are out of scope.
- **Encryption key rotation.** The stored format has a version, but there is one key.
- **Paging for notes and people.** Orders and activity come 50 at a time. The notes of one
  work order and the people of one company are loaded whole.
- **Live updates.** Reload to see what others did.
- **Time zones.** Times are shown in UTC, and "overdue" follows the database's date.

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
