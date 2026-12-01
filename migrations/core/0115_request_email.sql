-- One outcome per relay message within this installation. Rejections retain a
-- reference and reason without collecting sender addresses, subjects or bodies.
CREATE TABLE gk_request_email_deliveries (
  delivery_key TEXT PRIMARY KEY NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  request_id TEXT UNIQUE REFERENCES gk_requests(id),
  rejection TEXT,
  received_at INTEGER NOT NULL,
  CHECK ((request_id IS NULL) <> (rejection IS NULL))
);
CREATE INDEX gk_request_email_rejections ON gk_request_email_deliveries(received_at DESC, reference)
  WHERE rejection IS NOT NULL;
