CREATE TABLE gk_work_email_preferences (
  member_id TEXT PRIMARY KEY REFERENCES gk_members(id),
  disabled_events TEXT NOT NULL CHECK (json_valid(disabled_events) AND json_type(disabled_events) = 'array'),
  quiet_start TEXT,
  quiet_end TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  CHECK ((quiet_start IS NULL AND quiet_end IS NULL)
    OR (quiet_start IS NOT NULL AND quiet_end IS NOT NULL AND quiet_start <> quiet_end))
);

CREATE TABLE gk_work_email_deliveries (
  id TEXT PRIMARY KEY,
  work_order_id TEXT NOT NULL REFERENCES gk_work_orders(id),
  work_version INTEGER NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('generated', 'assigned', 'reassigned', 'rescheduled', 'returned', 'review_ready')),
  recipient_id TEXT NOT NULL REFERENCES gk_members(id),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN (
    'queued', 'deferred', 'suppressed', 'excluded', 'unconfirmed', 'accepted',
    'rejected', 'rate_limited', 'uncertain', 'failed', 'development'
  )),
  reason TEXT,
  provider TEXT,
  provider_message_id TEXT,
  created_at INTEGER NOT NULL,
  available_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (work_order_id, work_version, event, recipient_id)
);
CREATE INDEX gk_work_email_pending ON gk_work_email_deliveries(available_at, created_at)
  WHERE state IN ('queued', 'deferred');
CREATE INDEX gk_work_email_recipient ON gk_work_email_deliveries(recipient_id, created_at DESC);
