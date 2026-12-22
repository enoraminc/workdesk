CREATE TABLE organizations (
  id                 uuid PRIMARY KEY,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  next_order_number  integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  org_id      uuid NOT NULL REFERENCES organizations (id),
  user_id     uuid NOT NULL REFERENCES users (id),
  role        text NOT NULL CHECK (role IN ('owner', 'manager', 'technician')),
  -- Removing a member keeps the row, so old notes and log entries still
  -- resolve to a name. An inactive member has no access.
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX memberships_user_id ON memberships (user_id);


-- The heart of tenant isolation. The app says which user and organization a
-- transaction is for; this function checks that claim against memberships.
-- Every tenant policy calls it, so a wrong app.org_id yields no rows.
--
-- It runs as workdesk_owner because a policy on memberships cannot itself query
-- memberships (infinite recursion). The owner is not exempt from row-level
-- security either: its only SELECT policy, below, shows the current user's own
-- memberships and nothing more.
CREATE FUNCTION active_role() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = workdesk, pg_temp
  AS $$
    SELECT role FROM workdesk.memberships
    WHERE org_id = workdesk.current_org_id()
      AND user_id = workdesk.current_user_id()
      AND active
  $$;
GRANT EXECUTE ON FUNCTION active_role() TO workdesk_app;


ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

CREATE POLICY definer_reads_own ON memberships FOR SELECT TO workdesk_owner
  USING (user_id = current_user_id());
CREATE POLICY definer_adds_first_owner ON memberships FOR INSERT TO workdesk_owner
  WITH CHECK (org_id = current_org_id() AND user_id = current_user_id() AND role = 'owner');

CREATE POLICY read_own ON memberships FOR SELECT TO workdesk_app
  USING (user_id = current_user_id());
CREATE POLICY read_colleagues ON memberships FOR SELECT TO workdesk_app
  USING (org_id = current_org_id() AND (SELECT active_role()) IS NOT NULL);
CREATE POLICY owner_adds ON memberships FOR INSERT TO workdesk_app
  WITH CHECK (org_id = current_org_id() AND (SELECT active_role()) = 'owner');
CREATE POLICY owner_changes ON memberships FOR UPDATE TO workdesk_app
  USING (org_id = current_org_id() AND (SELECT active_role()) = 'owner')
  WITH CHECK (org_id = current_org_id() AND (SELECT active_role()) = 'owner');

-- Anyone may end their own membership, and change nothing else about it.
-- guard_membership_change in 003 makes sure the role stays as it was.
CREATE POLICY leave ON memberships FOR UPDATE TO workdesk_app
  USING (org_id = current_org_id() AND user_id = current_user_id() AND (SELECT active_role()) IS NOT NULL)
  WITH CHECK (org_id = current_org_id() AND user_id = current_user_id() AND NOT active);


ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;

-- A user may list the organizations they belong to before choosing one, so this
-- policy follows memberships rather than current_org_id().
CREATE POLICY read_where_member ON organizations FOR SELECT TO workdesk_app
  USING (EXISTS (
    SELECT FROM memberships m
    WHERE m.org_id = organizations.id AND m.user_id = current_user_id() AND m.active
  ));
CREATE POLICY create_new ON organizations FOR INSERT TO workdesk_app
  WITH CHECK (id = current_org_id() AND current_user_id() IS NOT NULL);
CREATE POLICY take_order_number ON organizations FOR UPDATE TO workdesk_app
  USING (id = current_org_id() AND (SELECT active_role()) IN ('owner', 'manager'))
  WITH CHECK (id = current_org_id());


CREATE POLICY read_self_colleagues_or_lookup ON users FOR SELECT TO workdesk_app
  USING (
    id = current_user_id()
    OR email = current_lookup_email()
    OR EXISTS (
      SELECT FROM memberships m
      WHERE m.user_id = users.id AND m.org_id = current_org_id()
    )
  );

GRANT SELECT, INSERT ON organizations, memberships TO workdesk_app;
GRANT UPDATE (next_order_number) ON organizations TO workdesk_app;
GRANT UPDATE (role, active) ON memberships TO workdesk_app;
