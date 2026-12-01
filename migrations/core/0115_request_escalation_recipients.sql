-- Preserve existing notices while allowing one escalation per clock and recipient.
CREATE TABLE gk_request_escalations_next (
  request_id TEXT NOT NULL REFERENCES gk_requests(id),
  kind TEXT NOT NULL CHECK(kind IN ('acknowledgment','resolution')),
  recipient_id TEXT NOT NULL REFERENCES gk_members(id),
  owner_id TEXT NOT NULL REFERENCES gk_members(id),
  created_at INTEGER NOT NULL,
  automation_job_id TEXT REFERENCES gk_automation_jobs(id),
  automation_rule_revision INTEGER,
  team_id TEXT REFERENCES gk_teams(id),
  PRIMARY KEY(request_id,kind,recipient_id)
);
INSERT INTO gk_request_escalations_next(request_id,kind,recipient_id,owner_id,created_at,automation_job_id,automation_rule_revision)
  SELECT request_id,kind,recipient_id,owner_id,created_at,automation_job_id,automation_rule_revision FROM gk_request_escalations;
DROP TABLE gk_request_escalations;
ALTER TABLE gk_request_escalations_next RENAME TO gk_request_escalations;
CREATE INDEX gk_request_escalations_recipient ON gk_request_escalations(recipient_id,created_at DESC);

DROP TRIGGER gk_audit_no_update;
CREATE TRIGGER gk_audit_no_update BEFORE UPDATE ON gk_audit
WHEN NOT (
 NEW.detail='{}' AND NEW.seq=OLD.seq AND NEW.at=OLD.at AND NEW.actor=OLD.actor
 AND NEW.action=OLD.action AND NEW.subject=OLD.subject AND NEW.role IS OLD.role
 AND (
  (EXISTS(SELECT 1 FROM gk_guard WHERE code='request_erasure' AND ok=1)
   AND OLD.action IN ('request.submit','request.triage','request.reply','request.convert','workorder.create','request.clock','request.escalation','request.escalationRoute'))
  OR (EXISTS(SELECT 1 FROM gk_guard WHERE code='record_erasure' AND ok=1))
  OR (EXISTS(SELECT 1 FROM gk_guard WHERE code='qualification_erasure' AND ok=1)
   AND OLD.action IN ('planning.qualification','planning.retire','resource.grant','resource.grant.revoke','retention.hold'))
  OR (EXISTS(SELECT 1 FROM gk_guard WHERE code='attachment_erasure' AND ok=1)
   AND OLD.action IN ('workorder.evidence','workorder.annotate'))
 )
)
BEGIN SELECT RAISE(ABORT,'gasket_immutable'); END;
