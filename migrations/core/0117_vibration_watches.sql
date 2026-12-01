-- AGENT-001: one named feed and one active warning episode per watched gauge.
CREATE TABLE gk_vibration_watches (
  meter_id TEXT PRIMARY KEY REFERENCES gk_meters(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  warning_value TEXT NOT NULL,
  alarm_value TEXT NOT NULL,
  max_gap_minutes INTEGER NOT NULL CHECK (max_gap_minutes BETWEEN 1 AND 1440),
  lead_id TEXT NOT NULL REFERENCES gk_members(id),
  revision INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  proposal_id TEXT REFERENCES gk_proposals(id),
  warned_on TEXT,
  CHECK ((proposal_id IS NULL) = (warned_on IS NULL))
);
CREATE INDEX gk_readings_vibration_feed ON gk_readings(meter_id, source, taken_on)
  WHERE provenance = 'feed';
