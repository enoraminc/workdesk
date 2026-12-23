# Security notes

What could go wrong, what stops it, and where to look. This describes a sample
application. It has not had an outside security review.

## Between companies

| Threat | What stops it | Where |
| --- | --- | --- |
| A query for work orders, notes or activity forgets to filter by company | Row-level security, enabled and forced on every tenant table | `db/migrations/002_organizations.sql`, `003_work_orders.sql`, `004_activity_log.sql` |
| A user puts another company's id in the URL or a form | `active_role()` checks membership in the database, and the policies use its answer | `active_role` in `002_organizations.sql`, `inOrganization` in `src/server/organizations.ts` |
| A row refers to another company's row | Foreign keys that include `org_id` | `003_work_orders.sql` |
| A pooled connection remembers the previous user | Settings are limited to the transaction, and each transaction sets all of them | `openTransaction` in `src/server/db/database.ts` |
| The app is configured with an administrator role, which skips policies silently | The server checks its role and refuses to start | `assertRoleIsConfined` in `src/server/db/postgres.ts` |
| Someone adds a table and forgets its policies | A test lists every table without forced row-level security and allows two by name | `tests/db/isolation.test.ts` |
| Someone tries an id to learn whether a company or work order exists | "Not yours" and "does not exist" get the same answer | `orNotFound` in `src/server/request.ts` |

The two tables without policies are `rate_limits`, which holds hashed keys and counters,
and `schema_migrations`, which the app role cannot read at all.

## Within a company

| Threat | What stops it | Where |
| --- | --- | --- |
| A technician reads or changes other people's work orders | Policies allow only assigned ones | `read_by_role` and `change_by_role` in `003_work_orders.sql` |
| A manager makes themselves owner | Only owners may update memberships. Others may only end their own | `owner_changes` and `leave` in `002_organizations.sql`, `guard_membership_change` in `003_work_orders.sql` |
| The role is lost while a request waits for a lock | The triggers for memberships, assignments and status changes look the role up again once they hold the lock | `guard_membership_change` and `guard_assignee` in `003_work_orders.sql` |
| The last owner leaves, or two leave at once | A trigger that takes a lock per organization | `guard_membership_change` in `003_work_orders.sql` |
| Unfinished work ends up with someone who has left | They cannot leave while they have any. Finished work that is reopened goes back to open, with nobody assigned | `guard_assignee`, and `changeStatus` in `src/server/work-orders.ts` |
| Someone edits or fakes the activity log through the app | The app role can only read it. Triggers write it, with functions that the app role may not call or attach to tables of its own | `db/bootstrap.sql`, `004_activity_log.sql` |
| A colleague's password hash is read | Credentials are a separate table, visible only to their own user | `001_context_and_identity.sql` |

Which status may follow which is checked by the app only (`src/domain/status.ts`), not by
the database. Getting that wrong would be a bug inside one company, not a leak.

## Signing in

| Threat | What stops it | Where |
| --- | --- | --- |
| Stolen database: passwords | scrypt with a salt per user (N=32768, r=8, p=3) | `src/server/auth/password.ts` |
| Stolen database: sessions | Only a SHA-256 hash of the 256-bit token is stored | `src/server/auth/sessions.ts` |
| Stolen database: two-factor secrets | AES-256-GCM, tied to the user's id. The key is not in the database | `src/server/auth/secret-box.ts` |
| Password guessing | 10 attempts per email in 15 minutes, counted before the check. With `TRUSTED_PROXIES`, also 50 per network address | `src/server/auth/rate-limit.ts`, `accounts.ts` |
| Guessing two-factor codes | 5 attempts per user in 15 minutes | `redeemCode` in `src/server/auth/accounts.ts` |
| Using a two-factor code twice | The last used time step is stored, and the update is conditional | `redeemCode` in `src/server/auth/accounts.ts` |
| Finding out who has an account by timing sign-in | An unknown email costs the same hashing work and gets the same message | `verifyAgainstNothing` in `src/server/auth/password.ts` |
| A borrowed session locks the owner out | Changing the password and setting up two-factor both ask for the current password | `src/server/auth/accounts.ts` |
| Old sessions outlive a security change | Changing the password or turning on two-factor ends every other session, including a sign-in whose password or code was still being checked | `signIn` and `submitSignInCode` in `src/server/auth/accounts.ts` |
| Someone who knows the old password acts on it while the owner is changing it | A password change or two-factor set-up is refused if the password it checked is no longer the current one. Of two changes at once, the first wins. A password change also forgets a two-factor set-up that was not finished, so nobody can finish it afterwards | `lockCredentials` and `changePassword` in `src/server/auth/accounts.ts` |
| Trying emails in "Add a person" to see who has an account | 20 lookups per person per hour, for owners only | `addMember` in `src/server/organizations.ts` |
| Stolen session cookie | `HttpOnly`, `SameSite=Lax`, and on https `Secure` with the `__Host-` prefix. The session ends after 24 hours unused or 7 days. Sign-out deletes it on the server | `src/server/session-cookie.ts`, `src/server/auth/sessions.ts` |

