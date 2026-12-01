CREATE TABLE gk_offline_downloads (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES gk_offline_devices(id) ON DELETE CASCADE,
  work_order_id TEXT NOT NULL REFERENCES gk_work_orders(id) ON DELETE CASCADE,
  work_version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  receipt_hash TEXT,
  accepted_version INTEGER
);

CREATE INDEX gk_offline_downloads_device ON gk_offline_downloads(device_id, expires_at);
CREATE INDEX gk_offline_downloads_work ON gk_offline_downloads(work_order_id);
