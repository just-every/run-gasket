-- BUY-005: immutable invoices and discrepancy approvals. Credits use the
-- immutable supplier return event as their identity and the bill for valuation.
ALTER TABLE gk_receipt_events ADD COLUMN inspection_identity TEXT;
CREATE UNIQUE INDEX gk_receipt_inspection_identity ON gk_receipt_events(receipt_line_id,inspection_identity);

CREATE TABLE gk_supplier_bills (
 id TEXT PRIMARY KEY,
 receipt_id TEXT NOT NULL UNIQUE REFERENCES gk_receipts(id),
 supplier_id TEXT NOT NULL REFERENCES gk_suppliers(id),
 invoice_number TEXT NOT NULL COLLATE NOCASE,
 invoice_date TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
 has_discrepancies INTEGER NOT NULL CHECK(has_discrepancies IN (0,1)),
 created_by TEXT NOT NULL REFERENCES gk_members(id),
 created_at INTEGER NOT NULL,
 UNIQUE(supplier_id,invoice_number)
);
CREATE TABLE gk_supplier_bill_approvals (
 bill_id TEXT PRIMARY KEY REFERENCES gk_supplier_bills(id),
 approved_by TEXT NOT NULL REFERENCES gk_members(id),
 approved_at INTEGER NOT NULL,
 reason TEXT NOT NULL CHECK(length(trim(reason))>0)
);
CREATE TRIGGER gk_supplier_bill_update BEFORE UPDATE ON gk_supplier_bills BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;
CREATE TRIGGER gk_supplier_bill_delete BEFORE DELETE ON gk_supplier_bills BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;
CREATE TRIGGER gk_supplier_bill_approval_update BEFORE UPDATE ON gk_supplier_bill_approvals BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;
CREATE TRIGGER gk_supplier_bill_approval_delete BEFORE DELETE ON gk_supplier_bill_approvals BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;
