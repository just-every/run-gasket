-- Preserve the accounting date even when the installation changes time zones.
ALTER TABLE gk_receipt_events ADD COLUMN returned_on TEXT;
