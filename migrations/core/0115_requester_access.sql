-- External requesters use native sign-in and a single portal grant. They are
-- never members of the maintenance workspace.
CREATE TABLE gk_requester_access (
  id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL UNIQUE REFERENCES oa_operators(id),
  portal_id TEXT NOT NULL REFERENCES gk_request_portals(id),
  name TEXT NOT NULL,
  ended_at INTEGER,
  sessions_after INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE gk_requests ADD COLUMN request_only INTEGER NOT NULL DEFAULT 0 CHECK (request_only IN (0, 1));
CREATE INDEX gk_requests_by_requester ON gk_requests(requester_id, portal_id, number);
