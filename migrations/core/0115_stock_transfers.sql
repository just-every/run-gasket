CREATE TABLE gk_stock_transfers (
  id TEXT PRIMARY KEY,
  part_id TEXT NOT NULL REFERENCES gk_parts(id),
  sender_room TEXT NOT NULL CHECK(sender_room IN ('main', 'secondary')),
  receiver_room TEXT NOT NULL CHECK(receiver_room IN ('main', 'secondary') AND receiver_room <> sender_room),
  quantity_milli INTEGER NOT NULL CHECK(quantity_milli > 0),
  requested_by TEXT NOT NULL REFERENCES gk_members(id),
  requested_at INTEGER NOT NULL
);
CREATE INDEX gk_stock_transfers_part ON gk_stock_transfers(part_id);

-- Keep the existing stock sequence and its count/replay fences. Transfer rows
-- use the opening storage kind and expose their own movement kind in the view.
ALTER TABLE gk_part_moves ADD COLUMN storeroom TEXT NOT NULL DEFAULT 'main' CHECK(storeroom IN ('main', 'secondary'));
ALTER TABLE gk_part_moves ADD COLUMN transfer_kind TEXT CHECK(transfer_kind IS NULL OR
  (kind = 'opening' AND origin = 'native' AND value_cents IS NOT NULL AND
   ((transfer_kind = 'transfer_out' AND quantity_milli < 0 AND value_cents <= 0) OR
    (transfer_kind = 'transfer_in' AND quantity_milli > 0 AND value_cents >= 0))));

CREATE TABLE gk_stock_transfer_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id TEXT NOT NULL REFERENCES gk_stock_transfers(id),
  kind TEXT NOT NULL CHECK(kind IN ('approve', 'dispatch', 'receive', 'loss')),
  quantity_milli INTEGER NOT NULL,
  value_cents INTEGER NOT NULL CHECK(value_cents >= 0),
  identity TEXT,
  reason TEXT,
  actor TEXT NOT NULL REFERENCES gk_members(id),
  at INTEGER NOT NULL,
  move_id TEXT UNIQUE REFERENCES gk_part_moves(id),
  UNIQUE(transfer_id, identity),
  CHECK((kind = 'approve' AND quantity_milli = 0 AND value_cents = 0) OR (kind <> 'approve' AND quantity_milli > 0)),
  CHECK((kind IN ('receive', 'loss')) = (identity IS NOT NULL)),
  CHECK((kind = 'loss') = (reason IS NOT NULL)),
  CHECK((kind IN ('dispatch', 'receive')) = (move_id IS NOT NULL))
);
CREATE INDEX gk_stock_transfer_events_transfer ON gk_stock_transfer_events(transfer_id, seq);
CREATE UNIQUE INDEX gk_stock_transfer_one_step ON gk_stock_transfer_events(transfer_id, kind) WHERE kind IN ('approve', 'dispatch');
CREATE TRIGGER gk_stock_transfers_update BEFORE UPDATE ON gk_stock_transfers BEGIN SELECT RAISE(ABORT, 'gasket_immutable'); END;
CREATE TRIGGER gk_stock_transfers_delete BEFORE DELETE ON gk_stock_transfers BEGIN SELECT RAISE(ABORT, 'gasket_immutable'); END;
CREATE TRIGGER gk_stock_transfer_events_update BEFORE UPDATE ON gk_stock_transfer_events BEGIN SELECT RAISE(ABORT, 'gasket_immutable'); END;
CREATE TRIGGER gk_stock_transfer_events_delete BEFORE DELETE ON gk_stock_transfer_events BEGIN SELECT RAISE(ABORT, 'gasket_immutable'); END;

DROP VIEW gk_stock_moves;
CREATE VIEW gk_stock_moves AS
SELECT t.seq, t.id, COALESCE(c.canonical_id, t.part_id) AS part_id,
  CASE WHEN d.move_id IS NOT NULL THEN 'quarantine' ELSE COALESCE(t.transfer_kind, t.kind) END AS kind,
  t.quantity_milli, t.counted_milli, t.work_order_id, t.note, t.actor, t.at, t.origin, t.value_cents, t.unit_price_cents,
  t.freight_cents, t.tax_cents, t.reason, t.count_line_id, t.receipt_line_id, t.receipt_event, t.catalog_item_id,
  t.part_id AS source_part_id, t.storeroom
FROM gk_part_moves t LEFT JOIN gk_part_canonical c ON c.part_id = t.part_id
LEFT JOIN gk_work_quarantine_dispositions d ON d.move_id = t.id
UNION ALL
SELECT t.seq, 'quarantine:' || t.id, COALESCE(c.canonical_id, t.part_id), 'quarantine', -t.quantity_milli,
  NULL, NULL, q.reason, t.actor, t.at, t.origin, -t.value_cents, NULL, NULL, NULL, 'damaged', NULL, NULL, NULL, NULL,
  t.part_id, t.storeroom
FROM gk_part_moves t JOIN gk_work_return_quarantine q ON q.return_id = t.id LEFT JOIN gk_part_canonical c ON c.part_id = t.part_id;
