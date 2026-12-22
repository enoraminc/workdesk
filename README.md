# Workdesk

A work-order tracker for small service companies. Several companies share one
installation, and Postgres itself keeps their data apart.

This is a sample. All companies, people and work orders in it are made up, and it
does not run in production anywhere.

## Start

You need Node.js 22 or later. You do not need a database server: development uses
[PGlite](https://pglite.dev), which is Postgres running inside the Node process.

```sh
git clone <this repository> workdesk && cd workdesk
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

If a query forgets its `WHERE org_id = ...`, it still returns only the current
company's rows. That is the one property this sample is built around.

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
   answer. Claiming someone else's company yields nothing.
4. **References cannot cross.** Foreign keys between tenant tables include `org_id`, so a
   work order cannot be assigned to a member of another company.

The policies are in [db/migrations](db/migrations). The proof is in
[tests/db/isolation.test.ts](tests/db/isolation.test.ts), which runs queries without a
`WHERE` clause, claims other companies, and also switches row-level security off to
show that the leak then appears.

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
| `src/app/`         | Pages and form actions. They never contain SQL; a lint rule checks |

## Commands

| Command                 | What it does                                                    |
| ----------------------- | --------------------------------------------------------------- |
| `npm test`              | Unit and database tests on PGlite                               |
| `npm run test:postgres` | The database tests on the server in `TEST_DATABASE_URL`         |
| `npm run test:e2e`      | One path through the app in a browser. Stop `npm run dev` first |
| `npm run typecheck`     | TypeScript, strict                                              |
| `npm run lint`          | ESLint                                                          |
| `npm run db:reset`      | Deletes the local database. Stop `npm run dev` first            |

The browser test needs `npx playwright install chromium` once, or
`PLAYWRIGHT_CHANNEL=chrome` to use an installed Chrome.

## With a Postgres server

```sh
MIGRATION_DATABASE_URL=postgres://admin:...@host/workdesk npm run db:migrate
# as the administrator, once:  ALTER ROLE workdesk_app LOGIN PASSWORD '...';
npm run build
DATABASE_URL=postgres://workdesk_app:...@host/workdesk \
APP_ORIGIN=https://workdesk.example.com \
ENCRYPTION_KEY=$(openssl rand -base64 32) npm start
```

Keep the encryption key: two-factor secrets cannot be read without it.
[.env.example](.env.example) describes every setting. The server refuses to start in
production without the required ones.

## Left out on purpose

- **Email.** So there is no address verification, password reset or invitation. An
  owner adds people who already have an account, and they are not asked first.
- **Two-factor recovery codes and a QR code.** Losing the phone means an administrator
  has to clear the setting in the database.
- **Editing and deleting.** Work orders can be assigned, moved along and noted, but not
  rewritten or removed. Attachments, customers and invoices are out of scope.
- **Encryption key rotation.** The stored format has a version, but there is one key.
- **Live updates.** Reload to see what others did.
- **Time zones.** Times are shown in UTC, and "overdue" follows the database's date.

## Licence

Not chosen yet. Until there is one, no permission to use or copy this code is given.
