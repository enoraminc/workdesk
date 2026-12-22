-- Request context.
--
-- The app opens every transaction by setting these values with
-- set_config(..., true), so they vanish at COMMIT or ROLLBACK and cannot leak
-- to the next request on a pooled connection. An unset value reads as NULL,
-- and NULL never matches a row: no context means no data.

CREATE FUNCTION current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  RETURN NULLIF(current_setting('app.user_id', true), '')::uuid;

CREATE FUNCTION current_org_id() RETURNS uuid
  LANGUAGE sql STABLE
  RETURN NULLIF(current_setting('app.org_id', true), '')::uuid;

-- Before sign-in there is no user yet. These two let the app see exactly one
-- user (by email) or one session (by token hash), instead of whole tables.
CREATE FUNCTION current_lookup_email() RETURNS text
  LANGUAGE sql STABLE
  RETURN NULLIF(current_setting('app.lookup_email', true), '');

CREATE FUNCTION current_session_hash() RETURNS text
  LANGUAGE sql STABLE
  RETURN NULLIF(current_setting('app.session_hash', true), '');


CREATE TABLE users (
  id            uuid PRIMARY KEY,
  email         text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) <= 254),
  display_name  text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Kept apart from users so that colleagues, who may read each other's name and
-- email, can never read each other's password hash.
CREATE TABLE credentials (
  user_id              uuid PRIMARY KEY REFERENCES users (id),
  password_hash        text NOT NULL,
  totp_secret          text,             -- encrypted by the app, see secret-box.ts
  totp_confirmed_at    timestamptz,      -- NULL while enrolment is unfinished
  totp_last_used_step  bigint NOT NULL DEFAULT 0,
  CHECK (totp_confirmed_at IS NULL OR totp_secret IS NOT NULL)
);

CREATE TABLE sessions (
  token_hash    text PRIMARY KEY CHECK (length(token_hash) = 64),
  user_id       uuid NOT NULL REFERENCES users (id),
  stage         text NOT NULL CHECK (stage IN ('awaiting_code', 'active')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX sessions_user_id ON sessions (user_id);

-- Counters keyed by a hash. Holds no tenant or personal data, so it is the one
-- app table without row-level security.
CREATE TABLE rate_limits (
  key         text PRIMARY KEY,
  attempts    integer NOT NULL,
  expires_at  timestamptz NOT NULL
);


ALTER TABLE credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY own_credentials ON credentials TO workdesk_app
  USING (user_id = current_user_id())
  WITH CHECK (user_id = current_user_id());

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY own_sessions ON sessions TO workdesk_app
  USING (user_id = current_user_id() OR token_hash = current_session_hash())
  WITH CHECK (user_id = current_user_id() OR token_hash = current_session_hash());

-- The SELECT policy for users depends on memberships and is in 002.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY register_self ON users FOR INSERT TO workdesk_app
  WITH CHECK (id = current_user_id());

GRANT EXECUTE ON FUNCTION current_user_id(), current_org_id(), current_lookup_email(), current_session_hash()
  TO workdesk_app;
GRANT SELECT, INSERT ON users TO workdesk_app;
GRANT SELECT, INSERT ON credentials TO workdesk_app;
GRANT UPDATE (password_hash, totp_secret, totp_confirmed_at, totp_last_used_step) ON credentials TO workdesk_app;
GRANT SELECT, INSERT, DELETE ON sessions TO workdesk_app;
GRANT UPDATE (last_seen_at) ON sessions TO workdesk_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits TO workdesk_app;
