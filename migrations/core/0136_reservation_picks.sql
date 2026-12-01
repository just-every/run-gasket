-- Keep each work reservation's receipt sources alongside the existing part hold.
CREATE TABLE gk_reservation_picks (
 reservation_id TEXT NOT NULL REFERENCES gk_reservations(id) ON DELETE CASCADE,
 receipt_line_id TEXT NOT NULL REFERENCES gk_receipt_lines(id),
 quantity_milli INTEGER NOT NULL CHECK(quantity_milli > 0),
 after_move_seq INTEGER NOT NULL,
 PRIMARY KEY(reservation_id,receipt_line_id)
);
CREATE INDEX gk_reservation_picks_source ON gk_reservation_picks(receipt_line_id);

-- Only issues taken against this source after allocation fill the pick. A usable
-- return to that source restores the pick, while a damaged return replenishes neither.
CREATE VIEW gk_open_reservation_picks AS
SELECT a.reservation_id,a.receipt_line_id,r.work_order_id,
 MAX(0, a.quantity_milli + (
  SELECT COALESCE(SUM(m.quantity_milli),0)
  FROM gk_controlled_moves c JOIN gk_part_moves m ON m.id=c.move_id
  LEFT JOIN gk_part_moves issued ON issued.id=c.source_issue
  LEFT JOIN gk_work_return_quarantine q ON q.return_id=m.id
  WHERE c.receipt_line_id=a.receipt_line_id AND m.work_order_id=r.work_order_id
   AND ((m.kind='issue' AND m.seq>a.after_move_seq)
     OR (m.kind='return' AND issued.seq>a.after_move_seq AND q.return_id IS NULL))
 )) AS remaining_milli
FROM gk_reservation_picks a JOIN gk_reservations r ON r.id=a.reservation_id
WHERE r.released_at IS NULL;

DROP TRIGGER gk_guard_other;
CREATE TRIGGER gk_guard_available BEFORE INSERT ON gk_guard WHEN NEW.ok IS NOT 1 AND NEW.code='insufficient_available'
BEGIN SELECT RAISE(ABORT,'gasket_guard_insufficient_available'); END;
CREATE TRIGGER gk_guard_source_stock BEFORE INSERT ON gk_guard WHEN NEW.ok IS NOT 1 AND NEW.code='source_stock_unavailable'
BEGIN SELECT RAISE(ABORT,'gasket_guard_source_stock_unavailable'); END;
-- Keep named refusals from the other migrations even when this trigger runs first.
CREATE TRIGGER gk_guard_other BEFORE INSERT ON gk_guard WHEN NEW.ok IS NOT 1 AND NEW.code NOT IN
 ('stale','insufficient_stock','return_exceeds_issue','insufficient_available','source_stock_unavailable',
  'supplier_inactive','automation_changed','intake_rate_limited','portal_changed','label_retired','retention_hold',
  'contractor_recipient_is_member','external_repair_exists','external_repair_requires_acceptance','invoice_already_recorded',
  'checklist_sources_changed','checklist_draft_published')
BEGIN SELECT RAISE(ABORT,'gasket_guard_failed'); END;
