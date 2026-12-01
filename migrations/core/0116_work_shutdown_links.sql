-- Releasing a slot must not release the work's shutdown requirement.
CREATE TABLE gk_work_shutdowns (
 work_order_id TEXT PRIMARY KEY REFERENCES gk_work_orders(id),
 shutdown_id TEXT NOT NULL REFERENCES gk_shutdown_windows(id)
);
INSERT INTO gk_work_shutdowns(work_order_id,shutdown_id)
 SELECT work_order_id,shutdown_id FROM gk_planning_slots WHERE shutdown_id IS NOT NULL;
-- A shutdown move released these slots before independent links existed.
INSERT INTO gk_work_shutdowns(work_order_id,shutdown_id)
 SELECT work_order_id,shutdown_id FROM (
   SELECT h.work_order_id,m.shutdown_id,
     ROW_NUMBER() OVER (PARTITION BY h.work_order_id ORDER BY m.moved_at DESC,m.rowid DESC) AS latest
   FROM gk_shutdown_slot_history h JOIN gk_shutdown_moves m ON m.id=h.move_id
   WHERE NOT EXISTS (SELECT 1 FROM gk_planning_slots s WHERE s.work_order_id=h.work_order_id)
 ) WHERE latest=1;
CREATE INDEX gk_planning_dependency_successors ON gk_planning_dependencies(predecessor_id) WHERE predecessor_id IS NOT NULL;
