-- An approved repair draft can create at most one requisition per batch.
CREATE TABLE gk_repair_requisitions (
  proposal_id TEXT NOT NULL REFERENCES gk_repair_proposals(id),
  batch INTEGER NOT NULL CHECK(batch >= 1),
  requisition_id TEXT NOT NULL UNIQUE REFERENCES gk_requisitions(id),
  PRIMARY KEY (proposal_id, batch)
);
