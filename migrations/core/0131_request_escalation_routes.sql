ALTER TABLE gk_requests ADD COLUMN escalation_assignee_id TEXT REFERENCES gk_members(id);
ALTER TABLE gk_requests ADD COLUMN escalation_team_id TEXT REFERENCES gk_teams(id);

-- The first implementation wrote explicit escalation routes over standing-rule
-- assignments. Recover both from their retained audit entries on upgrade.
WITH routes AS (
  SELECT subject,seq,detail,
    ROW_NUMBER() OVER (PARTITION BY subject ORDER BY seq DESC) AS position
  FROM gk_audit WHERE action='request.route' AND json_extract(detail,'$.assignee') IS NOT NULL
), assignments AS (
  SELECT a.subject,a.seq,a.detail,
    ROW_NUMBER() OVER (PARTITION BY a.subject ORDER BY a.seq DESC) AS position
  FROM gk_audit a JOIN routes r ON r.subject=a.subject AND r.position=1
  WHERE a.action='rules.action' AND json_extract(a.detail,'$.result.type')='assign'
)
UPDATE gk_requests AS request
SET escalation_assignee_id=json_extract(route.detail,'$.assignee'),
    escalation_team_id=json_extract(route.detail,'$.team'),
    assignee_id=CASE WHEN assignment.seq>route.seq THEN request.assignee_id
                     ELSE json_extract(assignment.detail,'$.result.person') END,
    team_id=CASE WHEN assignment.seq>route.seq THEN request.team_id
                 ELSE json_extract(assignment.detail,'$.result.team') END
FROM routes route LEFT JOIN assignments assignment ON assignment.subject=route.subject AND assignment.position=1
WHERE request.id=route.subject AND route.position=1 AND request.erased_at IS NULL;
