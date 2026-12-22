-- Run once per database by an administrator, before any migration.
--
-- Two roles, and neither can bypass row-level security:
--   workdesk_owner  owns the tables. Migrations run as this role.
--   workdesk_app    is what the web app runs as. It owns nothing.
--
-- workdesk_app is created without a login. For a real server, give it one:
--   ALTER ROLE workdesk_app LOGIN PASSWORD '...';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'workdesk_owner') THEN
    CREATE ROLE workdesk_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'workdesk_app') THEN
    CREATE ROLE workdesk_app NOLOGIN;
  END IF;
END
$$;

-- Lets a non-superuser administrator SET ROLE to the owner.
GRANT workdesk_owner TO CURRENT_USER;

CREATE SCHEMA IF NOT EXISTS workdesk AUTHORIZATION workdesk_owner;
GRANT USAGE ON SCHEMA workdesk TO workdesk_app;

-- Postgres lets everyone call a new function unless told otherwise. Here that
-- would let the app attach the owner's trigger functions to a table of its own.
-- So functions start closed, and each one the app needs is granted by name.
ALTER DEFAULT PRIVILEGES FOR ROLE workdesk_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- For the same reason the app gets no temporary tables.
DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END
$$;
