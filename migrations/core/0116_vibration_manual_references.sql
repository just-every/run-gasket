-- AGENT-001: a lead can pin the OEM manual revision and section used to set a watch.
ALTER TABLE gk_vibration_watches ADD COLUMN manual_revision_id TEXT REFERENCES gk_document_revisions(id);
ALTER TABLE gk_vibration_watches ADD COLUMN manual_section TEXT
  CHECK ((manual_revision_id IS NULL) = (manual_section IS NULL));