## In the browser

| Threat | What stops it | Where |
| --- | --- | --- |
| A form posted from another site | Every request that can change something must carry the app's own `Origin`. Checked before routing and again in each action | `src/proxy.ts`, `assertSameOrigin` in `src/server/request.ts` |
| Script injection | React escapes output. The content security policy allows only scripts with a nonce that is new for each response | `src/proxy.ts` |
| Clickjacking, content sniffing, leaking URLs | Response headers | `next.config.ts` |
| SQL injection | The query layer accepts only `` sql`...` `` values, which keep parameters apart from text | `src/server/db/sql.ts` |
| Unexpected input | A Zod schema for every form and for the list filter | `src/domain/input.ts` |
| A typed password ends up in the page's HTML when a form fails | Fields named like a password or code are left out of the values that go back into the form. With JavaScript, no values are put back at all | `withoutSecrets` in `src/domain/form-state.ts`, `ActionForm` in `src/components/form.tsx` |
| Internal details in error messages | Only expected errors are shown. The rest are logged | `src/server/form.ts` |

## Configuration

Production needs `DATABASE_URL`, `APP_ORIGIN` and `ENCRYPTION_KEY`. There are no
fallbacks: if one is missing or malformed, the process exits and names it without
printing its value (`src/server/config.ts`, `src/server/startup.ts`). Development creates
a random key in `.data/`, which git ignores.

## Known limits

- **Row-level security trusts the app about who the user is.** Someone who can run any SQL
  through the app could set `app.user_id` to another user. Policies protect against missing
  filters and wrong ids, not against a compromised app server. On PGlite such an attacker
  could also leave the restricted role, which is one reason it is for development only.
- **Emails are not verified.** Someone can register another person's address first, and then
  receives the access that an owner meant for that person. After adding someone, the page
  shows the account's name and when it was created, so that the owner can notice. That is a
  hint, not a protection. Real use needs verification or invitations by email.
- **Sign-up reveals whether an email has an account**, and so does adding a member, which also
  shows that person's name. Avoiding that needs email verification.
- **Anyone can keep an email locked out of sign-in.** Using up its attempts blocks it for 15
  minutes, and nothing stops them from doing it again, for as long as they like. In the same
  way, someone who knows the password can use up the two-factor codes and keep the real user
  out. Limiting only by address would be easier to get around. A real product also needs a
  way back in, such as a link by email.
- **Someone with an open session and the old password can turn on two-factor first.** If they
  finish before the owner changes the password, the owner is locked out until an administrator
  clears the setting. A real product needs recovery codes and an email about the change.
- **Limits per network address need `TRUSTED_PROXIES`.** Without a trusted proxy the address
  could be made up, so those limits are off, and sign-up is then not limited at all.
- **An administrator can still rewrite the activity log**, for example by switching triggers
  off for a session. The trigger that refuses changes guards against mistakes, not against
  whoever runs the database.
- **Sign-ins, lockouts and two-factor changes are not logged.** The activity log covers what
  happens inside a company.
- **The connection to Postgres is only as private as `DATABASE_URL` says.** For a server on
  another machine, use `sslmode=verify-full`. The app does not check this.
