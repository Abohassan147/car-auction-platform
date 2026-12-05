-- bid_events is the audit trail for every bid attempt. Refuse edits and deletes at the
-- database level so application bugs (or a compromised admin account) cannot rewrite it.
CREATE FUNCTION bid_events_refuse_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'bid_events is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER bid_events_append_only
  BEFORE UPDATE OR DELETE ON bid_events
  FOR EACH ROW EXECUTE FUNCTION bid_events_refuse_change();
--> statement-breakpoint
INSERT INTO system_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
