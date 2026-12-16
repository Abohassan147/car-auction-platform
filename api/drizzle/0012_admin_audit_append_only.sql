-- admin_audit_log records what administrators did. Like bid_events, it is refused
-- edits and deletes at the database level, so an administrator account (or a bug)
-- cannot rewrite the record of its own actions.
CREATE FUNCTION admin_audit_log_refuse_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER admin_audit_log_append_only
  BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION admin_audit_log_refuse_change();
