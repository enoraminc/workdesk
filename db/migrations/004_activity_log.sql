-- Append-only activity log.
--
-- Entries are written by triggers, so a change and its entry are always in the
-- same transaction and no code path can forget one. The app role may only read:
-- it has no INSERT, UPDATE or DELETE here, so it cannot forge or alter history.

CREATE TABLE activity (
  org_id      uuid NOT NULL,
  id          bigint GENERATED ALWAYS AS IDENTITY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid NOT NULL,
  action      text NOT NULL,
  subject_id  uuid NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, actor_id) REFERENCES memberships (org_id, user_id)
);

ALTER TABLE activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity FORCE ROW LEVEL SECURITY;

CREATE POLICY read_as_owner ON activity FOR SELECT TO workdesk_app
  USING (org_id = current_org_id() AND (SELECT active_role()) = 'owner');
CREATE POLICY definer_appends ON activity FOR INSERT TO workdesk_owner
  WITH CHECK (org_id = current_org_id() AND actor_id = current_user_id());

GRANT SELECT ON activity TO workdesk_app;

-- Stops everyone, table owner and superuser included, short of someone who
-- first drops this trigger.
CREATE FUNCTION refuse_activity_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION 'the activity log is append-only' USING ERRCODE = 'WD004';
END
$$;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON activity
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_activity_change();


CREATE FUNCTION log_activity(action text, subject_id uuid, detail jsonb) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = workdesk, pg_temp
  AS $$
    INSERT INTO workdesk.activity (org_id, actor_id, action, subject_id, detail)
    VALUES (workdesk.current_org_id(), workdesk.current_user_id(), $1, $2, $3)
  $$;
-- Only the trigger functions below, which run as the owner, may call it.
REVOKE EXECUTE ON FUNCTION log_activity(text, uuid, jsonb) FROM PUBLIC;

-- Creating an organization also makes its creator the first owner. The app role
-- has no other way to add itself to an organization.
CREATE FUNCTION after_organization_created() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = workdesk, pg_temp
  AS $$
BEGIN
  INSERT INTO memberships (org_id, user_id, role) VALUES (NEW.id, current_user_id(), 'owner');
  PERFORM log_activity('organization.created', NEW.id, jsonb_build_object('name', NEW.name));
  RETURN NULL;
END
$$;
CREATE TRIGGER after_created AFTER INSERT ON organizations
  FOR EACH ROW EXECUTE FUNCTION after_organization_created();

CREATE FUNCTION after_membership_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = workdesk, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The first owner is covered by organization.created.
    IF NEW.user_id <> current_user_id() THEN
      PERFORM log_activity('member.added', NEW.user_id, jsonb_build_object('role', NEW.role));
    END IF;
    RETURN NULL;
  END IF;
  IF NEW.role <> OLD.role THEN
    PERFORM log_activity('member.role_changed', NEW.user_id,
      jsonb_build_object('from', OLD.role, 'to', NEW.role));
  END IF;
  IF NEW.active <> OLD.active THEN
    PERFORM log_activity(CASE WHEN NEW.active THEN 'member.restored' ELSE 'member.removed' END,
      NEW.user_id, '{}');
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER after_changed AFTER INSERT OR UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION after_membership_changed();

CREATE FUNCTION after_work_order_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = workdesk, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM log_activity('work_order.created', NEW.id,
      jsonb_build_object('number', NEW.number, 'title', NEW.title, 'assignee', NEW.assignee_id));
    RETURN NULL;
  END IF;
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
    PERFORM log_activity('work_order.assigned', NEW.id,
      jsonb_build_object('number', NEW.number, 'from', OLD.assignee_id, 'to', NEW.assignee_id));
  END IF;
  IF NEW.status <> OLD.status THEN
    PERFORM log_activity('work_order.status_changed', NEW.id,
      jsonb_build_object('number', NEW.number, 'from', OLD.status, 'to', NEW.status));
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER after_changed AFTER INSERT OR UPDATE ON work_orders
  FOR EACH ROW EXECUTE FUNCTION after_work_order_changed();

CREATE FUNCTION after_note_added() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = workdesk, pg_temp
  AS $$
BEGIN
  -- The note's text stays out of the log. The number is looked up by the app.
  PERFORM log_activity('note.added', NEW.work_order_id, jsonb_build_object('note', NEW.id));
  RETURN NULL;
END
$$;
CREATE TRIGGER after_added AFTER INSERT ON notes
  FOR EACH ROW EXECUTE FUNCTION after_note_added();
