ALTER TABLE gk_site_memberships ADD COLUMN purchase_draft INTEGER NOT NULL DEFAULT 0
  CHECK (purchase_draft IN (0, 1) AND (purchase_draft = 0 OR site_id = 'primary'));
ALTER TABLE gk_site_memberships ADD COLUMN purchase_draft_revision INTEGER NOT NULL DEFAULT 0;

-- Reinviting a person or moving an agent back to a staff role requires a fresh grant.
CREATE TRIGGER gk_purchase_draft_staff_ended AFTER UPDATE OF role, status ON gk_members
WHEN NEW.status <> 'active' OR NEW.role NOT IN ('lead', 'maintainer', 'supervisor')
BEGIN
  UPDATE gk_site_memberships SET purchase_draft = 0, purchase_draft_revision = purchase_draft_revision + 1
    WHERE member_id = NEW.id AND site_id = 'primary' AND purchase_draft = 1;
END;
