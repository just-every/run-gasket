CREATE TABLE gk_offline_devices (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES gk_members(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  proof_hash TEXT NOT NULL,
  enrolled_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX gk_offline_devices_member ON gk_offline_devices(member_id, enrolled_at);
