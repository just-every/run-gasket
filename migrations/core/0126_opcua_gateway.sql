CREATE TABLE gk_opcua_mappings (
  id TEXT PRIMARY KEY,
  meter_id TEXT NOT NULL UNIQUE REFERENCES gk_meters(id),
  node_id TEXT NOT NULL,
  certificate_sha256 TEXT NOT NULL,
  token_sha256 TEXT UNIQUE,
  stale_after_seconds INTEGER NOT NULL CHECK (stale_after_seconds BETWEEN 5 AND 86400),
  configured_by TEXT NOT NULL REFERENCES gk_members(id),
  last_observed_at INTEGER,
  last_source_at INTEGER,
  last_value TEXT,
  last_quality TEXT CHECK (last_quality IN ('good', 'suspect', 'stale')),
  disconnected INTEGER NOT NULL DEFAULT 0 CHECK (disconnected IN (0, 1))
);

ALTER TABLE gk_readings ADD COLUMN source_at INTEGER;
ALTER TABLE gk_readings ADD COLUMN source_status INTEGER;
ALTER TABLE gk_schedules ADD COLUMN trigger_fired_source_at INTEGER;
