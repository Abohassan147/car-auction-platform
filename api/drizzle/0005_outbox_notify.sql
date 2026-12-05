-- Wakes the outbox publisher the moment a transaction that wrote events commits, so
-- a bid reaches the watching browsers without waiting for a polling interval.
-- One notification per statement: several rows inserted together wake it once.
CREATE FUNCTION outbox_notify() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('outbox_new', '');
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER outbox_notify_insert
  AFTER INSERT ON outbox
  FOR EACH STATEMENT EXECUTE FUNCTION outbox_notify();
