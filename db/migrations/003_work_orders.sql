-- Every reference between tenant tables includes org_id. A work order cannot
-- point at a member of another organization, and a note cannot point at another
-- organization's work order, even if the app asks for it.

CREATE TABLE work_orders (
  org_id       uuid NOT NULL REFERENCES organizations (id),
  id           uuid NOT NULL,
  number       integer NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  location     text NOT NULL DEFAULT '' CHECK (length(location) <= 160),
  priority     text NOT NULL CHECK (priority IN ('low', 'normal', 'urgent')),
  status       text NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'in_progress', 'on_hold', 'done', 'cancelled')),
  due_on       date,
  assignee_id  uuid,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, number),
  FOREIGN KEY (org_id, assignee_id) REFERENCES memberships (org_id, user_id),
  FOREIGN KEY (org_id, created_by) REFERENCES memberships (org_id, user_id),
  CONSTRAINT started_work_has_assignee
    CHECK (assignee_id IS NOT NULL OR status IN ('open', 'cancelled'))
);
CREATE INDEX work_orders_status ON work_orders (org_id, status);
CREATE INDEX work_orders_assignee ON work_orders (org_id, assignee_id);

CREATE TABLE notes (
  org_id         uuid NOT NULL,
  id             uuid NOT NULL,
  work_order_id  uuid NOT NULL,
  author_id      uuid NOT NULL,
  body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, work_order_id) REFERENCES work_orders (org_id, id),
  FOREIGN KEY (org_id, author_id) REFERENCES memberships (org_id, user_id)
);
CREATE INDEX notes_work_order ON notes (org_id, work_order_id, created_at);


-- Owners and managers see and change every work order in their organization.
-- Technicians see and change only the ones assigned to them. Which status can
-- follow which is a business rule and lives in src/domain/status.ts.
ALTER TABLE work_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY read_by_role ON work_orders FOR SELECT TO workdesk_app
  USING (
    org_id = current_org_id()
    AND ((SELECT active_role()) IN ('owner', 'manager')
         OR ((SELECT active_role()) = 'technician' AND assignee_id = current_user_id()))
  );
CREATE POLICY create_as_manager ON work_orders FOR INSERT TO workdesk_app
  WITH CHECK (
    org_id = current_org_id()
    AND created_by = current_user_id()
    AND (SELECT active_role()) IN ('owner', 'manager')
  );
CREATE POLICY change_by_role ON work_orders FOR UPDATE TO workdesk_app
  USING (
    org_id = current_org_id()
    AND ((SELECT active_role()) IN ('owner', 'manager')
         OR ((SELECT active_role()) = 'technician' AND assignee_id = current_user_id()))
  )
  WITH CHECK (
    org_id = current_org_id()
    AND ((SELECT active_role()) IN ('owner', 'manager')
         OR ((SELECT active_role()) = 'technician' AND assignee_id = current_user_id()))
  );

-- A note is visible, and can be added, exactly where its work order is visible:
-- the subquery is itself filtered by the policies above.
ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE notes FORCE ROW LEVEL SECURITY;

CREATE POLICY read_with_work_order ON notes FOR SELECT TO workdesk_app
  USING (
    org_id = current_org_id()
    AND EXISTS (SELECT FROM work_orders w WHERE w.org_id = notes.org_id AND w.id = notes.work_order_id)
  );
CREATE POLICY add_to_visible_work_order ON notes FOR INSERT TO workdesk_app
  WITH CHECK (
    org_id = current_org_id()
    AND author_id = current_user_id()
    AND EXISTS (SELECT FROM work_orders w WHERE w.org_id = notes.org_id AND w.id = notes.work_order_id)
  );

GRANT SELECT, INSERT ON work_orders, notes TO workdesk_app;
GRANT UPDATE (status, assignee_id, updated_at) ON work_orders TO workdesk_app;


-- Membership rules that must hold even when two requests race.
--
-- Both triggers first take the same per-organization lock. While waiting for it,
-- the caller may have lost the role that the policies saw when the statement
-- began, and with it the view of the rows checked below. So each trigger looks
-- the role up again once it has the lock.
-- The app maps these error codes to messages in src/server/errors.ts.

CREATE FUNCTION lock_membership(org uuid) RETURNS void
  LANGUAGE sql
  AS $$ SELECT pg_advisory_xact_lock(hashtextextended('workdesk.membership:' || org::text, 0)) $$;
GRANT EXECUTE ON FUNCTION lock_membership(uuid) TO workdesk_app;

CREATE FUNCTION guard_membership_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = workdesk, pg_temp
  AS $$
DECLARE
  caller_role text;
  leaving boolean := OLD.user_id = current_user_id() AND NOT NEW.active AND NEW.role = OLD.role;
BEGIN
  PERFORM lock_membership(OLD.org_id);
  caller_role := active_role();
  IF caller_role IS NULL OR (caller_role <> 'owner' AND NOT leaving) THEN
    RAISE EXCEPTION 'only an owner may change memberships' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD.active AND OLD.role = 'owner' AND NOT (NEW.active AND NEW.role = 'owner')
     AND NOT EXISTS (
       SELECT FROM memberships m
       WHERE m.org_id = OLD.org_id AND m.user_id <> OLD.user_id AND m.role = 'owner' AND m.active
     )
  THEN
    RAISE EXCEPTION 'an organization needs at least one owner' USING ERRCODE = 'WD001';
  END IF;

  IF OLD.active AND NOT NEW.active AND EXISTS (
       SELECT FROM work_orders w
       WHERE w.org_id = OLD.org_id AND w.assignee_id = OLD.user_id
         AND w.status NOT IN ('done', 'cancelled')
     )
  THEN
    RAISE EXCEPTION 'member still has unfinished work orders' USING ERRCODE = 'WD002';
  END IF;

  RETURN NEW;
END
$$;
CREATE TRIGGER guard_membership_change BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION guard_membership_change();

-- Also runs on status changes, because reopening finished work makes its old
-- assignee responsible again.
CREATE FUNCTION guard_assignee() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = workdesk, pg_temp
  AS $$
DECLARE
  caller_role text;
BEGIN
  PERFORM lock_membership(NEW.org_id);
  caller_role := active_role();
  IF caller_role IS NULL
     OR (caller_role = 'technician' AND NEW.assignee_id IS DISTINCT FROM current_user_id())
  THEN
    RAISE EXCEPTION 'not allowed to change this work order' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.status NOT IN ('done', 'cancelled') AND EXISTS (
       SELECT FROM memberships m
       WHERE m.org_id = NEW.org_id AND m.user_id = NEW.assignee_id AND NOT m.active
     )
  THEN
    RAISE EXCEPTION 'assignee is no longer a member' USING ERRCODE = 'WD003';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_assignee BEFORE INSERT OR UPDATE OF assignee_id, status ON work_orders
  FOR EACH ROW EXECUTE FUNCTION guard_assignee();
