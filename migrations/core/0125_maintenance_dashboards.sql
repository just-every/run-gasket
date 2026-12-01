CREATE TABLE gk_maintenance_dashboards (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES gk_sites(id) CHECK (site_id = 'primary'),
  owner_id TEXT NOT NULL REFERENCES gk_members(id),
  name TEXT NOT NULL,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL CHECK (to_day >= from_day),
  created_at INTEGER NOT NULL
);
CREATE INDEX gk_maintenance_dashboards_owner ON gk_maintenance_dashboards(site_id, owner_id, created_at DESC);
