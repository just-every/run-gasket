-- UpKeep and ordinary spreadsheets can use the same source ID independently.
-- Recover the provider for earlier rows from their existing import provenance.
CREATE TABLE gk_spreadsheet_rows_next (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_json TEXT NOT NULL,
  import_revision TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'spreadsheet' CHECK (provider IN ('spreadsheet', 'upkeep')),
  UNIQUE(provider, kind, source_id)
);

WITH upkeep AS (
  SELECT DISTINCT p.target_id, p.target_kind
  FROM ik_jobs j JOIN ik_provenance p ON p.job_id = j.id AND p.reversed = 0
  WHERE j.destination = 'generic-register' AND j.namespace = 'upkeep'
)
INSERT INTO gk_spreadsheet_rows_next(id, kind, source_id, source_json, import_revision, provider)
SELECT r.id, r.kind, r.source_id, r.source_json, r.import_revision,
  CASE WHEN upkeep.target_id IS NULL THEN 'spreadsheet' ELSE 'upkeep' END
FROM gk_spreadsheet_rows r
LEFT JOIN upkeep ON upkeep.target_id = r.id AND upkeep.target_kind = r.kind;

DROP TABLE gk_spreadsheet_rows;
ALTER TABLE gk_spreadsheet_rows_next RENAME TO gk_spreadsheet_rows;

CREATE UNIQUE INDEX gk_spreadsheet_upkeep_asset_source ON gk_spreadsheet_rows(source_id)
  WHERE kind = 'upkeep-assets' OR (provider = 'upkeep' AND kind = 'assets');
