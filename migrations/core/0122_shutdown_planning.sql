CREATE TABLE gk_shutdown_windows (
 id TEXT PRIMARY KEY, label TEXT NOT NULL, starts TEXT NOT NULL, ends TEXT NOT NULL,
 published_by TEXT NOT NULL REFERENCES gk_members(id), published_at INTEGER NOT NULL, CHECK(starts < ends)
);
ALTER TABLE gk_planning_slots ADD COLUMN shutdown_id TEXT REFERENCES gk_shutdown_windows(id);
CREATE INDEX gk_planning_slots_shutdown ON gk_planning_slots(shutdown_id);

CREATE TABLE gk_shutdown_moves (
 id TEXT PRIMARY KEY, shutdown_id TEXT NOT NULL REFERENCES gk_shutdown_windows(id),
 previous_starts TEXT NOT NULL, previous_ends TEXT NOT NULL, starts TEXT NOT NULL, ends TEXT NOT NULL,
 reason TEXT NOT NULL, moved_by TEXT NOT NULL REFERENCES gk_members(id), moved_at INTEGER NOT NULL
);
CREATE INDEX gk_shutdown_moves_window ON gk_shutdown_moves(shutdown_id);
CREATE TABLE gk_shutdown_slot_history (
 move_id TEXT NOT NULL REFERENCES gk_shutdown_moves(id), work_order_id TEXT NOT NULL REFERENCES gk_work_orders(id),
 member_id TEXT NOT NULL REFERENCES gk_members(id), starts TEXT NOT NULL, ends TEXT NOT NULL,
 tools TEXT NOT NULL, PRIMARY KEY(move_id,work_order_id)
);

CREATE TABLE gk_planning_dependencies (
 id TEXT PRIMARY KEY, work_order_id TEXT NOT NULL REFERENCES gk_work_orders(id),
 predecessor_id TEXT REFERENCES gk_work_orders(id), purchase_revision_id TEXT REFERENCES gk_purchase_revisions(id),
 line_index INTEGER, CHECK(predecessor_id IS NULL OR predecessor_id<>work_order_id),
 CHECK((predecessor_id IS NOT NULL AND purchase_revision_id IS NULL AND line_index IS NULL)
    OR (predecessor_id IS NULL AND purchase_revision_id IS NOT NULL AND line_index IS NOT NULL AND line_index>=0))
);
CREATE UNIQUE INDEX gk_planning_predecessors ON gk_planning_dependencies(work_order_id,predecessor_id) WHERE predecessor_id IS NOT NULL;
CREATE UNIQUE INDEX gk_planning_receipts ON gk_planning_dependencies(work_order_id,purchase_revision_id,line_index) WHERE purchase_revision_id IS NOT NULL;
CREATE INDEX gk_planning_dependencies_work ON gk_planning_dependencies(work_order_id);

CREATE TABLE gk_notices_next (
 id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL, work_order_id TEXT REFERENCES gk_work_orders(id), asset_id TEXT REFERENCES gk_assets(id),
 comment_id TEXT REFERENCES gk_comments(id), part_id TEXT REFERENCES gk_parts(id), purchase_order_id TEXT REFERENCES gk_purchase_orders(id),
 kind TEXT NOT NULL CHECK(kind IN ('reminder','overdue','escalation_lead','escalation_supervisor','blocker_missed','declined','mention','expiry','replenishment','agent_query','agent_escalation','shutdown_moved')),
 occasion TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,
 automation_job_id TEXT REFERENCES gk_automation_jobs(id), automation_revision INTEGER, outcome_id TEXT REFERENCES gk_outcome_assessments(id),
 UNIQUE(recipient_id,occasion),
 CHECK((kind='replenishment' AND part_id IS NOT NULL AND purchase_order_id IS NOT NULL AND work_order_id IS NULL AND asset_id IS NULL)
 OR (kind<>'replenishment' AND ((work_order_id IS NULL)<>(asset_id IS NULL))))
);
INSERT INTO gk_notices_next SELECT * FROM gk_notices;
DROP TABLE gk_notices;
ALTER TABLE gk_notices_next RENAME TO gk_notices;
CREATE INDEX gk_notices_recipient ON gk_notices(recipient_id,created_at);
