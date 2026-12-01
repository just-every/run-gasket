CREATE TABLE gk_checklist_drafts (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES gk_assets(id),
  name TEXT NOT NULL,
  manual_revision_id TEXT NOT NULL REFERENCES gk_document_revisions(id),
  repair_id TEXT NOT NULL REFERENCES gk_work_orders(id),
  repair_version INTEGER NOT NULL,
  evidence_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  published_revision_id TEXT UNIQUE REFERENCES gk_checklist_revisions(id),
  resolution TEXT
);
CREATE INDEX gk_checklist_drafts_asset ON gk_checklist_drafts(asset_id, created_at);
CREATE INDEX gk_checklist_drafts_repair ON gk_checklist_drafts(repair_id);

CREATE TRIGGER gk_checklist_sources_guard BEFORE INSERT ON gk_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='checklist_sources_changed'
BEGIN SELECT RAISE(ABORT,'gasket_guard_checklist_sources_changed'); END;

CREATE TRIGGER gk_checklist_published_guard BEFORE INSERT ON gk_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='checklist_draft_published'
BEGIN SELECT RAISE(ABORT,'gasket_guard_checklist_draft_published'); END;
