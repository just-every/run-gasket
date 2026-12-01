-- A team is the record behind its conversation. Existing teams gain threads
-- immediately, and existing direct messages need no schema or data rewrite.
ALTER TABLE gk_team_members ADD COLUMN message_after_seq INTEGER NOT NULL DEFAULT 0 CHECK (message_after_seq >= 0);

CREATE TABLE gk_team_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  team_id TEXT NOT NULL REFERENCES gk_teams(id),
  author_id TEXT NOT NULL REFERENCES gk_members(id),
  author_name TEXT NOT NULL,
  submission_key TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at INTEGER NOT NULL,
  UNIQUE (author_id, submission_key)
);
CREATE INDEX gk_team_messages_thread ON gk_team_messages(team_id, seq);
CREATE TRIGGER gk_team_messages_no_update BEFORE UPDATE ON gk_team_messages BEGIN SELECT RAISE(ABORT, 'gasket_immutable'); END;
CREATE TRIGGER gk_team_messages_no_delete BEFORE DELETE ON gk_team_messages BEGIN SELECT RAISE(ABORT, 'gasket_immutable'); END;

CREATE TABLE gk_team_message_reads (
  team_id TEXT NOT NULL REFERENCES gk_teams(id),
  member_id TEXT NOT NULL REFERENCES gk_members(id),
  read_seq INTEGER NOT NULL DEFAULT 0 CHECK (read_seq >= 0),
  read_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, member_id)
);

CREATE VIEW gk_message_threads AS
SELECT id, site_id, member_low, member_high, created_at, NULL AS team_id, NULL AS team FROM gk_conversations
UNION ALL
SELECT 'team-' || id, 'primary', NULL, NULL, created_at, id, name FROM gk_teams;

CREATE VIEW gk_thread_messages AS
SELECT conversation_id, 0 AS is_team, id, seq, author_id, author_name, submission_key, body, created_at FROM gk_messages
UNION ALL
SELECT team_id, 1, id, seq, author_id, author_name, submission_key, body, created_at FROM gk_team_messages;

CREATE VIEW gk_thread_reads AS
SELECT conversation_id, 0 AS is_team, member_id, read_seq FROM gk_message_reads
UNION ALL
SELECT team_id, 1, member_id, read_seq FROM gk_team_message_reads;
