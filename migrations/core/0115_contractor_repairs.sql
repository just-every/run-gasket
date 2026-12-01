-- BUY-007: the approved scope, temporary job access and retained submissions.
CREATE TABLE gk_contractor_repairs (
  id TEXT PRIMARY KEY,
  work_order_id TEXT NOT NULL UNIQUE REFERENCES gk_work_orders(id),
  supplier_id TEXT NOT NULL REFERENCES gk_suppliers(id),
  contractor TEXT NOT NULL,
  recipient TEXT NOT NULL,
  quote_reference TEXT NOT NULL,
  quoted_cents INTEGER NOT NULL CHECK(quoted_cents > 0),
  scope TEXT NOT NULL,
  terms TEXT NOT NULL,
  qualification_until INTEGER NOT NULL,
  insurance_until INTEGER NOT NULL,
  access_starts INTEGER NOT NULL,
  access_ends INTEGER NOT NULL CHECK(access_ends > access_starts),
  approved_by TEXT NOT NULL REFERENCES gk_members(id),
  approved_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('approved','submitted','returned','accepted')) DEFAULT 'approved',
  revision INTEGER NOT NULL DEFAULT 1,
  return_reason TEXT,
  invoice_id TEXT UNIQUE REFERENCES gk_contractor_invoices(id),
  CHECK(access_ends <= qualification_until AND access_ends <= insurance_until),
  CHECK((state = 'accepted') = (invoice_id IS NOT NULL))
);

CREATE TABLE gk_contractor_repair_grants (
  repair_id TEXT PRIMARY KEY REFERENCES gk_contractor_repairs(id),
  id TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  issued_by TEXT NOT NULL REFERENCES gk_members(id),
  issued_at INTEGER NOT NULL,
  delivery TEXT NOT NULL CHECK(delivery IN ('pending','sent','local','failed')),
  session_hash TEXT
);

CREATE TABLE gk_contractor_repair_submissions (
  id TEXT PRIMARY KEY,
  repair_id TEXT NOT NULL REFERENCES gk_contractor_repairs(id),
  revision INTEGER NOT NULL,
  grant_id TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  submitting_member TEXT REFERENCES gk_members(id),
  evidence TEXT NOT NULL,
  minutes INTEGER CHECK(minutes >= 0),
  materials TEXT NOT NULL,
  reference TEXT NOT NULL,
  cents INTEGER CHECK(cents > 0),
  filename TEXT,
  media_type TEXT,
  sha256 TEXT,
  bytes BLOB,
  UNIQUE(repair_id, revision)
);
CREATE TRIGGER gk_contractor_repair_submission_keep BEFORE UPDATE ON gk_contractor_repair_submissions
BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;
CREATE TRIGGER gk_contractor_repair_submission_stay BEFORE DELETE ON gk_contractor_repair_submissions
BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;

CREATE TRIGGER gk_guard_contractor_member BEFORE INSERT ON gk_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='contractor_recipient_is_member'
BEGIN SELECT RAISE(ABORT,'gasket_guard_contractor_recipient_is_member'); END;
CREATE TRIGGER gk_guard_contractor_scope BEFORE INSERT ON gk_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='external_repair_exists'
BEGIN SELECT RAISE(ABORT,'gasket_guard_external_repair_exists'); END;
CREATE TRIGGER gk_guard_contractor_acceptance BEFORE INSERT ON gk_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='external_repair_requires_acceptance'
BEGIN SELECT RAISE(ABORT,'gasket_guard_external_repair_requires_acceptance'); END;
CREATE TRIGGER gk_guard_contractor_invoice BEFORE INSERT ON gk_guard
WHEN NEW.ok IS NOT 1 AND NEW.code='invoice_already_recorded'
BEGIN SELECT RAISE(ABORT,'gasket_guard_invoice_already_recorded'); END;
