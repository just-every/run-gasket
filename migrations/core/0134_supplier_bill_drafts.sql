CREATE TABLE gk_supplier_bill_drafts (
  id TEXT PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES gk_suppliers(id),
  purchase_revision_id TEXT REFERENCES gk_purchase_revisions(id),
  invoice_reference TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  source_name TEXT,
  source_sha256 TEXT,
  source_bytes BLOB,
  created_by TEXT NOT NULL REFERENCES gk_members(id),
  created_at INTEGER NOT NULL,
  CHECK ((source_name IS NULL) = (source_sha256 IS NULL) AND (source_name IS NULL) = (source_bytes IS NULL)),
  UNIQUE (supplier_id, invoice_reference COLLATE NOCASE)
);
