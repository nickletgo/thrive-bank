-- INSERT-only capture shares the domain transaction and its Household lock.
-- Retried commands never insert another domain record, including after retention.
-- No historic Ledger data is backfilled into the pilot event stream.
CREATE FUNCTION capture_ledger_product_event() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type IN (
    'STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED',
    'REDEMPTION_CANCELLED', 'PURCHASE_CONTRIBUTION', 'CORRECTION',
    'ERROR_ACKNOWLEDGMENT'
  ) THEN
    INSERT INTO product_event (household_id, type, outcome, occurred_at)
    VALUES (NEW.household_id, NEW.type, 'ACCEPTED', NEW.accepted_at);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_product_event_insert
AFTER INSERT ON ledger_entry
FOR EACH ROW EXECUTE FUNCTION capture_ledger_product_event();
--> statement-breakpoint
CREATE FUNCTION capture_bank_day_product_event() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO product_event (household_id, type, outcome, occurred_at)
  VALUES (NEW.household_id, 'BANK_DAY_COMPLETED', 'ACCEPTED', NEW.completed_at);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bank_day_product_event_insert
AFTER INSERT ON bank_day_completion
FOR EACH ROW EXECUTE FUNCTION capture_bank_day_product_event();